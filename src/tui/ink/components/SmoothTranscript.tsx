// SmoothTranscript - wrapper transcript mượt mà khi streaming
// Nguyên tắc tham khảo pi-mono:
//   - Differential rendering: chỉ vẽ phần thay đổi, không vẽ toàn bộ
//   - Debounce render khi streaming (50ms)
//   - Component reuse (React.memo trên mỗi row)
//   - Ink render batch trong một frame (synchronized output equivalent)

import React, { useContext, useEffect, useMemo, useRef } from "react";
import { Box } from "ink";
import { useSmoothTranscript } from "./useSmoothTranscript.js";
import { SmoothTranscriptRow } from "./SmoothTranscriptRow.js";
import { transcriptLineCount, type TranscriptItem } from "./Transcript.js";
import type { MarkdownTransformer } from "../../../modes/interactive/renderers/markdown-transform.js";
import { ScrollViewContext } from "./ScrollView.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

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
}

function flushOnFirstRender(isFirstRenderRef: React.MutableRefObject<boolean>, flush: () => void): void {
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      flush();
    }
  }, [flush]);
}

function measureScrollView(
  scrollView: React.ContextType<typeof ScrollViewContext> | undefined,
  totalLines: number,
  visibleLines: number,
): void {
  useEffect(() => {
    scrollView?.measureContent(totalLines);
    scrollView?.measureViewport(visibleLines);
  }, [scrollView, totalLines, visibleLines]);
}

function createSmoothTranscript(
  items: TranscriptItem[],
  width: number,
  streaming: boolean,
  onItemsChange: ((merged: TranscriptItem[]) => void) | undefined,
): { stableItems: TranscriptItem[]; flush: () => void; forceRender: () => void } {
  const isCurrentlyStreaming = isStreamingActive(streaming, items[items.length - 1]);
  return useSmoothTranscript({
    items,
    width,
    streaming: isCurrentlyStreaming,
    onItemsChange: (merged) => {
      onItemsChange?.(merged);
    },
  });
}

export const SmoothTranscript = React.memo(function SmoothTranscriptComponent({
  items,
  width = DEFAULT_TERMINAL_WIDTH,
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

  const { stableItems, flush, forceRender: _forceRender } = createSmoothTranscript(
    items,
    width,
    streaming,
    onItemsChange,
  );

  flushOnFirstRender(isFirstRenderRef, flush);

  // Report total lines & viewport to ScrollView
  const totalLines = useMemo(() => {
    return totalLinesProp ?? transcriptLineCount(stableItems, width);
  }, [totalLinesProp, stableItems, width]);

  const visibleLines = useMemo(() => {
    return viewportHeightProp ?? Math.max(1, totalLines);
  }, [viewportHeightProp, totalLines]);

  measureScrollView(scrollView, totalLines, visibleLines);

  // Tạo stable key cho mỗi item (dùng id nếu có, fallback index)

  return renderRows(
    stableItems,
    width,
    toolsExpanded,
    hideThinkingBlock,
    hiddenThinkingLabel,
    markdownTransformers,
  );
}, areEqual);

export default SmoothTranscript;
