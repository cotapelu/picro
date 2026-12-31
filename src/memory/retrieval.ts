/**
 * Retrieval Layer
 * Search and filter memories
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type { AgentAction } from './types.js';
import { performance } from 'perf_hooks';
import {
  MEMORY_RECENCY_6_HOURS,
  MEMORY_RECENCY_24_HOURS,
  MEMORY_RECENCY_72_HOURS,
  MEMORY_RECENCY_168_HOURS,
} from '../ui-shared/constants.js';

// Time constants
const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

// Scoring algorithm constants
const KEYWORD_MATCH_SCORE = 4;
const MULTI_WORD_BONUS = 5;
const PERFECT_MATCH_BONUS = 15;
const PHRASE_MATCH_BONUS = 10;
const FILE_PATH_EXACT_BONUS = 15;
const FILE_PATH_PARTIAL_BONUS = 3;
const ACTION_TYPE_BONUS = 2;
const METADATA_MATCH_BONUS = 3;
const ACTION_MISMATCH_PENALTY = 30;
const RECENCY_LAST_HOUR = 3.0;
const RECENCY_LAST_6_HOURS = 1.5;
const RECENCY_LAST_24_HOURS = 1.2;
const RECENCY_LAST_3_DAYS = 1.1;
const RECENCY_LAST_WEEK = 1.05;
const SHORT_CONTENT_THRESHOLD = 200;
const SHORT_CONTENT_BONUS = 2;
const ACCESS_COUNT_WEIGHT = 2.0;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const BM25_IDF_SMOOTHING = 0.5;
const P95_PERCENTILE = 0.95;
const FUZZY_PREFIX_LEN = 4;
const FUZZY_MULTI_WORD_BONUS = 3;
const MIN_QUERY_WORD_LEN = 2;
const DEFAULT_CACHE_TTL_MS = 300000;
const MAX_RETENTION_SAMPLES = 1000;
const DEFAULT_SEARCH_LIMIT = 5;
const DEFAULT_FUZZY_LIMIT = 3;

export interface RetrievalOptions {
  project?: string;
  action?: AgentAction;
  filePath?: string;
  taskId?: string;
  limit?: number;
  minScore?: number;
}

export interface ScoredMemory {
  memory: any;
  score: number;
}

// ---------------------------------------------------------------------------
// Scorer
// ---------------------------------------------------------------------------

export class MemoryScorer {
  /**
   * Score a memory against a query
   */
  private synonymMap = new Map<string, string[]>([
    ['setup', ['setup', 'config', 'configuration', 'configure']],
    ['config', ['setup', 'config', 'configuration', 'configure']],
    ['install', ['install', 'setup', 'configure']],
    ['read', ['read', 'view', 'open']],
    ['edit', ['edit', 'modify', 'change', 'update']],
    ['command', ['command', 'cmd', 'shell', 'terminal']],
  ]);

  // Compiled query cache to avoid recompiling regexes for the same query
  private _compiledQuery = '';
  private _compiledQueryWords: string[] = [];
  private _compiledSynonymRegexes = new Map<string, RegExp>();

  private getSynonyms(word: string): string[] {
    return this.synonymMap.get(word) || [word];
  }

  // Compile regexes for all query words and their synonyms once per distinct query
  private compileQuery(query: string): void {
    const normalizedQuery = query.toLowerCase().replace(/[^a-z0-9\s./-]/g, '');
    const queryWords = normalizedQuery.split(/\s+/).filter(w => w.length > 1);
    // _compiledQuery is compared against a LOWERCASED content below (exact
    // phrase bonus, action match), so it must store the normalized form; the raw
    // query made every mixed-case query miss those bonuses.
    this._compiledQuery = normalizedQuery;
    this._compiledQueryWords = queryWords;
    this._compiledSynonymRegexes.clear();
    for (const qw of queryWords) {
      const synonyms = this.getSynonyms(qw);
      const escaped = synonyms.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const pattern = escaped.join('|');
      this._compiledSynonymRegexes.set(qw, new RegExp(pattern, 'g'));
    }
  }

  // Infer expected action from query keywords
  private getExpectedAction(queryWords: string[]): string | null {
    const readSynonyms = ['read', 'view', 'open'];
    if (queryWords.some(qw => readSynonyms.includes(qw))) return 'read_file';
    const editSynonyms = ['edit', 'modify', 'change', 'update'];
    if (queryWords.some(qw => editSynonyms.includes(qw))) return 'edit_file';
    const cmdSynonyms = ['command', 'cmd', 'shell', 'terminal'];
    if (queryWords.some(qw => cmdSynonyms.includes(qw))) return 'execute_command';
    if (queryWords.includes('git')) return 'execute_command';
    const hasProject = queryWords.includes('project');
    const hasSetup = queryWords.some(qw => ['setup','install','config','configure'].includes(qw));
    if (hasProject && hasSetup) return 'project_info';
    return null;
  }

  score(memory: any, query: string, currentProject: string): number {
    // Compile regexes once per query
    if (query !== this._compiledQuery) {
      this.compileQuery(query);
    }
    if (this._compiledQueryWords.length === 0) return 0;

    const content = memory.content.toLowerCase();
    const metadata = memory.metadata || {};

    let score = 0;
    let matchedWords = 0;

    // 1. Exact keyword match with term frequency and synonyms (using precompiled regex)
    for (const qw of this._compiledQueryWords) {
      const regex = this._compiledSynonymRegexes.get(qw);
      if (!regex) continue;
      regex.lastIndex = 0;
      const matches = content.match(regex);
      if (matches && matches.length > 0) {
        matchedWords++;
        score += KEYWORD_MATCH_SCORE;
        if (matches.length > 1) score += (matches.length - 1);
      }
    }

    // Bonus: if multiple query words matched (+5)
    if (matchedWords >= 2) score += MULTI_WORD_BONUS;
    // Perfect match bonus: all query words present
    if (matchedWords === this._compiledQueryWords.length && matchedWords > 0) {
      score += PERFECT_MATCH_BONUS;
    }

    // 2. Exact phrase match bonus: if full normalized query appears as substring
    if (content.includes(this._compiledQuery)) {
      score += PHRASE_MATCH_BONUS;
    }

    // 3. File path match (+15) - high priority for file queries
    if (metadata.filePath) {
      const pathLower = metadata.filePath.toLowerCase();
      // Exact path match
      if (pathLower.includes(this._compiledQuery) || this._compiledQuery.includes(pathLower.split('/').pop() || '')) {
        score += FILE_PATH_EXACT_BONUS;
      }
      // Partial path match
      for (const qw of this._compiledQueryWords) {
        if (pathLower.includes(qw)) {
          score += FILE_PATH_PARTIAL_BONUS;
        }
      }
    }

    // 4. Action type match (+2)
    if (metadata._action && this._compiledQuery.includes(metadata._action)) {
      score += ACTION_TYPE_BONUS;
    }

    // 4b. Generic metadata match: query words in any string metadata field (+3 per word)
    for (const key of Object.keys(metadata)) {
      const val = metadata[key];
      if (typeof val === 'string') {
        const valLower = val.toLowerCase();
        for (const qw of this._compiledQueryWords) {
          if (valLower.includes(qw)) {
            score += METADATA_MATCH_BONUS;
          }
        }
      }
    }

    // 5. Project filter - zero score for wrong project
    if (metadata._project && metadata._project !== currentProject) {
      return 0;
    }

    let baseScore = score;
    // Penalty for mismatched action type
    if (metadata._action) {
      const expected = this.getExpectedAction(this._compiledQueryWords);
      if (expected && metadata._action !== expected) {
        baseScore -= ACTION_MISMATCH_PENALTY;
      }
    }
    // If no query match after penalties, return 0
    if (baseScore <= 0) {
      return 0;
    }

    // 6. Recency boost (multiplicative) - boost recent matching memories
    let recencyFactor = 1.0;
    const ageMs = Date.now() - new Date(memory.created_at).getTime();
    const hoursAgo = ageMs / (MILLISECONDS_PER_SECOND * SECONDS_PER_MINUTE * MINUTES_PER_HOUR);
    if (hoursAgo < 1) recencyFactor = RECENCY_LAST_HOUR;      // Last hour: triple (experiment)
    else if (hoursAgo < MEMORY_RECENCY_6_HOURS) recencyFactor = RECENCY_LAST_6_HOURS; // Last 6 hours: 1.5x
    else if (hoursAgo < MEMORY_RECENCY_24_HOURS) recencyFactor = RECENCY_LAST_24_HOURS; // Last 24 hours: 1.2x
    else if (hoursAgo < MEMORY_RECENCY_72_HOURS) recencyFactor = RECENCY_LAST_3_DAYS; // Last 3 days: 1.1x
    else if (hoursAgo < MEMORY_RECENCY_168_HOURS) recencyFactor = RECENCY_LAST_WEEK; // Last week: 1.05x
    score = Math.floor(baseScore * recencyFactor);

    // 7. Content length bonus - prefer concise content
    const contentLength = memory.content.length;
    if (contentLength < SHORT_CONTENT_THRESHOLD) score += SHORT_CONTENT_BONUS;  // Short = more focused

    // 8. Access count bonus - frequently accessed memories are more useful
    score += (memory.access_count || 0) * ACCESS_COUNT_WEIGHT; // increased weight

    return score;
  }
}

// ---------------------------------------------------------------------------
// Retriever
// ---------------------------------------------------------------------------

interface SearchDoc {
  idx: number;
  role: string;
  content: string;
  timestamp: number;
}

/** Chuẩn hóa query thành mảng từ khóa (length > 1). */
function normalizeQueryWords(query: string): string[] {
  const normalizedQuery = query.toLowerCase().replace(/[^a-z0-9\s./-]/g, '');
  return normalizedQuery.split(/\s+/).filter(w => w.length > 1);
}

function computeBM25(
  query: string,
  memories: any[],
  k1 = BM25_K1,
  b = BM25_B
): { doc: SearchDoc; bm25Score: number }[] {
  const queryTerms = query.toLowerCase().split(/\s+/).filter(t => t.length > 0);
  const N = memories.length;
  if (N === 0) return [];

  // Precompute doc lengths and lowercased content
  const docLengths = new Array(N);
  const lowerContents = new Array(N);
  let totalLen = 0;
  for (let i = 0; i < N; i++) {
    const mem = memories[i];
    const len = mem.content.length;
    docLengths[i] = len;
    totalLen += len;
    lowerContents[i] = mem.content.toLowerCase();
  }
  const avgDocLen = totalLen / N;

  // Escape regex metacharacters
  const termRegexes = queryTerms.map(term => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'));

  // Compute term frequencies (tf) per document and document frequencies (df)
  const dfs = new Array(queryTerms.length).fill(0);
  const tfs: number[][] = Array.from({ length: N }, () => new Array(queryTerms.length).fill(0));

  for (let i = 0; i < N; i++) {
    const lower = lowerContents[i];
    for (let j = 0; j < queryTerms.length; j++) {
      const regex = termRegexes[j];
      regex.lastIndex = 0;
      const matches = lower.match(regex);
      const tf = matches ? matches.length : 0;
      tfs[i][j] = tf;
      if (tf > 0) dfs[j]++;
    }
  }

  // Score each document
  const results: { doc: SearchDoc; bm25Score: number }[] = [];
  for (let i = 0; i < N; i++) {
    const score = computeBm25DocScore(i, memories[i], docLengths[i], avgDocLen, queryTerms, tfs, dfs, N, k1, b);
    results.push(score);
  }
  return results;
}

/** Compute BM25 score for a single document. */
function computeBm25DocScore(
  i: number,
  mem: any,
  docLen: number,
  avgDocLen: number,
  queryTerms: string[],
  tfs: number[][],
  dfs: number[],
  N: number,
  k1: number,
  b: number,
): { doc: SearchDoc; bm25Score: number } {
  let bm25Score = 0;
  for (let j = 0; j < queryTerms.length; j++) {
    const tf = tfs[i][j];
    const df = dfs[j];
    if (df === 0) continue;
    const idf = Math.log((N - df + BM25_IDF_SMOOTHING) / (df + BM25_IDF_SMOOTHING) + 1);
    const numerator = tf * k1;
    const denominator = tf + k1 * (1 - b + b * (docLen / avgDocLen));
    bm25Score += idf * (numerator / denominator);
  }
  return {
    doc: { idx: mem.id || i, role: 'memory', content: mem.content, timestamp: new Date(mem.created_at).getTime() },
    bm25Score,
  };
}

export class MemoryRetriever {
  private scorer = new MemoryScorer();
  private defaultLimit = DEFAULT_SEARCH_LIMIT;
  private cache: Map<string, {memories: any[], timestamp: number}> = new Map();
  private cacheTTL: number;
  // metrics
  private cacheHits = 0;
  private cacheMisses = 0;
  // Latency profiling
  private retrievalTimes: number[] = []; // keep last N
  private maxRetention = MAX_RETENTION_SAMPLES;

  constructor() {
    this.cacheTTL = DEFAULT_CACHE_TTL_MS;
  }

  setCacheTTL(ttl: number): void {
    this.cacheTTL = ttl;
  }

  getMetrics() {
    const total = this.cacheHits + this.cacheMisses;
    return {
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      cacheHitRate: total > 0 ? this.cacheHits / total : 0,
      cacheSize: this.cache.size,
    };
  }

  /** Get latency stats for search calls */
  getRetrievalStats(): { count: number; avgMs: number; p95Ms: number; maxMs: number } {
    const times = this.retrievalTimes;
    if (times.length === 0) {
      return { count: 0, avgMs: 0, p95Ms: 0, maxMs: 0 };
    }
    const sum = times.reduce((a, b) => a + b, 0);
    const avg = sum / times.length;
    const max = Math.max(...times);
    const sorted = [...times].sort((a, b) => a - b);
    const p95Index = Math.floor(sorted.length * P95_PERCENTILE);
    const p95 = sorted[p95Index] || max;
    return { count: times.length, avgMs: avg, p95Ms: p95, maxMs: max };
  }

  /**
   * Search memories by query string
   */
  search(
    memories: any[],
    query: string,
    currentProject: string,
    limit?: number
  ): Array<{ memory: any; scorerScore: number; bm25Score: number }> {
    if (!memories.length || !query) return [];

    const maxResults = limit || this.defaultLimit;

    // Check cache
    const cacheKey = `${query}:${currentProject}:${maxResults}`;
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && (now - cached.timestamp) < this.cacheTTL) {
      this.cacheHits++;
      return cached.memories;
    }
    this.cacheMisses++;

    const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const queryWords = normalizeQueryWords(query);
    if (queryWords.length === 0) return [];

    const scored = this.scoreAllMemories(memories, query, currentProject);
    const topScored = this.rankAndSlice(scored, maxResults);

    this.cache.set(cacheKey, { memories: topScored, timestamp: Date.now() });
    this.recordLatency(startTime);

    return topScored;
  }

  /** Chấm điểm tất cả memory: scorer + BM25 boost. */
  private scoreAllMemories(
    memories: any[],
    query: string,
    currentProject: string,
  ): Array<{ memory: any; scorerScore: number; bm25Score: number }> {
    const bm25Map = new Map<number, number>();
    for (const s of computeBM25(query, memories)) {
      bm25Map.set(s.doc.idx, s.bm25Score);
    }
    return memories.map(mem => {
      const bm25Raw = (bm25Map.get(mem.id) || 0) * 10;
      // Exclude BM25 contribution for memories from other projects
      const bm25Score = (mem.metadata._project && mem.metadata._project !== currentProject)
        ? 0
        : bm25Raw;
      return {
        memory: mem,
        scorerScore: this.scorer.score(mem, query, currentProject),
        bm25Score,
      };
    });
  }

  /** Sắp xếp theo combined score rồi recency, trả về top maxResults. */
  private rankAndSlice(
    scored: Array<{ memory: any; scorerScore: number; bm25Score: number }>,
    maxResults: number,
  ): Array<{ memory: any; scorerScore: number; bm25Score: number }> {
    scored.sort((a, b) => {
      const combinedA = a.scorerScore + a.bm25Score;
      const combinedB = b.scorerScore + b.bm25Score;
      if (combinedB !== combinedA) return combinedB - combinedA;
      return new Date(b.memory.created_at).getTime() - new Date(a.memory.created_at).getTime();
    });
    return scored.filter(s => s.scorerScore + s.bm25Score > 0).slice(0, maxResults);
  }

  /** Ghi lại latency của một lần search. */
  private recordLatency(startTime: number): void {
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime;
    this.retrievalTimes.push(elapsed);
    if (this.retrievalTimes.length > this.maxRetention) {
      this.retrievalTimes.shift();
    }
  }

  /**
   * Invalidate cache (call when memories change)
   */
  invalidateCache(): void {
    this.cache.clear();
  }

  /**
   * Get memories by action type
   */
  filterByAction(memories: any[], action: AgentAction): any[] {
    return memories.filter(m => m.metadata?._action === action);
  }

  /**
   * Get memories by file path
   */
  filterByFile(memories: any[], filePath: string): any[] {
    return memories.filter(m =>
      m.metadata?.filePath?.includes(filePath)
    );
  }

  /**
   * Get memories by project
   */
  filterByProject(memories: any[], project: string): any[] {
    return memories.filter(m => m.metadata?._project === project);
  }

  /**
   * Get memories by task
   */
  filterByTask(memories: any[], taskId: string): any[] {
    return memories.filter(m => m.metadata?.taskId === taskId);
  }

  /**
   * Advanced retrieval with options
   */
  retrieve(memories: any[], options: RetrievalOptions, currentProject: string): any[] {
    let results = [...memories];

    // Filter by project
    if (options.project) {
      results = this.filterByProject(results, options.project);
    } else {
      // Default to current project
      results = this.filterByProject(results, currentProject);
    }

    // Filter by action
    if (options.action) {
      results = this.filterByAction(results, options.action);
    }

    // Filter by file path
    if (options.filePath) {
      results = this.filterByFile(results, options.filePath);
    }

    // Filter by task
    if (options.taskId) {
      results = this.filterByTask(results, options.taskId);
    }

    // Sort by recency (most recent first)
    results.sort((a, b) =>
      new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    // Limit
    const limit = options.limit || this.defaultLimit;
    return results.slice(0, limit);
  }

  /**
   * Fuzzy search - find memories with partial matches
   */
  fuzzySearch(
    memories: any[],
    query: string,
    currentProject: string,
    limit: number = DEFAULT_FUZZY_LIMIT
  ): Array<{ memory: any; score: number }> {
    if (!memories.length || !query) return [];

    const queryLower = query.toLowerCase();
    const queryWords = queryLower.split(/\s+/).filter(w => w.length > MIN_QUERY_WORD_LEN);

    if (queryWords.length === 0) return [];

    // Score with partial matching
    const scored: Array<{ memory: any; score: number }> = memories.map(mem =>
      this.scoreFuzzyMemory(mem, queryWords, currentProject),
    );

    // Sort by score then recency
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(b.memory.created_at).getTime() - new Date(a.memory.created_at).getTime();
    });

    return scored.filter(s => s.score > 0).slice(0, limit);
  }

  /** Tính điểm fuzzy match cho một memory. */
  private scoreFuzzyMemory(
    mem: any,
    queryWords: string[],
    currentProject: string,
  ): { memory: any; score: number } {
    const content = mem.content.toLowerCase();
    const metadata = mem.metadata || {};

    // Filter by project
    if (metadata._project && metadata._project !== currentProject) {
      return { memory: mem, score: 0 };
    }

    let score = 0;
    let matchCount = 0;

    // Partial substring match with scoring
    for (const qw of queryWords) {
      const contentWords = content.split(/\s+/);
      let wordMatches = 0;

      for (const cw of contentWords) {
        // Partial match (starts with or contains)
        if (
          cw.startsWith(qw.slice(0, FUZZY_PREFIX_LEN)) ||
          cw.includes(qw.slice(0, FUZZY_PREFIX_LEN))
        ) {
          wordMatches++;
        }
      }

      if (wordMatches > 0) {
        score += wordMatches;
        matchCount++;
      }
    }

    // Bonus for multiple word matches
    if (matchCount >= 2) score += FUZZY_MULTI_WORD_BONUS;

    return { memory: mem, score };
  }
}