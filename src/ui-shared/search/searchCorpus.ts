// searchCorpus — tách từ component AltScreenSearch.tsx (logic thuần).
import type { Corpus, SearchMatch, SearchMatchSegment } from "./buildCorpus.js";

/**
 * Tìm truy vấn trong chỉ mục, trả về vùng cột khớp trên từng dòng.
 *
 * Matches are case-insensitive. Adjacent spans on the same row are merged into
 * one segment (as upstream does), so a match spanning two words highlights a
 * single range instead of two.
 */
export function searchCorpus(corpus: Corpus, query: string): SearchMatch[] {
  if (!query) return [];
  const matches: SearchMatch[] = [];
  const lowerText = corpus.text.toLowerCase();
  const lowerQuery = query.toLowerCase();

  let start = lowerText.indexOf(lowerQuery);
  while (start !== -1) {
    const end = start + lowerQuery.length;
    const segments: SearchMatchSegment[] = [];
    for (const span of corpus.spans) {
      if (span.textEnd <= start || span.textStart >= end) continue;
      if (span.linearColumns) {
        const startCol = span.startCol + Math.max(start, span.textStart) - span.textStart;
        const endCol = span.startCol + Math.min(end, span.textEnd) - span.textStart;
        const previous = segments[segments.length - 1];
        if (previous && previous.row === span.row && startCol <= previous.endCol) {
          previous.endCol = Math.max(previous.endCol, endCol);
        } else {
          segments.push({ row: span.row, startCol, endCol });
        }
      } else {
        const previous = segments[segments.length - 1];
        if (previous && previous.row === span.row && span.startCol <= previous.endCol) {
          previous.endCol = Math.max(previous.endCol, span.endCol);
        } else {
          segments.push({ row: span.row, startCol: span.startCol, endCol: span.endCol });
        }
      }
    }
    if (segments.length > 0) matches.push({ segments });
    start = lowerText.indexOf(lowerQuery, start + 1);
  }
  return matches;
}