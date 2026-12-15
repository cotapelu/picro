// AltScreenSearch - hộp tìm kiếm trên vùng xem chính
// Bắt chước nguyên tắc pi-tui alt-screen-search.ts:
//   - Xây dựng chỉ mục tìm kiếm từ các dòng nội dung
//   - Ưu tiên chuỗi ASCII in được, không cần segment từng ô
//   - Trả về danh sách kết quả kèm vùng cột khớp
// Port sang Ink TSX, khon copy code truc iep.

import React, { useMemo } from "react";
import { Box, Text } from "ink";
import { fg } from "../theme/index.js";
import { buildCorpus } from "../../../ui-shared/search/buildCorpus.js";
import { searchCorpus } from "../../../ui-shared/search/searchCorpus.js";
// Re-export để App.tsx (import từ "./components/AltScreenSearch.js") và barrel giữ nguyên API.
export { buildCorpus } from "../../../ui-shared/search/buildCorpus.js";
export { searchCorpus } from "../../../ui-shared/search/searchCorpus.js";
export type { Corpus, SearchMatch, SearchMatchSegment, SourceSpan } from "../../../ui-shared/search/buildCorpus.js";

export interface AltScreenSearchProps {
  /** Các dòng nội dung để tìm. */
  lines: readonly string[];
  /** Truy vấn hiện tại. */
  query: string;
  /** Chỉ báo kết quả: "i/n". */
  resultLabel?: string;
}

/** Hộp nhập truy vấn + tóm tắt số kết quả. */
export const AltScreenSearch: React.FC<AltScreenSearchProps> = ({
  lines,
  query,
  resultLabel,
}) => {
  const matches = useMemo(() => searchCorpus(buildCorpus(lines), query), [lines, query]);

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text>
        {fg("muted", "Tìm: ")}
        {fg("text", query)}
      </Text>
      <Text>{fg("dim", resultLabel ?? `${matches.length} kết quả`)}</Text>
    </Box>
  );
};
