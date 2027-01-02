// markdown-parse - phân tích markdown thành Block[] (tách từ MarkdownRenderer.tsx —
// Iteration 108, file-level max-lines). Pure parsing; rendering giữ ở component.

import { MARKDOWN_LIST_INDENT, MARKDOWN_DEFAULT_INDENT } from "../../../ui-shared/constants.js";
import { theme, fg } from "../theme/index.js";
import { renderLatex } from "../../../ui-shared/latex/Latex.js";
import { visibleWidth } from "../../../ui-shared/text/TerminalText.js";
import { normalizeLanguage } from "../core/syntax-highlight.js";

export interface Block {
  lines: string[];
  /** Khối mã có viền trên/dưới. */
  fenced?: boolean;
  /** Ngôn ngữ khối mã (từ fence info string) để tô sáng. */
  language?: string;
  /** Khối bảng đã được dựng sẵn (không cần style lại từng dòng). */
  table?: boolean;
  /** Khối danh sách: cần render theo cấp lồng nhau (pi-mono renderList). */
  list?: boolean;
}

/**
 * Thử thu thập một bảng markdown bắt đầu tại dòng `i`.
 * Trả {lines, endIndex} nếu là bảng, null nếu không phải.
 */
export function tryCollectTable(
  lines: string[],
  i: number,
  isDelimiterRow: (line: string) => boolean,
): { lines: string[]; endIndex: number } | null {
  const raw = lines[i];
  const next = lines[i + 1];
  if (raw === undefined || next === undefined || !raw.includes("|") || !isDelimiterRow(next)) {
    return null;
  }
  const collected = [raw, next];
  let j = i + 1;
  while (
    j + 1 < lines.length &&
    (lines[j + 1] ?? "").includes("|") &&
    (lines[j + 1] ?? "").trim() !== ""
  ) {
    const l = lines[j + 1];
    if (l === undefined) break;
    collected.push(l);
    j++;
  }
  return { lines: collected, endIndex: j };
}

/** Tách markdown thô thành các khối hiển thị. */
/** Trạng thái tạm khi phân tích markdown thành khối. */
export interface ParseState {
  blocks: Block[];
  buffer: string[];
  inFence: boolean;
  fenceBuffer: string[];
  fenceLanguage: string;
  tableBuffer: string[];
}

export function parseBlocks(source: string): Block[] {
  const state: ParseState = {
    blocks: [],
    buffer: [],
    inFence: false,
    fenceBuffer: [],
    fenceLanguage: "text",
    tableBuffer: [],
  };
  const lines = source.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw === undefined) continue;
    // Dòng trống phân cách khối (bản cũ gộp mọi dòng vào một buffer làm sai thụt lùi).
    if (raw.trim() === "" && !state.inFence) {
      flushPending(state);
      continue;
    }
    if (/^\s*```/.test(raw)) {
      toggleFence(state, raw);
      continue;
    }
    if (state.inFence) {
      // Giữ nguyên dòng thô: tô sáng làm lúc render để biết ngôn ngữ + width.
      state.fenceBuffer.push(raw);
      continue;
    }
    const table = tryCollectTable(lines, i, isDelimiterRow);
    if (table !== null) {
      startTable(state, table.lines);
      i = table.endIndex;
      continue;
    }
    state.buffer.push(raw);
  }

  if (state.inFence && state.fenceBuffer.length > 0) {
    flushFence(state);
  }
  flushPending(state);
  return state.blocks;
}

/** Dòng phân cách kiểu GFM: |---|---| hoặc ---|--- */
export function isDelimiterRow(line: string): boolean {
  return /^\s*\|?[\s]*:?-{1,}:?[\s]*(\|[\s]*:?-{1,}:?[\s]*)*\|?\s*$/.test(line);
}

/** Xả cả block văn và block bảng đang chờ. */
export function flushPending(state: ParseState): void {
  flushTextBlock(state);
  flushTable(state);
}

/** Đưa buffer văn hiện tại thành một block (có thể là danh sách). */
export function flushTextBlock(state: ParseState): void {
  if (state.buffer.length === 0) return;
  const list = state.buffer.some((line) => LIST_ITEM_RE.test(line));
  state.blocks.push({ lines: state.buffer, list });
  state.buffer = [];
}

/** Đưa bảng đang chờ thành block bảng. */
export function flushTable(state: ParseState): void {
  if (state.tableBuffer.length === 0) return;
  state.blocks.push({ lines: renderTableBlock(state.tableBuffer), table: true });
  state.tableBuffer = [];
}

/** Bắt đầu một bảng mới sau khi đã xả các block trước đó. */
export function startTable(state: ParseState, tableLines: string[]): void {
  flushTextBlock(state);
  state.tableBuffer = tableLines;
  flushTable(state);
}

/** Đưa fence đang chờ thành block code. */
export function flushFence(state: ParseState): void {
  if (state.fenceBuffer.length === 0) return;
  state.blocks.push({ lines: state.fenceBuffer, fenced: true, language: state.fenceLanguage });
  state.fenceBuffer = [];
  state.fenceLanguage = "text";
}

/** Mở hoặc đóng fence tại dòng ``` */
export function toggleFence(state: ParseState, raw: string): void {
  if (state.inFence) {
    flushFence(state);
    state.inFence = false;
    return;
  }
  flushPending(state);
  state.inFence = true;
  // Fence info string: "```ts", "```python title=\"x\"" -> lấy từ đầu.
  const info = raw.replace(/^\s*```/, "").trim();
  state.fenceLanguage = normalizeLanguage(info.split(/\s+/)[0] || "text");
}

/**
 * Một dòng bắt đầu mục danh sách: `- x`, `* x`, `+ x`, `1. x`, `1) x` và
 * dạng task `- [ ] x` / `- [x] x`.
 */
export const LIST_ITEM_RE = /^(\s*)(?:([-+*])|(\d{1,9})([.)]))\s+(?:\[([ xX])\]\s+)?(.*)$/;

/** Khoảng thụt của mỗi cấp danh sách lồng nhau. */
export const LIST_INDENT = MARKDOWN_LIST_INDENT;

/** Ký hiệu bullet theo cấc độ, giống cách markdown viewer chọn bullet khác nhau. */
export const LIST_BULLETS = ["•", "◦", "▪"];

export interface ParsedListLine {
  /** Số cấp lồng nhau (0 = gốc). */
  depth: number;
  /** Phần đầu dòng đã tính (bullet/đánh số/task), rỗng nếu là dòng nối tiếp. */
  marker: string;
  /** Nội dung còn lại. */
  text: string;
}

/**
 * Độ sâu lồng của một dòng dựa trên stack khoảng thụt.
 *
 * Bản cũ `trimStart()` toàn bộ rồi render phẳng: danh sách lồng nhau mất hoàn
 * toàn cấu trúc (`- a / - b` dù nguồn có thụt vào). Đây là cách CommonMark
 * nhận diện: so khoảng thụt với mục gần nhất.
 */
export function listDepth(indent: number, stack: number[]): number {
  while (stack.length > 1 && indent < (stack[stack.length - 1] ?? 0)) stack.pop();
  if (indent > (stack[stack.length - 1] ?? 0)) stack.push(indent);
  return stack.length - 1;
}

/** Phân tích một dòng thành (cấp, marker, nội dung); undefined nếu không phải mục. */
export function parseListItem(raw: string, stack: number[], counters: number[]): ParsedListLine | undefined {
  const match = LIST_ITEM_RE.exec(raw);
  if (!match) return undefined;
  const indentGroup = match[1];
  if (indentGroup === undefined) return undefined;
  const depth = listDepth(indentGroup.length, stack);
  // Marker nằm trước nội dung: bullet/đánh số trước, cờ task theo sau (pi-mono).
  const task = match[5] !== undefined ? `[${match[5].toLowerCase() === "x" ? "x" : " "}] ` : "";
  if (match[3] !== undefined) {
    counters.length = depth + 1;
    counters[depth] = (counters[depth] ?? 0) + 1;
    return { depth, marker: `${counters[depth]}${match[4]} ${task}`, text: match[6] ?? "" };
  }
  return { depth, marker: `${LIST_BULLETS[depth % LIST_BULLETS.length]} ${task}`, text: match[6] ?? "" };
}


export function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

/**
 * Căn độ rộng cột cho bảng rồi kẻ viền, kết quả là các dòng đã định dạng.
 *
 * Widths đo bằng SỐ CỘT HIỂN THỊ (visibleWidth), không phải .length: ký tự
 * CJK/emoji chiếm 2 cột còn mã ANSI (bold header, inline code trong ô) chiếm
 * 0 cột nhưng tính cả vào .length → bảng lệch hàng cột. padCell đo lại bằng
 * visibleWidth sau khi style inline để bù đúng số ô còn thiếu.
 */
export function renderTableBlock(rows: string[]): string[] {
  if (rows.length < 2) return rows;
  const firstRow = rows[0];
  if (firstRow === undefined) return rows;
  const header = splitTableRow(firstRow);
  const body = rows.slice(2).map(splitTableRow);
  const colCount = Math.max(header.length, ...body.map((r) => r.length));
  const widths = Array.from({ length: colCount }, (_, c) =>
    Math.max(
      MARKDOWN_DEFAULT_INDENT,
      visibleWidth(header[c] ?? ""),
      ...body.map((r) => visibleWidth(r[c] ?? "")),
    ),
  );
  /** Padding theo cột hiển thị: ô đã có màu/ký tự rộng vẫn thẳng cột. */
  const padCell = (text: string, w: number): string =>
    text + " ".repeat(Math.max(0, w - visibleWidth(text)));
  const formatRow = (cells: string[], styled: (text: string) => string) => {
    // Style inline TRƯỚC khi pad: style chèn ANSI nên phải đo lại visibleWidth.
    const padded = Array.from({ length: colCount }, (_, c) =>
      padCell(styleInline(cells[c] ?? ""), widths[c] ?? 0),
    );
    return ` ${styled(padded.join(" │ "))} `;
  };
  // Viền phải khớp ĐÚNG từng cột của dòng nội dung. Dòng có dạng
  //   " " + ô0 + " │ " + ô1 + " "
  // nên ký tự phân cách │ nằm ngay sau 1+w₀+1 ký tự; để ┬/┼ trùng cột với │,
  // đoạn viền đầu và cuối dài w+1, đoạn giữa dài w+2 (viền cũ cộng thêm
  // MARKDOWN_DEFAULT_INDENT=4 → thừa 2 cột mỗi đoạn, bảng lệch hàng cột).
  const border = (left: string, mid: string, right: string) =>
    `${left}${widths
      .map((w, c) => "─".repeat((w ?? 0) + (c === 0 || c === widths.length - 1 ? 1 : 2)))
      .join(mid)}${right}`;
  return [
    border("┌", "┬", "┐"),
    formatRow(header, (text) => theme.bold(text)),
    border("├", "┼", "┤"),
    ...body.map((cells) => formatRow(cells, (text) => text)),
    border("└", "┴", "┘"),
  ];
}

/**
 * Áp kiểu chữ nội tuyến: `code`, **bold**, *italic*, [text](url), $latex$,
 * ~~strikethrough~~, <!-- HTML comment -->.
 *
 * Hai thay đổi so với bản cũ:
 *  - liên kết GIỮ URL: pi-mono hiện URL trong ngoặc khi chữ khác đích (và bọc
 *    OSC 8 khi terminal hỗ trợ). Bản cũ bỏ hoàn toàn đích của link.
 *  - công thức toán `$...$` được render bằng renderLatex của tầng core thay vì
 *    hiện nguyên chuỗi "$x^2$".
 */

export function styleInline(line: string): string {
  let out = line;
  out = out.replace(/`([^`]+)`/g, (_m, code) => fg("code", code));
  out = out.replace(/\$([^$]+)\$/g, (_m, formula) => {
    const rendered = renderLatex(formula);
    return rendered !== undefined ? fg("mdCode", rendered) : `$${formula}$`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, (_m, text) => theme.bold(text));
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, (_m, pre, text) => `${pre}${theme.italic(text)}`);
  out = out.replace(/~~([^~]+)~~/g, (_m, text) => `\x1b[9m${text}\x1b[29m`);
  out = out.replace(/<!--([\s\S]*?)-->/g, (_m, comment) => fg("dim", `<!--${comment}-->`));
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text, url) =>
    text === url ? fg("link", text) : `${fg("link", text)}${fg("mdLinkUrl", ` (${url})`)}`,
  );
  return out;
}

/**
 * Tô sáng một dòng mã theo ngôn ngữ. Trả về chuỗi đã có mã ANSI; ngôn ngữ
 * không nhận diện thì dùng màu codeBlock như trước.
 */
