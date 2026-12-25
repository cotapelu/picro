// highlightSearch - tìm kiếm văn bản trên các dòng, trả về vùng cột khớp.
// Pure function, không phụ thuộc React/Ink: dùng được cho cả Ink TUI và Web UI.
//
// Kết hợp buildCorpus() (dựng chỉ mục) + searchCorpus() (tìm vị trí).
// Kết quả có dạng [{row, startCol, endCol}] — vị trí highlight trên terminal/Web.

import { buildCorpus } from './buildCorpus.js';
import { searchCorpus } from './searchCorpus.js';

/** Kết quả tìm kiếm cho một dòng: vị trí cột bắt đầu/kết thúc (0-based). */
export interface HighlightMatch {
  /** Chỉ số dòng (0-based). */
  row: number;
  /** Cột bắt đầu (0-based, tính theo cột hiển thị). */
  startCol: number;
  /** Cột kết thúc (0-based, exclusive). */
  endCol: number;
}

/** Tìm truy vấn trong các dòng, trả về danh sách vùng highlight. */
export function highlightSearch(
  lines: readonly string[],
  query: string,
): HighlightMatch[] {
  if (!query) return [];
  const corpus = buildCorpus(lines);
  const matches = searchCorpus(corpus, query);
  const result: HighlightMatch[] = [];
  for (const match of matches) {
    for (const segment of match.segments) {
      result.push({
        row: segment.row,
        startCol: segment.startCol,
        endCol: segment.endCol,
      });
    }
  }
  return result;
}
