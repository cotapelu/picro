// buildCorpus — tách từ component AltScreenSearch.tsx (logic thuần).
// Dựng chỉ mục tìm kiếm từ các dòng đã có escape bị lược bỏ. Intl.Segmenter là
// API chuẩn (thuần, chạy được trên Web).
import { stripTerminalSequences, visibleWidth } from "../text/TerminalText.js";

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

interface AppendContext {
  chunks: string[];
  spans: SourceSpan[];
  textLength: number;
  pendingSeparator: boolean;
  row: number;
  column: number;
}

/** Dựng chỉ mục tìm kiếm từ các dòng đã có escape bị lược bỏ. */
export function buildCorpus(lines: readonly string[]): Corpus {
  const chunks: string[] = [];
  const spans: SourceSpan[] = [];
  let ctx: AppendContext = {
    chunks,
    spans,
    textLength: 0,
    pendingSeparator: false,
    row: 0,
    column: 0,
  };

  const appendSeparator = (c: AppendContext): void => {
    if (!c.pendingSeparator) return;
    c.chunks.push(" ");
    c.textLength += 1;
    c.pendingSeparator = false;
  };

  for (let row = 0; row < lines.length; row++) {
    const line = stripTerminalSequences(lines[row] ?? "");
    ctx.row = row;
    ctx.column = 0;

    // A row boundary is itself a separator, so a query can match across lines.
    if (row > 0) ctx.pendingSeparator = true;

    if (PRINTABLE_ASCII.test(line)) {
      ctx = processAsciiLine(line, ctx, appendSeparator);
    } else {
      ctx = processUnicodeLine(line, ctx, appendSeparator);
    }
  }
  return { text: chunks.join(""), spans };
}

/** Xử lý dòng chỉ chứa ký tự ASCII in được. */
function processAsciiLine(
  line: string,
  ctx: AppendContext,
  appendSeparator: (c: AppendContext) => void,
): AppendContext {
  let index = 0;
  while (index < line.length) {
    if (line.charCodeAt(index) === 0x20) {
      if (ctx.textLength > 0) ctx.pendingSeparator = true;
      ctx.column += 1;
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < line.length && line.charCodeAt(end) !== 0x20) end++;
    appendSeparator(ctx);
    const text = line.slice(index, end);
    ctx.chunks.push(text);
    ctx.spans.push({
      textStart: ctx.textLength,
      textEnd: ctx.textLength + text.length,
      row: ctx.row,
      startCol: ctx.column,
      endCol: ctx.column + text.length,
      linearColumns: true,
    });
    ctx.textLength += text.length;
    ctx.column += text.length;
    index = end;
  }
  return ctx;
}

/** Xử lý dòng chứa ký tự Unicode (phân đoạn grapheme). */
function processUnicodeLine(
  line: string,
  ctx: AppendContext,
  appendSeparator: (c: AppendContext) => void,
): AppendContext {
  for (const grapheme of graphemeSegmenter.segment(line)) {
    const text = grapheme.segment;
    const width = visibleWidth(text);
    if (/^\s+$/u.test(text)) {
      if (ctx.textLength > 0) ctx.pendingSeparator = true;
      ctx.column += width;
      continue;
    }
    appendSeparator(ctx);
    ctx.chunks.push(text);
    ctx.spans.push({
      textStart: ctx.textLength,
      textEnd: ctx.textLength + text.length,
      row: ctx.row,
      startCol: ctx.column,
      endCol: ctx.column + width,
      linearColumns: false,
    });
    ctx.textLength += text.length;
    ctx.column += width;
  }
  return ctx;
}