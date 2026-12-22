// SmoothTranscriptRow - render một mục transcript với React.memo
// Nguyên tắc tham khảo pi-mono:
//   - Component được tái sử dụng khi item không thay đổi (markdownSlots)
//   - Chỉ render lại khi item thực sự thay đổi nội dung
//   - Không tạo component mới mỗi frame khi stream

import React, { memo, useMemo } from "react";
import { Box, Text } from "ink";
import { TranscriptRow } from "./Transcript.js";
import type { TranscriptItem } from "../../../modes/interactive/types.js";
import type { MarkdownTransformer } from "../../../modes/interactive/renderers/markdown-transform.js";

interface SmoothTranscriptRowProps {
  item: TranscriptItem;
  width: number;
  toolsExpanded?: boolean;
  hideThinkingBlock?: boolean;
  hiddenThinkingLabel?: string;
  markdownTransformers?: readonly MarkdownTransformer[];
}

/**
 * So sánh props trước khi re-render: nếu item nội dung không đổi → bỏ qua.
 * Đây là chỗ then chốt chống nháy khi streaming.
 */
function areEqual(prev: SmoothTranscriptRowProps, next: SmoothTranscriptRowProps): boolean {
  if (prev.width !== next.width) return false;
  if (prev.toolsExpanded !== next.toolsExpanded) return false;
  if (prev.hideThinkingBlock !== next.hideThinkingBlock) return false;
  if (prev.hiddenThinkingLabel !== next.hiddenThinkingLabel) return false;
  // So sánh nội dung item (không so sánh object tham chiếu)
  const a = prev.item;
  const b = next.item;
  if (a.kind !== b.kind) return false;
  if (a.text !== b.text) return false;
  if (a.thinking !== b.thinking) return false;
  if (a.summary !== b.summary) return false;
  if (a.label !== b.label) return false;
  if (a.stopReason !== b.stopReason) return false;
  if (a.errorMessage !== b.errorMessage) return false;
  if (a.toolName !== b.toolName) return false;
  if (a.command !== b.command) return false;
  if (a.output !== b.output) return false;
  if (a.running !== b.running) return false;
  if (a.exitCode !== b.exitCode) return false;
  if (a.cancelled !== b.cancelled) return false;
  if (a.toolPartial !== b.toolPartial) return false;
  if (a.toolExpanded !== b.toolExpanded) return false;
  if (a.excludeFromContext !== b.excludeFromContext) return false;
  return JSON.stringify(a.toolResult ?? null) === JSON.stringify(b.toolResult ?? null);
}

export const SmoothTranscriptRow = memo(function SmoothTranscriptRowComponent({
  item,
  width,
  toolsExpanded = false,
  hideThinkingBlock = false,
  hiddenThinkingLabel = "Thinking...",
  markdownTransformers = [],
}: SmoothTranscriptRowProps) {
  const key = useMemo(() => `${item.id ?? item.kind}-${item.text?.length ?? 0}-${item.thinking?.length ?? 0}`, [
    item.id,
    item.kind,
    item.text,
    item.thinking,
  ]);

  return (
    <TranscriptRow
      key={key}
      item={item}
      width={width}
      toolsExpanded={toolsExpanded}
      hideThinkingBlock={hideThinkingBlock}
      hiddenThinkingLabel={hiddenThinkingLabel}
      markdownTransformers={markdownTransformers}
    />
  );
}, areEqual);

export default SmoothTranscriptRow;
