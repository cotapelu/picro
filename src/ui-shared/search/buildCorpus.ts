// buildCorpus — tách từ component AltScreenSearch.tsx (logic thuần).
// Dựng chỉ mục tìm kiếm từ các dòng đã có escape bị lược bỏ. Intl.Segmenter là
// API chuẩn (thuần, chạy được trên Web).
import { stripTerminalSequences, visibleWidth } from "../../tui/ink/core/TerminalText.js";

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface SearchMatchSegment {
  row: number;
  startCol: number;
  endCol: number;
}

export interface SearchMatch {
  segments: SearchMatchSegment[];
}

export interface SourceSpan {
  textStart: number;
  textEnd: number;
  row: number;
  startCol: number;
  endCol: number;
  linearColumns: boolean;
}

export interface Corpus {
  text: string;
  spans: SourceSpan[];
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/** Dựng chỉ mục tìm kiếm từ các dòng đã có escape bị lược bỏ. */
export function buildCorpus(lines: readonly string[]): Corpus {
  const chunks: string[] = [];
  const spans: SourceSpan[] = [];
  let textLength = 0;
  let pendingSeparator = false;

  const appendSeparator = () => {
    if (!pendingSeparator) return;
    chunks.push(" ");
    textLength += 1;
    pendingSeparator = false;
  };

  for (let row = 0; row < lines.length; row++) {
    const line = stripTerminalSequences(lines[row] ?? "");
    let column = 0;

    // A row boundary is itself a separator, so a query can match across lines.
    // Upstream inserts this between rows; without it the corpus glued
    // "hello world" and "second line here" into "hello worldsecond line here"
    // and a cross-row query could never match.
    if (row > 0) pendingSeparator = true;

    if (PRINTABLE_ASCII.test(line)) {
      let index = 0;
      while (index < line.length) {
        if (line.charCodeAt(index) === 0x20) {
          if (textLength > 0) pendingSeparator = true;
          column += 1;
          index += 1;
          continue;
        }
        let end = index + 1;
        while (end < line.length && line.charCodeAt(end) !== 0x20) end++;
        appendSeparator();
        const text = line.slice(index, end);
        chunks.push(text);
        spans.push({
          textStart: textLength,
          textEnd: textLength + text.length,
          row,
          startCol: column,
          endCol: column + text.length,
          linearColumns: true,
        });
        textLength += text.length;
        column += text.length;
        index = end;
      }
    } else {
      for (const grapheme of graphemeSegmenter.segment(line)) {
        const text = grapheme.segment;
        const width = visibleWidth(text);
        if (/^\s+$/u.test(text)) {
          if (textLength > 0) pendingSeparator = true;
          column += width;
          continue;
        }
        appendSeparator();
        chunks.push(text);
        spans.push({
          textStart: textLength,
          textEnd: textLength + text.length,
          row,
          startCol: column,
          endCol: column + width,
          linearColumns: false,
        });
        textLength += text.length;
        column += width;
      }
    }
  }
  return { text: chunks.join(""), spans };
}