/**
 * Memory Scorer Layer (tách từ retrieval.ts — Iteration 89)
 * Chấm điểm memory theo query: keyword/phrase/path/metadata + recency + bonus.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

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

    // 1. Exact keyword match with term frequency and synonyms (using precompiled regex)
    const { score: keywordScore, matchedWords } = this.scoreKeywordMatches(content);
    let score = keywordScore + this.scoreMatchBonuses(matchedWords);

    // 2. Exact phrase match bonus: if full normalized query appears as substring
    score += this.scorePhraseMatch(content);

    // 3. File path match (+15) - high priority for file queries
    score += this.scoreFilePathMatch(metadata);

    // 4 + 4b. Action type match (+2) and generic metadata match (+3 per word)
    score += this.scoreActionAndMetadata(metadata);

    // 5. Project filter - zero score for wrong project
    if (metadata._project && metadata._project !== currentProject) {
      return 0;
    }

    // Penalty for mismatched action type
    const baseScore = this.applyActionMismatchPenalty(metadata, score);
    // If no query match after penalties, return 0
    if (baseScore <= 0) {
      return 0;
    }

    // 6. Recency boost (multiplicative) - boost recent matching memories
    score = Math.floor(baseScore * this.recencyFactor(memory.created_at));

    // 7. Content length bonus - prefer concise content (short = more focused)
    if (memory.content.length < SHORT_CONTENT_THRESHOLD) score += SHORT_CONTENT_BONUS;

    // 8. Access count bonus - frequently accessed memories are more useful
    score += (memory.access_count || 0) * ACCESS_COUNT_WEIGHT;

    return score;
  }

  /** Keyword match với term frequency + synonyms (regex đã precompile). */
  private scoreKeywordMatches(content: string): { score: number; matchedWords: number } {
    let score = 0;
    let matchedWords = 0;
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
    return { score, matchedWords };
  }

  /** Bonus khi nhiều query word khớp (+5) và khi khớp toàn bộ query (+15). */
  private scoreMatchBonuses(matchedWords: number): number {
    let bonus = 0;
    if (matchedWords >= 2) bonus += MULTI_WORD_BONUS;
    // Perfect match bonus: all query words present
    if (matchedWords === this._compiledQueryWords.length && matchedWords > 0) {
      bonus += PERFECT_MATCH_BONUS;
    }
    return bonus;
  }

  /** Bonus phrase: toàn bộ normalized query xuất hiện như substring. */
  private scorePhraseMatch(content: string): number {
    return content.includes(this._compiledQuery) ? PHRASE_MATCH_BONUS : 0;
  }

  /** Khớp file path: exact (+15) và từng query word trong path (+3). */
  private scoreFilePathMatch(metadata: any): number {
    if (!metadata.filePath) return 0;
    const pathLower = metadata.filePath.toLowerCase();
    let score = 0;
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
    return score;
  }

  /** Action type match (+2) + generic metadata match (+3 mỗi string field chứa query word). */
  private scoreActionAndMetadata(metadata: any): number {
    let score = 0;
    if (metadata._action && this._compiledQuery.includes(metadata._action)) {
      score += ACTION_TYPE_BONUS;
    }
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
    return score;
  }

  /** Trừ penalty khi action của memory khác action suy ra từ query. */
  private applyActionMismatchPenalty(metadata: any, score: number): number {
    if (!metadata._action) return score;
    const expected = this.getExpectedAction(this._compiledQueryWords);
    if (expected && metadata._action !== expected) {
      return score - ACTION_MISMATCH_PENALTY;
    }
    return score;
  }

  /** Hệ số recency nhân vào base score — memory càng mới càng được ưu tiên. */
  private recencyFactor(createdAt: string): number {
    const ageMs = Date.now() - new Date(createdAt).getTime();
    const hoursAgo = ageMs / (MILLISECONDS_PER_SECOND * SECONDS_PER_MINUTE * MINUTES_PER_HOUR);
    if (hoursAgo < 1) return RECENCY_LAST_HOUR; // Last hour: triple (experiment)
    if (hoursAgo < MEMORY_RECENCY_6_HOURS) return RECENCY_LAST_6_HOURS; // Last 6 hours: 1.5x
    if (hoursAgo < MEMORY_RECENCY_24_HOURS) return RECENCY_LAST_24_HOURS; // Last 24 hours: 1.2x
    if (hoursAgo < MEMORY_RECENCY_72_HOURS) return RECENCY_LAST_3_DAYS; // Last 3 days: 1.1x
    if (hoursAgo < MEMORY_RECENCY_168_HOURS) return RECENCY_LAST_WEEK; // Last week: 1.05x
    return 1.0;
  }
}