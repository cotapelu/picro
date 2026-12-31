// SmoothTranscript - wrapper transcript mượt mà khi streaming
// Nguyên tắc tham khảo pi-mono:
//   - Differential rendering: chỉ vẽ phần thay đổi, không vẽ toàn bộ
//   - Debounce render khi streaming (50ms)
//   - Component reuse (React.memo trên mỗi row)
//   - Ink render batch trong một frame

import React, { useContext, useEffect, useMemo } from "react";
import { Box } from "ink";
import { ScrollViewContext } from "./ScrollView.js";
import { useSmoothTranscript } from "./useSmoothTranscript.js";
import { SmoothTranscriptRow } from "./SmoothTranscriptRow.js";
import { itemLineCount, type TranscriptItem } from "./Transcript.js";
import type { MarkdownTransformer } from "../../../modes/interactive/renderers/markdown-transform.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

interface SmoothTranscriptProps {
  /** Toàn bộ transcript items từ controller (full list). */
  items: TranscriptItem[];
  width?: number;
  toolsExpanded?: boolean;
  hideThinkingBlock?: boolean;
  hiddenThinkingLabel?: string;
  markdownTransformers?: readonly MarkdownTransformer[];
  /** Bật streaming mode (debounce ngắn hơn). */
  streaming?: boolean;
  /** Callback khi flush items mới. */
  onItemsChange?: (items: TranscriptItem[]) => void;
  /** Số dòng terminal (viewport). Nếu truyền, chỉ render cửa sổ nhìn thấy từ cuối lên. */
  viewportHeight?: number;
}

/**
 * Cắt text chỉ lấy n dòng cuối (split theo "\n"). Xấp xỉ số dòng hiển thị,
 * đủ dùng để tránh item quá dài làm overflow terminal → nháy.
 */
function truncateTextToLines(text: string, maxLines: number): string {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return lines.slice(-maxLines).join("\n");
}

/**
 * Cắt một TranscriptItem xuống chỉ còn maxLines dòng (xấp xỉ).
 * Ưu tiên giữ phần cuối của text/thinking. Dùng cho item quá dài làm overflow
 * terminal → nháy. Không drop hoàn toàn item như sliceTranscript cũ.
 */
function truncateItemToLines(item: TranscriptItem, width: number, maxLines: number): TranscriptItem {
  if (itemLineCount(item, width) <= maxLines) return item;

  const result = { ...item };

  if (item.kind === "assistant") {
    const thinkingLines = item.thinking ? item.thinking.split("\n").length : 0;
    const textLines = item.text ? item.text.split("\n").length : 0;

    if (thinkingLines > 0 && textLines > 0) {
      // Có cả thinking và text: giữ toàn bộ text, cắt thinking xuống phần còn lại.
      const remainingForThinking = maxLines - textLines;
      if (remainingForThinking > 0) {
        result.thinking = truncateTextToLines(item.thinking ?? "", remainingForThinking);
      } else {
        result.thinking = undefined;
      }
    } else if (thinkingLines > 0) {
      result.thinking = truncateTextToLines(item.thinking ?? "", maxLines);
    } else if (textLines > 0) {
      result.text = truncateTextToLines(item.text ?? "", maxLines);
    }
  } else if (item.text) {
    result.text = truncateTextToLines(item.text, maxLines);
  } else if (item.command) {
    result.command = truncateTextToLines(item.command, maxLines);
  } else if (item.output) {
    result.output = truncateTextToLines(item.output, maxLines);
  }

  return result;
}

/**
 * Cắt lấy đoạn cuối của items sao cho tổng số dòng <= maxLines.
 * Luôn giữ item cuối cùng (đang stream) dù vượt maxLines, nhưng cắt text/thinking
 * của item đó nếu quá dài để không overflow terminal.
 * Item trước đó nếu quá dài cũng bị cắt (không drop hoàn toàn như sliceTranscript cũ).
 * Các dòng cũ bị đẩy ra khỏi box — để terminal lo cuộn scrollback.
 */
function sliceViewportEnd(
  items: TranscriptItem[],
  width: number,
  maxLines: number,
): TranscriptItem[] {
  if (maxLines <= 0 || items.length === 0) return [];
  const kept: TranscriptItem[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item === undefined) break;
    const lines = itemLineCount(item, width);
    if (kept.length > 0 && used + lines > maxLines) {
      // Cắt item này để chỉ còn (maxLines - used) dòng, rồi dừng.
      const remaining = maxLines - used;
      if (remaining > 0) {
        kept.unshift(truncateItemToLines(item, width, remaining));
      }
      break;
    }
    kept.unshift(item);
    used += lines;
    if (used >= maxLines) break; // Đủ viewport, dừng sớm, không duyệt toàn bộ mảng
  }
  return kept;
}

function isStreamingActive(
  streaming: boolean,
  lastItem: TranscriptItem | undefined,
): boolean {
  return streaming || (lastItem?.kind === "assistant" && lastItem.stopReason === undefined && lastItem.text !== undefined);
}

function getItemKey(item: TranscriptItem, index: number): string {
  return item.id ?? `row-${index}`;
}

function areEqual(prev: SmoothTranscriptProps, next: SmoothTranscriptProps): boolean {
  if (prev.width !== next.width) return false;
  if (prev.toolsExpanded !== next.toolsExpanded) return false;
  if (prev.hideThinkingBlock !== next.hideThinkingBlock) return false;
  if (prev.hiddenThinkingLabel !== next.hiddenThinkingLabel) return false;
  if (prev.streaming !== next.streaming) return false;
  if (prev.viewportHeight !== next.viewportHeight) return false;
  if (prev.items.length !== next.items.length) return false;
  for (let i = 0; i < prev.items.length; i++) {
    const a = prev.items[i];
    const b = next.items[i];
    if (a.id !== b.id) return false;
    if (a.kind !== b.kind) return false;
    if (a.text !== b.text) return false;
    if (a.thinking !== b.thinking) return false;
    if (a.stopReason !== b.stopReason) return false;
  }
  return true;
}

function renderRows(
  stableItems: TranscriptItem[],
  width: number,
  toolsExpanded: boolean,
  hideThinkingBlock: boolean,
  hiddenThinkingLabel: string,
  markdownTransformers: readonly MarkdownTransformer[],
): React.ReactNode {
  return (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1}>
      {stableItems.map((item, index) => (
        <SmoothTranscriptRow
          key={getItemKey(item, index)}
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
}

export const SmoothTranscript = React.memo(function SmoothTranscriptComponent({
  items,
  width = DEFAULT_TERMINAL_WIDTH,
  toolsExpanded = false,
  hideThinkingBlock = false,
  hiddenThinkingLabel = "Thinking...",
  markdownTransformers = [],
  streaming = false,
  onItemsChange,
  viewportHeight,
}: SmoothTranscriptProps) {
  const { stableItems } = useSmoothTranscript({
    items,
    width,
    streaming: isStreamingActive(streaming, items[items.length - 1]),
    onItemsChange,
  });

  const scrollView = useContext(ScrollViewContext);

  // Report tổng số dòng của toàn bộ stableItems (không chỉ slice hiển thị)
  // để ScrollView tính maxScrollTop + follow-end chính xác khi streaming.
  const totalLines = useMemo(
    () => stableItems.reduce((sum, item) => sum + itemLineCount(item, width), 0),
    [stableItems, width],
  );

  const visibleLines = viewportHeight ?? Math.max(1, totalLines);

  useEffect(() => {
    scrollView?.measureContent(totalLines);
    scrollView?.measureViewport(visibleLines);
  }, [scrollView, totalLines, visibleLines]);

  // Chỉ render cửa sổ nhìn thấy từ cuối lên (viewport dòng cuối).
  // Các dòng cũ bị đẩy ra khỏi box — terminal lo cuộn scrollback.
  const itemsToRender = viewportHeight
    ? sliceViewportEnd(stableItems, width, viewportHeight)
    : stableItems;

  return renderRows(
    itemsToRender,
    width,
    toolsExpanded,
    hideThinkingBlock,
    hiddenThinkingLabel,
    markdownTransformers,
  );
}, areEqual);

export default SmoothTranscript;
