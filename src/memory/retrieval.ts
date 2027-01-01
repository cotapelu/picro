/**
 * Retrieval Layer
 * Search and filter memories
 *
 * Iteration 89: tách MemoryScorer → retrieval-scorer.ts, BM25 → retrieval-bm25.ts
 * (file-level max-lines). Public API giữ nguyên qua re-export MemoryScorer.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type { AgentAction } from './types.js';
import { performance } from 'perf_hooks';
import { MemoryScorer } from './retrieval-scorer.js';
import { computeBM25, normalizeQueryWords } from './retrieval-bm25.js';

// Re-export: public API cũ (tests + index.ts `export *` từ retrieval.js).
export { MemoryScorer };

// Retriever constants
const P95_PERCENTILE = 0.95;
const DEFAULT_CACHE_TTL_MS = 300000;
const MAX_RETENTION_SAMPLES = 1000;
const DEFAULT_SEARCH_LIMIT = 5;
const DEFAULT_FUZZY_LIMIT = 3;
const FUZZY_PREFIX_LEN = 4;
const FUZZY_MULTI_WORD_BONUS = 3;
const MIN_QUERY_WORD_LEN = 2;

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
// Retriever
// ---------------------------------------------------------------------------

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