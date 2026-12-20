// searchCorpus — tách từ component AltScreenSearch.tsx (logic thuần).
import type { Corpus, SearchMatch, SearchMatchSegment, SourceSpan } from "./buildCorpus.js";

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
        mergeLinearSegment(segments, span, start, end);
      } else {
        mergePlainSegment(segments, span);
      }
    }
    if (segments.length > 0) matches.push({ segments });
    start = lowerText.indexOf(lowerQuery, start + 1);
  }
  return matches;
}

/** Gộp segment dạng cột tuyến tính (linearColumns). */
function mergeLinearSegment(
  segments: SearchMatchSegment[],
  span: SourceSpan,
  start: number,
  end: number,
): void {
  const startCol = span.startCol + Math.max(start, span.textStart) - span.textStart;
  const endCol = span.startCol + Math.min(end, span.textEnd) - span.textStart;
  mergeSegment(segments, span.row, startCol, endCol);
}

/** Gộp segment dạng thường (non-linear). */
function mergePlainSegment(segments: SearchMatchSegment[], span: SourceSpan): void {
  mergeSegment(segments, span.row, span.startCol, span.endCol);
}

/** Gộp segment vào danh sách, nối liền với segment trước nếu cùng dòng và chồng nhau. */
function mergeSegment(
  segments: SearchMatchSegment[],
  row: number,
  startCol: number,
  endCol: number,
): void {
  const previous = segments[segments.length - 1];
  if (previous !== undefined && previous.row === row && startCol <= previous.endCol) {
    previous.endCol = Math.max(previous.endCol, endCol);
  } else {
    segments.push({ row, startCol, endCol });
  }
}