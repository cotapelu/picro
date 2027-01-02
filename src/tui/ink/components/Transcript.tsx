// Transcript - renderer hội thoại đầy đủ (tầng view)
// Bắt chước nguyên tắc pi-mono ChatViewport + renderSessionEntries:
//   - user message: markdown chữ userMessageText (không có dòng marker vô hình)
//   - assistant message: khối thinking (nghiêng/mờ) rồi khối text (markdown)
//   - tool execution: hộp nền theo trạng thái + preview thu gọn
//   - bash execution: viền động + lệnh in đậm + đầu ra muted
//   - summary/custom: khối customMessageBg
// Đơn vị cuộn là DÒNG HIỂN THỊ: mỗi tin nhắn được "đo" trước rồi mới cắt theo
// khung nhìn, đúng như ScrollView của pi-mono (không cuộn theo số tin nhắn).
// Port sang Ink TSX, không copy code trực tiếp.
/* eslint-disable complexity */

import React, { useContext, useEffect, useMemo } from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { UserMessage } from "./UserMessage.js";
import { markdownToLines } from "./MarkdownRenderer.js";
import { AssistantMessage } from "./AssistantMessage.js";
import { ToolExecution } from "./ToolExecution.js";
import { CMDInappExecution } from "./CMDInappExecution.js";
import { CustomMessage } from "./CustomMessage.js";
import { SkillInvocation } from "./SkillInvocation.js";
import { SummaryMessages } from "./SummaryMessages.js";
import { wrapTextWithAnsi } from "../../../ui-shared/text/TerminalText.js";
import type { MarkdownTransformer } from "../../../modes/interactive/renderers/markdown-transform.js";
import type { TranscriptItem } from "../../../modes/interactive/types.js";
import { ScrollViewContext } from "./ScrollView.js";
import {
  TRANSCRIPT_DEFAULT_LINE_LIMIT,
  TRANSCRIPT_MAX_LINE_LENGTH,
} from "../../../ui-shared/constants.js";

const MIN_CONTENT_WIDTH = 20;
export type { TranscriptItem };

export interface TranscriptProps {
  items: TranscriptItem[];
  /** Chiều rộng khung nhìn để wrap. */
  width?: number;
  /** Số dòng tối đa hiển thị (khung nhìn). */
  maxLines?: number;
  /** Bỏ qua `maxLines` dòng đầu (cuộn). */
  skipLines?: number;
  /** Tool output đang mở rộng (Ctrl+T). */
  toolsExpanded?: boolean;
  /** Ẩn khối thinking của assistant. */
  hideThinkingBlock?: boolean;
  /** Nhãn thay thế khi thinking bị ẩn. */
  hiddenThinkingLabel?: string;
  /** Markdown transformers for rendering (mermaid, extensions). */
  markdownTransformers?: readonly MarkdownTransformer[];
  /** Tổng số dòng của TOÀN BỘ transcript (để ScrollView tính maxScroll). Nếu không truyền, tính từ items. */
  totalLines?: number;
  /** Chiều cao viewport thực tế (số dòng hiển thị được) để ScrollView tính maxScroll. */
  viewportHeight?: number;
}

/**
 * Đệm ngang mà TranscriptRow áp cho message markdown (pad = 1).
 * PHẢI khớp với giá trị pad trong TranscriptRow, nếu không phép đo lệch render.
 */
const MARKDOWN_PAD = 1;

/**
 * Chiều rộng nội dung mà MarkdownRenderer thực sự nhận:
 * TranscriptRow truyền width = max(20, width - pad*2), MarkdownRenderer lại
 * trừ thêm paddingX*2 → hai bước max/trừ phải lặp lại y hệt ở đây.
 */
function markdownContentWidth(width: number): number {
  return Math.max(MIN_CONTENT_WIDTH, Math.max(MIN_CONTENT_WIDTH, width - MARKDOWN_PAD * 2) - MARKDOWN_PAD * 2);
}

/** Ghi chú kết thúc bất thường — PHẢI khớp AssistantMessage.stopNote(). */
function assistantStopNoteLines(item: TranscriptItem, width: number): string[] {
  if (item.stopReason === "length") {
    return wrapTextWithAnsi("Phản hồi bị cắt trước khi hoàn thành.", width);
  }
  if (item.stopReason === "aborted") {
    const msg = item.errorMessage && item.errorMessage !== "Request was aborted"
      ? item.errorMessage
      : "Thao tác đã bị hủy";
    return wrapTextWithAnsi(msg, width);
  }
  if (item.stopReason === "error") {
    return wrapTextWithAnsi(`Lỗi: ${item.errorMessage || "Không rõ"}`, width);
  }
  return [];
}

function itemToLines(item: TranscriptItem, width: number): string[] {
  const w = Math.max(TRANSCRIPT_DEFAULT_LINE_LIMIT, width);
  switch (item.kind) {
    case "user":
      return markdownToLines(item.text ?? "", markdownContentWidth(w));
    case "assistant": {
      const mw = markdownContentWidth(w);
      const lines: string[] = [];
      if (item.thinking) lines.push(...markdownToLines(item.thinking, mw));
      if (item.text) lines.push(...markdownToLines(item.text.trim(), mw));
      lines.push(...assistantStopNoteLines(item, w));
      return lines.length > 0 ? lines : [""];
    }
    case "tool": {
      const lines = wrapTextWithAnsi(
        [
          `${item.toolName ?? "tool"}`,
          item.toolResult
            ? item.toolResult.content
                .filter((c) => c.type === "text" && c.text)
                .map((c) => c.text)
                .join("\n")
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
        w,
      );
      // ToolExecution render thêm các dòng KHÔNG nằm trong output text:
      if (item.toolPartial) lines.push("Đang chạy…"); // spinner row khi tool đang chạy
      if (item.toolResult?.isError) lines.push("✗ Thất bại — xem output phía trên.");
      const imageCount = item.toolResult?.content?.filter((c) => c.type === "image").length ?? 0;
      for (let i = 0; i < imageCount; i++) lines.push(...Array.from({ length: 16 }, () => ""));
      return lines;
    }
    case "bash": {
      const lines = wrapTextWithAnsi(
        [`$ ${item.command ?? ""}`, item.output ?? ""].filter(Boolean).join("\n"),
        w,
      );
      // CMDInappExecution luôn render 1 dòng trạng thái ("✓ xong"/"○ Đã hủy"/"✗ …").
      lines.push("✓ xong");
      return lines;
    }
    case "system":
      return wrapTextWithAnsi(item.text ?? "", w);
    default:
      return wrapTextWithAnsi(item.label ?? item.customType ?? item.summary ?? "", w);
  }
}

/**
 * Hash nhẹ của các trường ảnh hưởng số dòng render. Dùng làm cache key thay
 * cho tham chiếu object — vì controller thường tạo object item mới trên mỗi
 * stream delta (thinking dài dần), WeakMap keyed by reference sẽ miss cache
 * mọi frame → parse lại markdown thinking dài hàng 50ms → nháy màn hình.
 * Với content-hash, item có nội dung giống hệt (dù object mới) vẫn hit cache.
 * Chỉ item đang stream (nội dung thay đổi mỗi chunk) mới miss cache — và
 * đó chỉ là duy nhất 1 item cuối cùng.
 */
function hashItemContent(item: TranscriptItem): string {
  const parts: string[] = [];
  if (item.kind) parts.push(`k:${item.kind}`);
  if (item.text) parts.push(`t:${item.text}`);
  if (item.thinking) parts.push(`th:${item.thinking}`);
  if (item.summary) parts.push(`s:${item.summary}`);
  if (item.label) parts.push(`l:${item.label}`);
  if (item.stopReason) parts.push(`r:${item.stopReason}`);
  if (item.errorMessage) parts.push(`e:${item.errorMessage}`);
  if (item.toolName) parts.push(`tn:${item.toolName}`);
  if (item.command) parts.push(`c:${item.command}`);
  if (item.output) parts.push(`o:${item.output}`);
  if (item.toolPartial !== undefined) parts.push(`p:${item.toolPartial}`);
  if (item.running !== undefined) parts.push(`rn:${item.running}`);
  if (item.exitCode !== undefined) parts.push(`ec:${item.exitCode}`);
  if (item.cancelled !== undefined) parts.push(`ca:${item.cancelled}`);
  if (item.toolExpanded !== undefined) parts.push(`te:${item.toolExpanded}`);
  if (item.excludeFromContext !== undefined) parts.push(`ef:${item.excludeFromContext}`);
  return parts.join("|");
}

/**
 * Giới hạn kích thước cache để tránh unbounded growth khi transcript dài.
 * LRU đơn giản: khi vượt giới hạn, xóa entry cũ nhất.
 */
const MAX_LINE_COUNT_CACHE = 2000;
const lineCountCache = new Map<string, number>();
const cacheOrder: string[] = [];

function evictIfNeeded(): void {
  while (cacheOrder.length > MAX_LINE_COUNT_CACHE) {
    const oldest = cacheOrder.shift();
    if (oldest) lineCountCache.delete(oldest);
  }
}

export function itemLineCount(item: TranscriptItem, width: number): number {
  const cacheKey = `${item.id ?? "no-id"}:${width}:${hashItemContent(item)}`;
  const cached = lineCountCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const count = itemToLines(item, width).length;
  lineCountCache.set(cacheKey, count);
  cacheOrder.push(cacheKey);
  evictIfNeeded();
  return count;
}

/** Render một mục transcript. */
function renderUserMessage(item: TranscriptItem, pad: number, width: number, markdownTransformers: readonly MarkdownTransformer[]): React.ReactNode {
  return <UserMessage text={item.text ?? ""} outputPad={pad} width={width} markdownTransformers={markdownTransformers} />;
}

function renderAssistantMessage(item: TranscriptItem, pad: number, width: number, markdownTransformers: readonly MarkdownTransformer[], hideThinkingBlock?: boolean, hiddenThinkingLabel?: string): React.ReactNode {
  return (
    <AssistantMessage
      message={{
        content: [
          ...(item.thinking ? [{ type: "thinking", thinking: item.thinking }] : []),
          ...(item.text ? [{ type: "text", text: item.text }] : []),
        ] as Array<{ type: string; text?: string; thinking?: string }>,
        stopReason: item.stopReason,
        errorMessage: item.errorMessage,
      }}
      outputPad={pad}
      width={width}
      hideThinkingBlock={hideThinkingBlock}
      hiddenThinkingLabel={hiddenThinkingLabel}
      markdownTransformers={markdownTransformers}
    />
  );
}

function renderToolMessage(item: TranscriptItem, pad: number, width: number, toolsExpanded: boolean): React.ReactNode {
  return (
    <ToolExecution
      toolName={item.toolName ?? "tool"}
      toolCallId={item.id}
      args={item.toolArgs ?? {}}
      result={item.toolResult}
      expanded={item.toolExpanded ?? toolsExpanded}
      outputPad={pad}
      width={width}
    />
  );
}

function renderBashMessage(item: TranscriptItem, pad: number, width: number, toolsExpanded: boolean): React.ReactNode {
  return (
    <CMDInappExecution
      command={item.command ?? ""}
      output={item.output}
      excludeFromContext={item.excludeFromContext}
      outputPad={pad}
      expanded={item.expanded ?? toolsExpanded}
      running={item.running}
      exitCode={item.exitCode}
      cancelled={item.cancelled}
      width={width}
    />
  );
}

function renderCustomMessage(item: TranscriptItem, pad: number, width: number, markdownTransformers: readonly MarkdownTransformer[]): React.ReactNode {
  return (
    <CustomMessage
      message={{ customType: item.customType ?? "custom", content: item.text ?? "" }}
      outputPad={pad}
      width={width}
      markdownTransformers={markdownTransformers}
    />
  );
}

function renderSkillMessage(item: TranscriptItem, pad: number, width: number, markdownTransformers: readonly MarkdownTransformer[]): React.ReactNode {
  return item.summary ? (
    <SkillInvocation
      skillBlock={{ name: item.label ?? "skill", content: item.summary, userMessage: item.text }}
      outputPad={pad}
      width={width}
      markdownTransformers={markdownTransformers}
    />
  ) : null;
}

function renderCompactionMessage(item: TranscriptItem, pad: number, width: number, markdownTransformers: readonly MarkdownTransformer[]): React.ReactNode {
  return (
    <SummaryMessages
      kind="compaction"
      summary={item.summary ?? ""}
      tokensBefore={item.tokensBefore ?? 0}
      outputPad={pad}
      width={width}
      markdownTransformers={markdownTransformers}
    />
  );
}

function renderBranchMessage(item: TranscriptItem, pad: number, width: number, markdownTransformers: readonly MarkdownTransformer[]): React.ReactNode {
  return (
    <SummaryMessages
      kind="branch"
      summary={item.summary ?? ""}
      outputPad={pad}
      width={width}
      markdownTransformers={markdownTransformers}
    />
  );
}

function renderDefaultMessage(item: TranscriptItem, pad: number): React.ReactNode {
  const t = getTheme();
  return (
    <Box paddingX={pad}>
      <Text>{t.fg("muted", item.text ?? "")}</Text>
    </Box>
  );
}

const TranscriptRow: React.FC<{ item: TranscriptItem; width: number; toolsExpanded: boolean; hideThinkingBlock?: boolean; hiddenThinkingLabel?: string; markdownTransformers?: readonly MarkdownTransformer[] }> = ({
  item,
  width,
  toolsExpanded,
  hideThinkingBlock,
  hiddenThinkingLabel,
  markdownTransformers = [],
}) => {
  const pad = 1;

  switch (item.kind) {
    case "user":
      return renderUserMessage(item, pad, width, markdownTransformers);
    case "assistant":
      return renderAssistantMessage(item, pad, width, markdownTransformers, hideThinkingBlock, hiddenThinkingLabel);
    case "tool":
      return renderToolMessage(item, pad, width, toolsExpanded);
    case "bash":
      return renderBashMessage(item, pad, width, toolsExpanded);
    case "custom":
      return renderCustomMessage(item, pad, width, markdownTransformers);
    case "skill":
      return renderSkillMessage(item, pad, width, markdownTransformers);
    case "compaction":
      return renderCompactionMessage(item, pad, width, markdownTransformers);
    case "branch":
      return renderBranchMessage(item, pad, width, markdownTransformers);
    default:
      return renderDefaultMessage(item, pad);
  }
};

export { TranscriptRow };

/**
 * Transcript: vùng hội thoại có cuộn theo dòng.
 *
 * App tính tổng số dòng bằng itemToLines (cùng công thức wrap với renderer), rồi
 * truyền skipLines; component này chỉ render các mục còn lại. Cách này giữ được
 * "cuộn theo dòng" mà không cần một bộ layout engine như pi-mono.
 */
const TranscriptComponent = ({
  items,
  width = TRANSCRIPT_MAX_LINE_LENGTH,
  toolsExpanded = false,
  hideThinkingBlock = false,
  hiddenThinkingLabel = "Thinking...",
  markdownTransformers = [],
  totalLines: totalLinesProp,
  viewportHeight: viewportHeightProp,
}: TranscriptProps) => {
  const scrollView = useContext(ScrollViewContext);

  // Report total lines to ScrollView for follow-end tracking.
  // If totalLinesProp is provided (from App's full transcript), use that.
  // Otherwise compute from items (for backward compat).
  const totalLines = totalLinesProp ?? useMemo(() =>
    items.reduce((sum, item) => sum + itemLineCount(item, width), 0),
    [items, width]
  );

  // Report actual viewport height (number of displayable lines) for ScrollView's maxScroll calculation.
  const visibleLines = viewportHeightProp ?? Math.floor((items.reduce((sum, item) => sum + itemLineCount(item, width), 0) || 1));

  useEffect(() => {
    scrollView?.measureContent(totalLines);
    scrollView?.measureViewport(visibleLines);
  }, [scrollView, totalLines, visibleLines]);

  return (
    <Box flexDirection="column">
      {items.map((item) => (
        <TranscriptRow
          key={item.id}
          item={item}
          width={width}
          toolsExpanded={toolsExpanded}
          hideThinkingBlock={hideThinkingBlock}
          hiddenThinkingLabel={hiddenThinkingLabel}
          markdownTransformers={markdownTransformers}
        />
      ))}
    </Box>
  );
};

export const Transcript = React.memo(TranscriptComponent);

/** Tổng số dòng hiển thị của transcript (dùng cho maxScroll). */
export function transcriptLineCount(items: TranscriptItem[], width: number): number {
  return items.reduce((sum, item) => sum + itemLineCount(item, width), 0);
}

/** Item đang stream/chạy — không được drop khỏi cửa sổ trượt cuối. */
function isMutableItem(item: TranscriptItem): boolean {
  if (item.kind === "assistant" && !item.stopReason) return true;
  if (item.kind === "tool" && item.toolPartial) return true;
  if (item.kind === "bash" && item.running === true) return true;
  return false;
}

/** Cắt các mục theo `skipLines`/`maxLines` dòng hiển thị. */
export function sliceTranscript(
  items: TranscriptItem[],
  width: number,
  maxLines: number,
  skipLines: number,
): { items: TranscriptItem[]; dropped: number; totalLines: number } {
  if (maxLines <= 0) return { items: [], dropped: items.length, totalLines: 0 };
  const kept: TranscriptItem[] = [];
  let used = 0;
  let skipped = 0;
  let dropped = 0;

  const mutableTailStart = findMutableTailStart(items);

  for (let n = 0; n < items.length; n++) {
    const item = items[n];
    if (item === undefined) break;
    const lines = itemLineCount(item, width);
    if (skipped < skipLines) {
      const take = Math.min(skipLines - skipped, lines);
      skipped += take;
      if (take >= lines) {
        dropped++;
        continue;
      }
      dropped++;
      continue;
    }
    const isLast = n === items.length - 1;
    const isMutableTail = n >= mutableTailStart;
    if (used + lines > maxLines) {
      if (isLast || isMutableTail) {
        kept.push(item);
        used += lines;
      } else {
        dropped++;
      }
      continue;
    }
    kept.push(item);
    used += lines;
  }

  return { items: kept, dropped, totalLines: used };
}

/** Tìm vị trí bắt đầu của nhóm mutable cuối cùng (đang stream/chạy). */
function findMutableTailStart(items: readonly TranscriptItem[]): number {
  let mutableTailStart = items.length;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item === undefined || !isMutableItem(item)) break;
    mutableTailStart = i;
  }
  return mutableTailStart;
}

/** Gộp text thô từ một message content (mảng block hoặc chuỗi). */
export function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: string }).type === "text") {
      parts.push((block as { text?: string }).text ?? "");
    }
  }
  return parts.join("\n");
}

/** Gộp thinking từ một message content. */
export function extractThinkingText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: string }).type === "thinking") {
      const thinking = (block as { thinking?: string }).thinking;
      if (thinking && thinking.trim()) parts.push(thinking.trim());
    }
  }
  return parts.join("\n\n");
}

export default Transcript;
