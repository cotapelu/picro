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
import { wrapTextWithAnsi, visibleWidth } from "../../../ui-shared/text/TerminalText.js";
import { highlightSyntax, themeTokenFor, type SyntaxTokenType } from "../core/syntax-highlight.js";
import {
  MARKDOWN_DEFAULT_WRAP_WIDTH,
  MARKDOWN_BLOCKQUOTE_INDENT,
} from "../../../ui-shared/constants.js";

import { parseBlocks, parseListItem, LIST_INDENT, styleInline } from "./markdown-parse.js";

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