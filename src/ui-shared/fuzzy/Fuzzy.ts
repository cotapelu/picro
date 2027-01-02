// Fuzzy - khớp và lọc mờ
// Bắt chước nguyên tắc pi-tui fuzzy.ts:
//   - Mọi ký tự truy vấn phải xuất hiện theo thứ tự (không cần liền nhau)
//   - Thưởng khớp liền nhau, thưởng khớp ở đầu từ, phạt khoảng cách xa
//   - Hỗ trợ đổi chỗ chữ-số ("abc123" vs "123abc")
//   - fuzzyFilter: lọc và sắp xếp theo điểm, token cách nhau bởi khoảng trắng hoặc "/"
// Port sang TSX riêng, khong copy code truc iep.

export interface FuzzyMatch {
  matches: boolean;
  score: number;
}

/** Hệ số điểm theo vị trí của ký tự khớp. */
const POSITION_SCORE_FACTOR = 0.1;

function scorePositions(textLower: string, positions: readonly number[]): number {
  let score = 0;
  let lastIndex = -1;
  let consecutive = 0;

  for (const i of positions) {
    if (lastIndex === i - 1) {
      consecutive++;
      score -= consecutive * 5;
    } else {
      consecutive = 0;
      if (lastIndex >= 0) score += (i - lastIndex - 1) * 2;
    }
    const prevCh = textLower[i - 1];
    if (i === 0 || (prevCh !== undefined && /[\s\-_./:]/.test(prevCh))) score -= 10;
    score += i * POSITION_SCORE_FACTOR;
    lastIndex = i;
  }
  return score;
}

function matchQuery(query: string, textLower: string): FuzzyMatch {
  if (query.length === 0) return { matches: true, score: 0 };
  if (query.length > textLower.length) return { matches: false, score: 0 };

  const positions: number[] = [];
  let last = -1;
  for (let i = 0; i < query.length; i++) {
    const qChar = query[i];
    if (qChar === undefined) return { matches: false, score: 0 };
    const idx = textLower.indexOf(qChar, last + 1);
    if (idx === -1) return { matches: false, score: 0 };
    positions.push(idx);
    last = idx;
  }

  let score = scorePositions(textLower, positions);

  // Bản căn chỉnh tham lam có thể rải truy vấn khắp nơi; thử mọi vị trí liên tiếp.
  for (let start = textLower.indexOf(query); start !== -1; start = textLower.indexOf(query, start + 1)) {
    for (let k = 0; k < positions.length; k++) positions[k] = start + k;
    score = Math.min(score, scorePositions(textLower, positions));
  }
  if (query === textLower) score -= 100;
  return { matches: true, score };
}

function trySwappedQuery(q: string, t: string): FuzzyMatch | null {
  const swapped = swappedQueryOf(q);
  if (!swapped) return null;

  const swappedMatch = matchQuery(swapped, t);
  if (!swappedMatch.matches) return null;
  return { matches: true, score: swappedMatch.score + 5 };
}

/** Build the digit/letter swapped form of q, or "" when q is not alpha+digit. */
function swappedQueryOf(q: string): string {
  const alphaNum = /^(?<letters>[a-z]+)(?<digits>[0-9]+)$/.exec(q);
  if (alphaNum?.groups) {
    return joinSwapGroups(alphaNum['groups']['digits'], alphaNum.groups["letters"]);
  }
  const numAlpha = /^(?<digits>[0-9]+)(?<letters>[a-z]+)$/.exec(q);
  if (numAlpha?.groups) {
    return joinSwapGroups(numAlpha['groups']['letters'], numAlpha.groups["digits"]);
  }
  return "";
}

/** Join the two parts of a swapped query form. */
function joinSwapGroups(first: string | undefined, second: string | undefined): string {
  return `${first ?? ""}${second ?? ""}`;
}

/** Khớp mờ hai chiều: chữ-số hoặc số-chữ. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const primary = matchQuery(q, t);
  if (primary.matches) return primary;

  const swapped = trySwappedQuery(q, t);
  if (swapped) return swapped;
  return primary;
}

/** Lọc và sắp xếp mục theo điểm khớp (tốt nhất trước). */
export function fuzzyFilter<T>(items: T[], query: string, getText: (item: T) => string): T[] {
  if (!query.trim()) return items;
  const tokens = query.trim().split(/[\s/]+/).filter((t) => t.length > 0);
  if (tokens.length === 0) return items;

  const results: { item: T; totalScore: number }[] = [];
  for (const item of items) {
    const text = getText(item);
    let total = 0;
    let allMatch = true;
    for (const token of tokens) {
      const match = fuzzyMatch(token, text);
      if (match.matches) total += match.score;
      else {
        allMatch = false;
        break;
      }
    }
    if (allMatch) results.push({ item, totalScore: total });
  }
  results.sort((a, b) => a.totalScore - b.totalScore);
  return results.map((r) => r.item);
}
