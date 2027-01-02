// SPDX-License-Identifier: Apache-2.0
/**
 * Markdown block/inline styling for the terminal renderer.
 *
 * Extracted from MarkdownRenderer so the line-level rules are testable without
 * Ink's renderer. Two defects the inline version had:
 *
 * 1. `styleInline` applied inline-code/bold/italic with chained String.replace
 *    whose patterns matched ACROSS a line that already contained escapes, and the
 *    link pattern dropped the URL entirely - so [text](url) lost the target.
 * 2. `clipLine` measured the ANSI-stripped line but sliced the RAW string, so
 *    escape bytes consumed the budget (the same defect as TreeSelector and
 *    StatusBar) and the cut could land inside an escape sequence.
 */

import { visibleWidth } from "../text/TerminalText.js";
import { stripAnsiCodes } from "../../utils/ansi.js";


/** Loại dòng markdown. */
export type MarkdownLineKind = "heading" | "bullet" | "ordered" | "quote" | "hr" | "paragraph";

const HEADING_RE = /^#{1,6}\s/;
const BULLET_RE = /^[-*+]\s/;
const ORDERED_RE = /^(\d+)\.\s(.*)$/;
const QUOTE_RE = /^>\s?/;
const HR_RE = /^(-{3,}|\*{3,})$/;

/**
 * Độ dài (theo ký tự) của escape sequence bắt đầu tại `pos`, hoặc -1 nếu không
 * phải escape. Nhận cả SGR (ESC[..m), OSC (ESC]..BEL/ST) và APC (ESC_..ST),
 * vì một dòng markdown đã tô màu có thể chứa hyperlink OSC 8.
 */
function findSgrEnd(line: string, start: number): number {
  for (let j = start; j < line.length; j++) {
    const c = line[j];
    if (c === "m" || c === "G" || c === "K" || c === "H" || c === "J") return j + 1 - start;
  }
  return -1;
}

function findOscOrApcEnd(line: string, start: number): number {
  for (let j = start; j < line.length; j++) {
    if (line[j] === "\x07") return j + 1 - start;
    if (line[j] === "\x1b" && line[j + 1] === "\\") return j + 2 - start;
  }
  return -1;
}

function escapeLengthAt(line: string, pos: number): number {
  if (line[pos] !== "\x1b") return -1;
  const next = line[pos + 1];
  if (next === "[") {
    const len = findSgrEnd(line, pos + 2);
    return len > 0 ? len + 2 : -1;
  }
  if (next === "]" || next === "_") {
    const len = findOscOrApcEnd(line, pos + 2);
    return len > 0 ? len + 2 : -1;
  }
  return -1;
}

/** Phân loại một dòng markdown (đã bỏ khoảng trắng đầu). */
export function classifyMarkdownLine(line: string): MarkdownLineKind {
  const trimmed = line.trimStart();
  if (HEADING_RE.test(trimmed)) return "heading";
  if (BULLET_RE.test(trimmed)) return "bullet";
  if (ORDERED_RE.test(trimmed)) return "ordered";
  if (QUOTE_RE.test(trimmed)) return "quote";
  if (HR_RE.test(trimmed)) return "hr";
  return "paragraph";
}

/**
 * Cắt một dòng đã tô màu theo số cột HIỂN THỊ.
 *
 * Walks whole graphemes and swallows escape sequences without spending budget,
 * so the result never exceeds maxWidth columns and never ends inside an escape.
 * When the line overflows, one column is reserved for the ellipsis.
 */
export function clipMarkdownLine(line: string, maxWidth: number, ellipsis = "…"): string {
  const width = Math.max(0, Math.floor(maxWidth));
  if (width === 0) return "";

  const needsEllipsis = visibleWidth(line) > width;
  if (!needsEllipsis) return line;

  const budget = Math.max(0, width - Math.max(1, visibleWidth(ellipsis)));
  const graphemes = (value: string): string[] =>
    [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)].map((s) => s.segment);

  let used = 0;
  let taken = "";
  let i = 0;
  while (i < line.length) {
    const escapeLen = escapeLengthAt(line, i);
    if (escapeLen > 0) {
      // Swallow the whole escape sequence (SGR/OSC/APC): it costs no columns.
      // The old loop hunted for "m" only, so an OSC 8 hyperlink had no "m" terminator
      // and the scan consumed the rest of the line as "escape", truncating far too
      // early and dropping visible text.
      taken += line.slice(i, i + escapeLen);
      i += escapeLen;
      continue;
    }
    const grapheme = graphemes(line.slice(i))[0] ?? line[i];
    if (grapheme === undefined) break;
    const graphemeWidth = visibleWidth(grapheme);
    if (used + graphemeWidth > budget) break;
    taken += grapheme;
    used += graphemeWidth;
    i += grapheme.length;
  }
  return `${taken}${ellipsis}`;
}

/** Đệm dây đủ chiều rộng để viền khối đều nhau (không tính ANSI). */
export function padMarkdownLine(line: string, width: number): string {
  const missing = Math.max(0, Math.floor(width) - visibleWidth(line));
  return line + " ".repeat(missing);
}

/** Cắt bỏ escape khỏi chuỗi, để đo hoặc so sánh văn bản thuần. */
export function stripAnsiSequences(text: string): string {
  return stripAnsiCodes(text);
}
