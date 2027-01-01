/**
 * Memory Engine — recall pipeline helpers (tách từ engine.ts, Iteration 90)
 * Pure functions: prefilter theo metadata + gộp/xếp hạng kết quả exact+fuzzy.
 * Không phụ thuộc state MemoryEngine — test được trực tiếp.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

/** Map action → danh sách synonym dùng cho prefilter memory. */
export const ACTION_SYNONYMS: Record<string, string[]> = {
  read_file: ['read','view','open','file','docs','documentation','cat','less','head'],
  edit_file: ['edit','modify','change','update','fix','patch','correct','alter'],
  execute_command: ['command','cmd','shell','terminal','git','install','npm','run','exec','start','stop','kill','killall','ps','grep','find','ls','cd','pwd','mkdir','rm','cp','mv','cat','echo','output','result'],
  project_info: ['project','setup','config','configure','info','about','name','description','title','version','author','license'],
  task_info: ['task','todo','issue','ticket','bug','feature','story','sprint','backlog'],
};

/** Chuẩn hóa query + tách từ khóa (length > 1). */
export function extractQueryWords(query: string): string[] {
  const normalizedQuery = query.toLowerCase().replace(/[^a-z0-9\s./-]/g, '');
  return normalizedQuery.split(/\s+/).filter(w => w.length > 1);
}

/**
 * Prefilter memories based on metadata matching query keywords.
 * Returns a subset likely to contain relevant results.
 * Used to reduce number of memories that need full scoring.
 */
export function prefilterMemories(memories: any[], queryWords: string[]): any[] {
  if (queryWords.length === 0) return memories;
  const qwSet = new Set(queryWords);
  const candidates: any[] = [];

  for (const mem of memories) {
    if (matchesPrefilter(mem, qwSet)) {
      candidates.push(mem);
    }
  }

  // Deduplicate
  const seen = new Set<string>();
  const unique = candidates.filter(mem => {
    const id = mem.id || JSON.stringify(mem);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  return unique;
}

/** Kiểm tra một memory có khớp prefilter (filePath / action synonym / string metadata). */
function matchesPrefilter(mem: any, qwSet: Set<string>): boolean {
  const meta = mem.metadata || {};
  return (
    matchesFilePath(meta, qwSet) ||
    matchesActionSynonym(meta, qwSet) ||
    matchesStringMetadata(meta, qwSet)
  );
}

/** filePath có chứa query word không. */
function matchesFilePath(meta: any, qwSet: Set<string>): boolean {
  if (!meta.filePath) return false;
  const path = String(meta.filePath).toLowerCase();
  for (const qw of qwSet) {
    if (path.includes(qw)) return true;
  }
  return false;
}

/** Action của memory có synonym khớp query word không. */
function matchesActionSynonym(meta: any, qwSet: Set<string>): boolean {
  const action = meta._action;
  if (!action) return false;
  const syns = ACTION_SYNONYMS[action] || [];
  for (const qw of qwSet) {
    if (syns.includes(qw)) return true;
  }
  return false;
}

/** Một field string bất kỳ trong metadata có chứa query word không. */
function matchesStringMetadata(meta: any, qwSet: Set<string>): boolean {
  for (const key of Object.keys(meta)) {
    const val = meta[key];
    if (typeof val !== 'string') continue;
    const lower = val.toLowerCase();
    for (const qw of qwSet) {
      if (lower.includes(qw)) return true;
    }
  }
  return false;
}

export interface ScoredItem {
  mem: any;
  score: number;
}

/**
 * Gộp kết quả exact+fuzzy: map scorer score, dedupe theo id, lọc theo
 * adaptive threshold (nới dần nếu rỗng), sort score giảm dần.
 * Trả về DANH SÁCH ĐẦY ĐỦ (chưa slice topK) — caller tự slice.
 */
export function rankCombinedResults(
  exactResults: Array<{ memory: any; scorerScore: number }>,
  fuzzyResults: Array<{ memory: any; score: number }>,
  thresholds: number[],
): ScoredItem[] {
  const exactScored = exactResults.map(r => ({
    mem: r.memory,
    score: r.scorerScore,
  }));
  const fuzzyScored = fuzzyResults.map(r => ({
    mem: r.memory,
    score: r.score,
  }));

  // Combine and dedupe
  const seen = new Set();
  const combined: ScoredItem[] = [];
  for (const item of [...exactScored, ...fuzzyScored]) {
    if (!seen.has(item.mem.id)) {
      seen.add(item.mem.id);
      combined.push(item);
    }
  }

  // Adaptive threshold: start with configured minScore, relax if no results
  let filtered: ScoredItem[] = [];
  for (const th of thresholds) {
    filtered = combined.filter(item => item.score >= th);
    if (filtered.length > 0) break; // stop at first non-empty
  }

  // Sort by score descending
  filtered.sort((a, b) => b.score - a.score);
  return filtered;
}