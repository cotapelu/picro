// SmoothTranscript - wrapper transcript mượt mà khi streaming
// Nguyên tắc tham khảo pi-mono:
//   - Differential rendering: chỉ vẽ phần thay đổi, không vẽ toàn bộ
//   - Debounce render khi streaming (50ms)
//   - Component reuse (React.memo trên mỗi row)
//   - Ink render batch trong một frame (synchronized output equivalent)

import React, { useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { Box, Text } from "ink";
import { useSmoothTranscript } from "./useSmoothTranscript.js";
import { SmoothTranscriptRow } from "./SmoothTranscriptRow.js";
import { transcriptLineCount, type TranscriptItem } from "./Transcript.js";
import type { MarkdownTransformer } from "../../../modes/interactive/renderers/markdown-transform.js";
import { ScrollViewContext } from "./ScrollView.js";

interface SmoothTranscriptProps {
  /** Toàn bộ transcript items từ controller (full list). */
  items: TranscriptItem[];
  width?: number;
  toolsExpanded?: boolean;
  hideThinkingBlock?: boolean;
  hiddenThinkingLabel?: string;
  markdownTransformers?: readonly MarkdownTransformer[];
  totalLines?: number;
  viewportHeight?: number;
  /** Bật streaming mode (debounce ngắn hơn). */
  streaming?: boolean;
  /** Callback khi flush items mới. */
  onItemsChange?: (items: TranscriptItem[]) => void;
}

/**
 * Transcript mượt mà:
 * - Dùng useSmoothTranscript để debounce khi streaming
 * - Mỗi item render qua SmoothTranscriptRow (React.memo)
 * - Chỉ re-render row khi nội dung item đó thực sự thay đổi
 * - Khi không streaming: render ngay (IDLE_DEBOUNCE_MS = 0)
 */
export const SmoothTranscript = React.memo(function SmoothTranscriptComponent({
  items,
  width = 80,
  toolsExpanded = false,
  hideThinkingBlock = false,
  hiddenThinkingLabel = "Thinking...",
  markdownTransformers = [],
  totalLines: totalLinesProp,
  viewportHeight: viewportHeightProp,
  streaming = false,
  onItemsChange,
}: SmoothTranscriptProps) {
  const scrollView = useContext(ScrollViewContext);
  const isFirstRenderRef = useRef(true);

  // Phát hiện streaming: assistant message chưa có stopReason
  const lastItem = items[items.length - 1];
  const isCurrentlyStreaming =
    streaming || (lastItem?.kind === "assistant" && lastItem.stopReason === undefined && lastItem.text !== undefined);

  const { stableItems, flush, forceRender } = useSmoothTranscript({
    items,
    width,
    streaming: isCurrentlyStreaming,
    onItemsChange: (merged) => {
      onItemsChange?.(merged);
    },
  });

  // Lần đầu render: flush ngay để hiển thị items ban đầu (không debounce)
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      flush();
    }
  }, [flush]);

  // Report total lines & viewport to ScrollView
  const totalLines = useMemo(() => {
    return totalLinesProp ?? transcriptLineCount(stableItems, width);
  }, [totalLinesProp, stableItems, width]);

  const visibleLines = useMemo(() => {
    return viewportHeightProp ?? Math.max(1, totalLines);
  }, [viewportHeightProp, totalLines]);

  useEffect(() => {
    scrollView?.measureContent(totalLines);
    scrollView?.measureViewport(visibleLines);
  }, [scrollView, totalLines, visibleLines]);

  // Tạo stable key cho mỗi item (dùng id nếu có, fallback index)
  const getItemKey = useCallback((item: TranscriptItem, index: number): string => {
    return item.id ?? `row-${index}`;
  }, []);

  return (
    <Box flexDirection="column">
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
}, (prev, next) => {
  // Chỉ re-render SmoothTranscript khi props thực sự thay đổi
  if (prev.width !== next.width) return false;
  if (prev.toolsExpanded !== next.toolsExpanded) return false;
  if (prev.hideThinkingBlock !== next.hideThinkingBlock) return false;
  if (prev.hiddenThinkingLabel !== next.hiddenThinkingLabel) return false;
  if (prev.streaming !== next.streaming) return false;
  // So sánh items ngắn gọn (id + nội dung chính)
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
});

export default SmoothTranscript;
