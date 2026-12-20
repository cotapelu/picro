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
  return { text: ctx.chunks.join(""), spans: ctx.spans };
}

/** Xử lý dòng chỉ chứa ký tự ASCII in được. */
function processAsciiLine(
  line: string,
  ctx: AppendContext,
  appendSeparator: (c: AppendContext) => void,
): AppendContext {
  let index = 0;
  while (index < line.length) {
    if (isSpaceAt(line, index)) {
      ctx = handleSpace(ctx);
      index += 1;
      continue;
    }
    const { nextIndex, word } = extractWord(line, index);
    ctx = addWord(ctx, word, appendSeparator);
    index = nextIndex;
  }
  return ctx;
}

function isSpaceAt(line: string, index: number): boolean {
  return line.charCodeAt(index) === SPACE_CHAR;
}

function handleSpace(ctx: AppendContext): AppendContext {
  if (ctx.textLength > 0) ctx.pendingSeparator = true;
  ctx.column += 1;
  return ctx;
}

const SPACE_CHAR = 0x20;

function extractWord(line: string, index: number): { nextIndex: number; word: string } {
  let end = index + 1;
  while (end < line.length && line.charCodeAt(end) !== SPACE_CHAR) end++;
  return { nextIndex: end, word: line.slice(index, end) };
}

function addWord(ctx: AppendContext, text: string, appendSeparator: (c: AppendContext) => void): AppendContext {
  appendSeparator(ctx);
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
    if (isWhitespace(text)) {
      ctx = handleWhitespace(ctx, width);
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

function isWhitespace(text: string): boolean {
  return /^\s+$/u.test(text);
}

function handleWhitespace(ctx: AppendContext, width: number): AppendContext {
  if (ctx.textLength > 0) ctx.pendingSeparator = true;
  ctx.column += width;
  return ctx;
}