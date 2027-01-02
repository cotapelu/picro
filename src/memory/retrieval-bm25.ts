/**
 * BM25 retrieval layer (tách từ retrieval.ts — Iteration 89)
 * Tính điểm BM25 cho tập memory theo query; dùng boost kết hợp với scorer.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const BM25_IDF_SMOOTHING = 0.5;

export interface SearchDoc {
  idx: number;
  role: string;
  content: string;
  timestamp: number;
}

/** Chuẩn hóa query thành mảng từ khóa (length > 1). */
export function normalizeQueryWords(query: string): string[] {
  const normalizedQuery = query.toLowerCase().replace(/[^a-z0-9\s./-]/g, '');
  return normalizedQuery.split(/\s+/).filter(w => w.length > 1);
}

export function computeBM25(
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

  const { dfs, tfs } = computeTermFrequencies(queryTerms, lowerContents);

  // Score each document
  const results: { doc: SearchDoc; bm25Score: number }[] = [];
  for (let i = 0; i < N; i++) {
    const score = computeBm25DocScore(i, memories[i], docLengths[i], avgDocLen, queryTerms, tfs, dfs, N, k1, b);
    results.push(score);
  }
  return results;
}

/** Đếm tần suất từ khóa (tf) theo document và document frequency (df). */
function computeTermFrequencies(
  queryTerms: string[],
  lowerContents: string[],
): { dfs: number[]; tfs: number[][] } {
  const N = lowerContents.length;
  // Escape regex metacharacters
  const termRegexes = queryTerms.map(term => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'));
  const dfs = new Array(queryTerms.length).fill(0);
  const tfs: number[][] = Array.from({ length: N }, () => new Array(queryTerms.length).fill(0));

  for (let i = 0; i < N; i++) {
    const lower = lowerContents[i];
    const tfsRow = tfs[i];
    if (lower === undefined || tfsRow === undefined) continue;
    for (let j = 0; j < queryTerms.length; j++) {
      const regex = termRegexes[j];
      if (regex === undefined) continue;
      regex.lastIndex = 0;
      const matches = lower.match(regex);
      const tf = matches ? matches.length : 0;
      tfsRow[j] = tf;
      if (tf > 0) dfs[j]++;
    }
  }
  return { dfs, tfs };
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
  const tfsRow = tfs[i];
  if (tfsRow !== undefined) {
    for (let j = 0; j < queryTerms.length; j++) {
      const tf = tfsRow[j];
      const df = dfs[j];
      if (tf === undefined || df === undefined) continue;
      if (df === 0) continue;
      const idf = Math.log((N - df + BM25_IDF_SMOOTHING) / (df + BM25_IDF_SMOOTHING) + 1);
      const numerator = tf * k1;
      const denominator = tf + k1 * (1 - b + b * (docLen / avgDocLen));
      bm25Score += idf * (numerator / denominator);
    }
  }
  return {
    doc: { idx: mem.id || i, role: 'memory', content: mem.content, timestamp: new Date(mem.created_at).getTime() },
    bm25Score,
  };
}