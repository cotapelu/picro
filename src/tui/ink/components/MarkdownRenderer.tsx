// MarkdownRenderer - render markdown thành văn bản cho terminal
// Bắt chước nguyên tắc pi-mono components/markdown.ts:
//   - Tách theo khối (heading, paragraph, code, list, table, quote, hr)
//   - Cắt/đệm mỗi dòng theo đúng chiều rộng khả dụng
//   - Kiểu chữ theo theme: tiêu đề đậm, mờ cho gợi ý, xanh cho liên kết
// Viet lai bang Ink TSX, khong copy code truc tiep.

import React, { useMemo } from "react";
import { Box, Text } from "ink";
import { theme, fg } from "../theme/index.js";
import { classifyMarkdownLine, clipMarkdownLine, padMarkdownLine } from "../../../ui-shared/markdown/markdown-layout.js";
import { renderLatex } from "../../../ui-shared/latex/Latex.js";
import { wrapTextWithAnsi, visibleWidth } from "../../../ui-shared/text/TerminalText.js";
import { highlightSyntax, normalizeLanguage, themeTokenFor, type SyntaxTokenType } from "../core/syntax-highlight.js";
import {
  MARKDOWN_DEFAULT_INDENT,
  MARKDOWN_LIST_INDENT,
  MARKDOWN_DEFAULT_WRAP_WIDTH,
  MARKDOWN_BLOCKQUOTE_INDENT,
} from "../../../ui-shared/constants.js";

const MIN_CONTENT_WIDTH = 20;
export interface MarkdownRendererProps {
  content: string;
  width?: number;
  /** Hàm biến đổi markdown của extension. */
  transform?: (markdown: string, availableWidth: number) => string;
  /** Đệm ngang cho nội dung. */
  paddingX?: number;
  /** In nghiêng toàn bộ khối (dùng cho thinking). */
  italic?: boolean;
  /** Token màu chữ cho cả khối. */
  color?: string;
  /** Token màu nền cho từng dòng (dùng cho user message). */
  bgColor?: string;
}

/** Đệm dây đủ chiều rộng để viền khối đều nhau. */
interface Block {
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
function tryCollectTable(
  lines: string[],
  i: number,
  isDelimiterRow: (line: string) => boolean,
): { lines: string[]; endIndex: number } | null {
  const raw = lines[i];
  const next = lines[i + 1];
  if (next === undefined || !raw.includes("|") || !isDelimiterRow(next)) {
    return null;
  }
  const collected = [raw, next];
  let j = i + 1;
  while (
    j + 1 < lines.length &&
    (lines[j + 1] ?? "").includes("|") &&
    (lines[j + 1] ?? "").trim() !== ""
  ) {
    collected.push(lines[j + 1]);
    j++;
  }
  return { lines: collected, endIndex: j };
}

/** Tách markdown thô thành các khối hiển thị. */
/** Trạng thái tạm khi phân tích markdown thành khối. */
interface ParseState {
  blocks: Block[];
  buffer: string[];
  inFence: boolean;
  fenceBuffer: string[];
  fenceLanguage: string;
  tableBuffer: string[];
}

function parseBlocks(source: string): Block[] {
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
function isDelimiterRow(line: string): boolean {
  return /^\s*\|?[\s]*:?-{1,}:?[\s]*(\|[\s]*:?-{1,}:?[\s]*)*\|?\s*$/.test(line);
}

/** Xả cả block văn và block bảng đang chờ. */
function flushPending(state: ParseState): void {
  flushTextBlock(state);
  flushTable(state);
}

/** Đưa buffer văn hiện tại thành một block (có thể là danh sách). */
function flushTextBlock(state: ParseState): void {
  if (state.buffer.length === 0) return;
  const list = state.buffer.some((line) => LIST_ITEM_RE.test(line));
  state.blocks.push({ lines: state.buffer, list });
  state.buffer = [];
}

/** Đưa bảng đang chờ thành block bảng. */
function flushTable(state: ParseState): void {
  if (state.tableBuffer.length === 0) return;
  state.blocks.push({ lines: renderTableBlock(state.tableBuffer), table: true });
  state.tableBuffer = [];
}

/** Bắt đầu một bảng mới sau khi đã xả các block trước đó. */
function startTable(state: ParseState, tableLines: string[]): void {
  flushTextBlock(state);
  state.tableBuffer = tableLines;
  flushTable(state);
}

/** Đưa fence đang chờ thành block code. */
function flushFence(state: ParseState): void {
  if (state.fenceBuffer.length === 0) return;
  state.blocks.push({ lines: state.fenceBuffer, fenced: true, language: state.fenceLanguage });
  state.fenceBuffer = [];
  state.fenceLanguage = "text";
}

/** Mở hoặc đóng fence tại dòng ``` */
function toggleFence(state: ParseState, raw: string): void {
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
const LIST_ITEM_RE = /^(\s*)(?:([-+*])|(\d{1,9})([.)]))\s+(?:\[([ xX])\]\s+)?(.*)$/;

/** Khoảng thụt của mỗi cấp danh sách lồng nhau. */
const LIST_INDENT = MARKDOWN_LIST_INDENT;

/** Ký hiệu bullet theo cấc độ, giống cách markdown viewer chọn bullet khác nhau. */
const LIST_BULLETS = ["•", "◦", "▪"];

interface ParsedListLine {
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
function listDepth(indent: number, stack: number[]): number {
  while (stack.length > 1 && indent < (stack[stack.length - 1] ?? 0)) stack.pop();
  if (indent > (stack[stack.length - 1] ?? 0)) stack.push(indent);
  return stack.length - 1;
}

/** Phân tích một dòng thành (cấp, marker, nội dung); undefined nếu không phải mục. */
function parseListItem(raw: string, stack: number[], counters: number[]): ParsedListLine | undefined {
  const match = LIST_ITEM_RE.exec(raw);
  if (!match) return undefined;
  const depth = listDepth(match[1].length, stack);
  // Marker nằm trước nội dung: bullet/đánh số trước, cờ task theo sau (pi-mono).
  const task = match[5] !== undefined ? `[${match[5].toLowerCase() === "x" ? "x" : " "}] ` : "";
  if (match[3] !== undefined) {
    counters.length = depth + 1;
    counters[depth] = (counters[depth] ?? 0) + 1;
    return { depth, marker: `${counters[depth]}${match[4]} ${task}`, text: match[6] ?? "" };
  }
  return { depth, marker: `${LIST_BULLETS[depth % LIST_BULLETS.length]} ${task}`, text: match[6] ?? "" };
}

/**
 * Render khối danh sách: giữ cấp lồng nhau, marker riêng theo cấc độ, đánh số
 * lại ordered list (đếm trong từng danh sách), wrap nội dung và thụt lùi các
 * dòng nối tiếp cho đúng cột.
 */
function renderListBlock(lines: string[], contentWidth: number): string[] {
  const stack: number[] = [0];
  const counters: number[] = [];
  const out: string[] = [];
  for (const raw of lines) {
    if (raw.trim() === "") {
      out.push("");
      continue;
    }
    const item = parseListItem(raw, stack, counters);
    const indent = " ".repeat((item?.depth ?? 0) * LIST_INDENT);
    const text = item ? styleInline(item.text) : styleInline(raw.trim());
    // Dòng nối tiếp (không phải mục) và các dòng wrap sau đều thụt về cột nội dung.
    const hang = item === undefined ? " ".repeat(LIST_INDENT) : " ".repeat(item.marker.length);
    const marker = item ? fg("listBullet", item.marker) : "";
    const wrapped = wrapTextWithAnsi(text, Math.max(4, contentWidth - indent.length - hang.length));
    wrapped.forEach((line, index) => {
      const prefix = index === 0 && item !== undefined ? marker : hang;
      out.push(clipMarkdownLine(`${indent}${prefix}${line}`, contentWidth));
    });
  }
  return out;
}

/** Tách một dòng bảng thành các ô (bỏ dấu | hai đầu). */
function splitTableRow(line: string): string[] {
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
function renderTableBlock(rows: string[]): string[] {
  if (rows.length < 2) return rows;
  const header = splitTableRow(rows[0]);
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
function styleInline(line: string): string {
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
function highlightCodeLine(line: string, language: string): string {
  if (language === "text" || language === "markdown") {
    return fg("codeBlock", line);
  }
  try {
    const { tokens } = highlightSyntax(line, language);
    return tokens
      .map((token) =>
        token.type === "plain"
          ? token.value
          : fg(themeTokenFor(token.type as SyntaxTokenType), token.value),
      )
      .join("");
  } catch {
    // Tokenizer lỗi: giữ màu codeBlock để không mất nội dung.
    return fg("codeBlock", line);
  }
}

/** Áp kiểu theo loại dòng. Danh sách do `renderListBlock` lo (một nơi quyết marker). */
function styleLine(line: string): string {
  const trimmed = line.trimStart();
  switch (classifyMarkdownLine(trimmed)) {
    case "heading": {
      const text = trimmed.replace(/^#{1,6}\s/, "");
      return `${theme.bold(fg("heading", text))}`;
    }
    case "quote":
      return `${fg("quote", "│ ")}${styleInline(trimmed.replace(/^>\s?/, ""))}`;
    case "hr":
      return fg("hr", "─".repeat(MARKDOWN_BLOCKQUOTE_INDENT));
    default:
      return styleInline(line);
  }
}

/**
 * Render markdown thành MẢNG DÒNG (đã có màu ANSI) — dùng cho CẢ hai mục đích:
 *   1. MarkdownRenderer render trực tiếp mảng này
 *   2. transcriptLineCount đo chiều cao bằng CHÍNH XÁC pipeline này
 *
 * Đo và render phải dùng cùng một hàm. Nếu không, số dòng đo sẽ lệch với số
 * dòng thực (ví dụ bảng markdown: 5 dòng render vs 3 dòng plain-wrap) →
 * transcript slice giữ quá nhiều items → frame cao hơn terminal → Ink bị
 * terminal scroll, fragment cũ kẹt trên màn hình (xem transcript-measure.test.tsx).
 */
/**
 * Cache module-level cho markdownToLines: key = content + width + paddingX +
 * italic (transform là function ổn định trong khi stream, không cần hash).
 * Mục đích: itemLineCount (đo số dòng) và MarkdownRenderer (render thực tế)
 * cùng parse cùng một nội dung thinking → lần thứ 2 hit cache, tránh parse
 * trùng từ đầu mỗi chunk stream → giảm nháy màn hình khi reasoning dài.
 * Cache không giới hạn kích thước vì trong session stream chỉ có ít nội dung
 * duy nhất (item cuối đang thay đổi) là miss cache; các item cũ hit cache mãi.
 */
const markdownLinesCache = new Map<string, string[]>();

function markdownLinesCacheKey(
  content: string,
  width: number,
  paddingX: number,
  italic: boolean,
): string {
  return `${width}:${paddingX}:${italic ? 1 : 0}|${content}`;
}

export function markdownToLines(
  content: string,
  width = MARKDOWN_DEFAULT_WRAP_WIDTH,
  transform?: (markdown: string, availableWidth: number) => string,
  paddingX = 0,
  italic = false,
): string[] {
  const key = markdownLinesCacheKey(content, width, paddingX, italic);
  const cached = markdownLinesCache.get(key);
  if (cached !== undefined) return cached;

  const contentWidth = Math.max(MIN_CONTENT_WIDTH, width - paddingX * 2);
  const blocks = parseBlocks(content);
  const out: string[] = [];

  blocks.forEach((block) => {
    if (block.fenced) {
      out.push(...renderFencedBlock(block, contentWidth));
      return;
    }
    if (block.table) {
      out.push(...renderTableBlockFromBlock(block, contentWidth));
      return;
    }
    if (block.list) {
      out.push(...renderListBlock(block.lines, contentWidth));
      return;
    }
    out.push(...renderTextBlock(block, contentWidth, transform, italic));
  });

  markdownLinesCache.set(key, out);
  return out;
}

/** Render code block (fenced) thành các dòng hiển thị. */
function renderFencedBlock(block: any, contentWidth: number): string[] {
  const lines: string[] = [];
  const language = block.language ?? "text";
  const styledLines = block.lines.map((line: string) => highlightCodeLine(line, language));
  lines.push(fg("codeBlockBorder", "```"));
  for (const line of styledLines) {
    lines.push(padMarkdownLine(`  ${clipMarkdownLine(line, contentWidth - 2)}`, contentWidth));
  }
  lines.push(fg("codeBlockBorder", "```"));
  return lines;
}

/** Render table block (có thuộc tính table: true) thành các dòng hiển thị. */
function renderTableBlockFromBlock(block: any, contentWidth: number): string[] {
  const lines: string[] = [];
  for (const line of block.lines) {
    lines.push(clipMarkdownLine(line, contentWidth));
  }
  return lines;
}

/** Render text block (không fenced, không table, không list) thành các dòng hiển thị. */
function renderTextBlock(
  block: any,
  contentWidth: number,
  transform?: (markdown: string, availableWidth: number) => string,
  italic = false,
): string[] {
  const lines: string[] = [];
  const sourceLines = transform ? transform(block.lines.join("\n"), contentWidth).split("\n") : block.lines;
  sourceLines.forEach((line: string) => {
    const styled = styleLine(line);
    const final = italic ? italicize(styled) : styled;
    for (const wrapped of wrapTextWithAnsi(final, contentWidth)) {
      lines.push(clipMarkdownLine(wrapped, contentWidth));
    }
  });
  return lines;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  width = MARKDOWN_DEFAULT_WRAP_WIDTH,
  transform,
  paddingX = 0,
  italic = false,
  color,
  bgColor,
}) => {
  const rendered = useMemo(
    () => markdownToLines(content, width, transform, paddingX, italic),
    [content, width, transform, paddingX, italic],
  );

  const left = " ".repeat(paddingX);
  const contentWidth = Math.max(MIN_CONTENT_WIDTH, width - paddingX * 2);

  return (
    <Box flexDirection="column">
      {rendered.map((line, i) => {
        let styled = line === "" ? " " : `${left}${line}`;
        if (color) styled = fg(color, styled);
        if (bgColor) {
          // Pad mỗi dòng đến cùng chiều rộng khung nhìn trước khi tô nền,
          // để background hiện cả hàng chứ không chỉ đến hết chữ.
          const pad = " ".repeat(Math.max(0, contentWidth - visibleWidth(styled)));
          styled = theme.bg(bgColor, styled + pad);
        }
        // Ink bỏ hoàn toàn <Text></Text> nên dòng trống phải là một dấu cách,
        // nếu không mọi đoạn văn liền mạch không có phân cách.
        return <Text key={`md-${i}`}>{styled}</Text>;
      })}
    </Box>
  );
}

/** Bọc nghiêng một dòng đã tô màu, gi nguyên mã ANSI. */
function italicize(line: string): string {
  if (line.length === 0) return line;
  return `\x1b[3m${line}\x1b[23m`;
}