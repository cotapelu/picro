// terminal-wrap - ngắt dòng / cắt chuỗi theo cột hiển thị, giữ nguyên mã màu
// Tách từ TerminalText.ts.

import { SPACE_CODE, TAB_WIDTH, TILDE_CODE, graphemeSegmenter } from "./terminal-shared.js";
import {
  AnsiCodeTracker,
  ansiCodeLength,
  getActiveOsc8Close,
  getActiveSgrClose,
  isWhitespaceToken,
  splitIntoTokens,
  stripToEscapes,
  trackText,
} from "./terminal-ansi.js";
import { visibleWidth } from "./terminal-width.js";

/** Ngắt cứng một từ dài hơn chiều rộng, giữ trạng thái màu qua các dòng. */
function breakLongWord(word: string, width: number, tracker: AnsiCodeTracker): string[] {
  const lines: string[] = [];
  let current = tracker.activeCodes();
  let currentWidth = 0;
  let i = 0;
  while (i < word.length) {
    const len = ansiCodeLength(word, i);
    if (len > 0) {
      tracker.process(word.slice(i, i + len));
      current += word.slice(i, i + len);
      i += len;
      continue;
    }
    let end = i + 1;
    while (end < word.length && ansiCodeLength(word, end) === 0) end++;
    for (const { segment } of graphemeSegmenter.segment(word.slice(i, end))) {
      const w = visibleWidth(segment);
      if (currentWidth + w > width) {
        let out = current;
        const endReset = tracker.lineEndReset();
        if (endReset) out += endReset;
        lines.push(out);
        current = tracker.activeCodes();
        currentWidth = 0;
      }
      current += segment;
      currentWidth += w;
    }
    i = end;
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
}

interface WrapState {
  current: string;
  currentWidth: number;
}

/** Đóng dòng hiện tại, mở lại trạng thái màu cho dòng sau. */
function closeLine(wrapped: string[], state: WrapState, tracker: AnsiCodeTracker): void {
  let out = state.current.trimEnd();
  const endReset = tracker.lineEndReset();
  if (endReset) out += endReset;
  wrapped.push(out);
  state.current = tracker.activeCodes();
  state.currentWidth = 0;
}

/** Từ dài hơn cả dòng: ngắt cứng, phần cuối cùng nối vào dòng hiện tại. */
function pushLongToken(
  wrapped: string[],
  token: string,
  tracker: AnsiCodeTracker,
  state: WrapState,
  width: number,
): void {
  if (state.current) closeLine(wrapped, state, tracker);
  const broken = breakLongWord(token, width, tracker);
  for (let i = 0; i < broken.length - 1; i++) {
    const piece = broken[i];
    if (piece === undefined) continue;
    wrapped.push(piece);
  }
  state.current += broken[broken.length - 1];
  state.currentWidth = visibleWidth(state.current);
  trackText(token, tracker);
}

/** Đưa một token vào dòng hiện tại, ngắt dòng khi tràn. */
function pushToken(
  wrapped: string[],
  token: string,
  tracker: AnsiCodeTracker,
  state: WrapState,
  width: number,
): void {
  const tokenWidth = visibleWidth(token);
  const whitespace = isWhitespaceToken(token);

  if (tokenWidth > width && !whitespace) {
    pushLongToken(wrapped, token, tracker, state, width);
    return;
  }

  if (state.currentWidth + tokenWidth > width && state.currentWidth > 0) {
    // Khoảng trắng bị bỏ có thể mang escape đóng style (ví dụ reset in đậm):
    // giữ lại trên dòng vừa đóng để style kết thúc đúng chỗ, không loang.
    closeLine(wrapped, state, tracker);
    if (whitespace) {
      trackText(token, tracker);
      return;
    }
    state.current += token;
    state.currentWidth = tokenWidth;
  } else if (whitespace && state.currentWidth + tokenWidth > width) {
    // Khoảng trắng rộng hơn cả dòng trống: trimEnd cuối cùng sẽ bỏ, nhưng escape
    // đi sau nó sẽ chặn trim và làm dòng vượt width. Chỉ giữ escape.
    state.current += stripToEscapes(token);
  } else {
    state.current += token;
    state.currentWidth += tokenWidth;
  }
  trackText(token, tracker);
}

/** Ngắt một dòng theo từ, gi nguyên trạng thái màu xuyên dòng. */
function wrapSingleLine(line: string, width: number): string[] {
  if (!line) return [""];
  if (visibleWidth(line) <= width) return [line];

  const tracker = new AnsiCodeTracker();
  const state: WrapState = { current: "", currentWidth: 0 };
  const wrapped: string[] = [];
  for (const token of splitIntoTokens(line)) {
    pushToken(wrapped, token, tracker, state, width);
  }
  if (state.current) wrapped.push(state.current);
  return wrapped.length > 0 ? wrapped.map((l) => l.trimEnd()) : [""];
}

/** Ngắt văn bản nhiều dòng, gi nguyên mã màu qua các dòng. */
export function wrapTextWithAnsi(text: string, width: number): string[] {
  if (!text) return [""];
  const inputLines = text.split(/\r\n|\r|\n/);
  const result: string[] = [];
  for (const line of inputLines) {
    result.push(...wrapSingleLine(line, width));
  }
  return result.length > 0 ? result : [""];
}

interface TruncState {
  result: string;
  pendingAnsi: string;
  keptWidth: number;
  visibleSoFar: number;
  keepPrefix: boolean;
  overflowed: boolean;
}

function flushPending(state: TruncState): void {
  if (state.pendingAnsi) {
    state.result += state.pendingAnsi;
    state.pendingAnsi = "";
  }
}

function isAsciiText(text: string): boolean {
  for (let k = 0; k < text.length; k++) {
    const code = text.charCodeAt(k);
    if (code < SPACE_CODE || code > TILDE_CODE) return false;
  }
  return true;
}

/** Fast-path ASCII: không cần grapheme/escape tracking. undefined nếu không áp dụng. */
function tryAsciiTruncate(
  text: string,
  maxWidth: number,
  ellipsis: string,
  pad: boolean,
): string | undefined {
  if (!isAsciiText(text)) return undefined;
  const ellipsisWidth = visibleWidth(ellipsis);
  if (text.length <= maxWidth) return pad ? text + " ".repeat(maxWidth - text.length) : text;
  const target = maxWidth - ellipsisWidth;
  if (ellipsisWidth >= maxWidth) return pad ? " ".repeat(maxWidth) : "";
  return text.slice(0, target) + ellipsis;
}

/** Vị trí kết thúc một "chunk" text (đến tab hoặc escape tiếp theo). */
function chunkEnd(text: string, i: number): number {
  let end = i;
  while (end < text.length && text[end] !== "\t") {
    if (ansiCodeLength(text, end) > 0) break;
    end++;
  }
  return end;
}

function consumeTab(state: TruncState, targetWidth: number, maxWidth: number): void {
  if (state.keepPrefix && state.keptWidth + TAB_WIDTH <= targetWidth) {
    flushPending(state);
    state.result += "\t";
    state.keptWidth += TAB_WIDTH;
  } else {
    state.keepPrefix = false;
    state.pendingAnsi = "";
  }
  state.visibleSoFar += TAB_WIDTH;
  if (state.visibleSoFar > maxWidth) state.overflowed = true;
}

function consumeChunk(chunk: string, state: TruncState, targetWidth: number, maxWidth: number): void {
  for (const { segment } of graphemeSegmenter.segment(chunk)) {
    const w = visibleWidth(segment);
    if (state.keepPrefix && state.keptWidth + w <= targetWidth) {
      flushPending(state);
      state.result += segment;
      state.keptWidth += w;
    } else {
      state.keepPrefix = false;
      state.pendingAnsi = "";
    }
    state.visibleSoFar += w;
    if (state.visibleSoFar > maxWidth) {
      state.overflowed = true;
      break;
    }
  }
}

/** Xử lý một đơn vị (escape / tab / chunk text) tại vị trí i, trả về i mới. */
function advanceTruncate(
  text: string,
  i: number,
  state: TruncState,
  targetWidth: number,
  maxWidth: number,
): number {
  const len = ansiCodeLength(text, i);
  if (len > 0) {
    state.pendingAnsi += text.slice(i, i + len);
    return i + len;
  }
  if (text[i] === "\t") {
    consumeTab(state, targetWidth, maxWidth);
    return i + 1;
  }
  const end = chunkEnd(text, i);
  consumeChunk(text.slice(i, end), state, targetWidth, maxWidth);
  return end;
}

function finishTruncate(
  state: TruncState,
  i: number,
  length: number,
  maxWidth: number,
  ellipsis: string,
  pad: boolean,
): string {
  if (!state.overflowed && i >= length) {
    // Text vừa khung: vẫn phải đóng SGR còn mở, nếu không màu loá sang dòng
    // tiếp theo (OSC-8 không mở ở đây nên không cần linkClose).
    const sgrClose = getActiveSgrClose(state.result);
    return pad
      ? state.result + sgrClose + " ".repeat(Math.max(0, maxWidth - state.keptWidth))
      : state.result + sgrClose;
  }
  // Đóng hyperlink OSC 8 còn mở TRƯỚC khi thêm ellipsis: nếu không, link vẫn mở
  // và phần padding phía sau bị coi là một phần của liên kết.
  const linkClose = getActiveOsc8Close(state.result);
  const final = state.result + linkClose + ellipsis;
  return pad ? final + " ".repeat(Math.max(0, maxWidth - visibleWidth(final))) : final;
}

/** Cắt Chuỗi theo số cột hiển thị, thêm dấu ba chấm khi tràn. */
export function truncateToWidth(text: string, maxWidth: number, ellipsis = "...", pad = false): string {
  if (maxWidth <= 0) return "";
  if (text.length === 0) return pad ? " ".repeat(maxWidth) : "";

  const ascii = tryAsciiTruncate(text, maxWidth, ellipsis, pad);
  if (ascii !== undefined) return ascii;

  const targetWidth = maxWidth - visibleWidth(ellipsis);
  if (targetWidth <= 0) return pad ? " ".repeat(maxWidth) : ellipsis.slice(0, maxWidth);

  const { state, i } = advanceToEnd(text, targetWidth, maxWidth);
  return finishTruncate(state, i, text.length, maxWidth, ellipsis, pad);
}

/** Advance the truncation state over the input until it is consumed or overflows. */
function advanceToEnd(
  text: string,
  targetWidth: number,
  maxWidth: number,
): { state: TruncState; i: number } {
  const state: TruncState = {
    result: "",
    pendingAnsi: "",
    keptWidth: 0,
    visibleSoFar: 0,
    keepPrefix: true,
    overflowed: false,
  };
  let i = 0;
  while (i < text.length && !state.overflowed) {
    i = advanceTruncate(text, i, state, targetWidth, maxWidth);
  }
  return { state, i };
}

interface SliceState {
  result: string;
  pendingAnsi: string;
  currentCol: number;
}

/** Escape trong vùng chọn: thêm vào kết quả, hoặc carry sang sau nếu còn trước startCol. */
function sliceEscape(
  line: string,
  i: number,
  state: SliceState,
  startCol: number,
  endCol: number,
): number {
  const len = ansiCodeLength(line, i);
  const inRange = state.currentCol >= startCol && state.currentCol < endCol;
  const carried = state.currentCol < startCol && !line.slice(i, i + len).startsWith("\x1b_");
  if (inRange) {
    state.result += state.pendingAnsi + line.slice(i, i + len);
    state.pendingAnsi = "";
  } else if (carried) {
    state.pendingAnsi += line.slice(i, i + len);
  }
  return i + len;
}

/** Chunk text: cộng dồn grapheme vào vùng [startCol, endCol). */
function sliceChunk(
  line: string,
  i: number,
  textEnd: number,
  state: SliceState,
  startCol: number,
  endCol: number,
  strict: boolean,
): number {
  for (const { segment } of graphemeSegmenter.segment(line.slice(i, textEnd))) {
    const w = visibleWidth(segment);
    const inRange = state.currentCol >= startCol && state.currentCol < endCol;
    const fits = !strict || state.currentCol + w <= endCol;
    if (inRange && fits) {
      if (state.pendingAnsi) {
        state.result += state.pendingAnsi;
        state.pendingAnsi = "";
      }
      state.result += segment;
    }
    state.currentCol += w;
    if (state.currentCol >= endCol) break;
  }
  return textEnd;
}

/** Lất đoạn văn bản trong khoảng cột [startCol, startCol+length). */
export function sliceByColumn(line: string, startCol: number, length: number, strict = false): string {
  if (length <= 0) return "";
  const endCol = startCol + length;
  const state: SliceState = { result: "", pendingAnsi: "", currentCol: 0 };

  let i = 0;
  while (i < line.length) {
    if (ansiCodeLength(line, i) > 0) {
      i = sliceEscape(line, i, state, startCol, endCol);
      continue;
    }
    let textEnd = i;
    while (textEnd < line.length && ansiCodeLength(line, textEnd) === 0) textEnd++;
    i = sliceChunk(line, i, textEnd, state, startCol, endCol, strict);
    if (state.currentCol >= endCol) break;
  }
  return state.result;
}
