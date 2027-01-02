// SmoothTranscriptRow - render một mục transcript với React.memo
// Nguyên tắc tham khảo pi-mono:
//   - Component được tái sử dụng khi item không thay đổi (markdownSlots)
//   - Chỉ render lại khi item thực sự thay đổi nội dung
//   - Không tạo component mới mỗi frame khi stream

import { memo, useMemo } from "react";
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
  const propFields: (keyof SmoothTranscriptRowProps)[] = [
    "width", "toolsExpanded", "hideThinkingBlock", "hiddenThinkingLabel",
  ];
  for (const field of propFields) {
    if (prev[field] !== next[field]) return false;
  }

  const a = prev.item;
  const b = next.item;
  const itemFields: (keyof TranscriptItem)[] = [
    "kind", "text", "thinking", "summary", "label", "stopReason",
    "errorMessage", "toolName", "command", "output", "running",
    "exitCode", "cancelled", "toolPartial", "toolExpanded", "excludeFromContext",
  ];
  for (const field of itemFields) {
    if (a[field] !== b[field]) return false;
  }
  // So sánh toolResult bằng từng trường thay vì JSON.stringify (tránh tốn kém
  // và sai do thứ tự key khác nhau).
  return areToolResultsEqual(a.toolResult ?? null, b.toolResult ?? null);
}

type ToolResultLike = NonNullable<TranscriptItem["toolResult"]>;

function areToolResultsEqual(trA: ToolResultLike | null, trB: ToolResultLike | null): boolean {
  if (trA === trB) return true;
  if (trA === null || trB === null) return false;
  const keysA = Object.keys(trA);
  const keysB = Object.keys(trB);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if ((trA as Record<string, unknown>)[k] !== (trB as Record<string, unknown>)[k]) return false;
  }
  return true;
}

const SmoothTranscriptRowComponent = ({
  item,
  width,
  toolsExpanded = false,
  hideThinkingBlock = false,
  hiddenThinkingLabel = "Thinking...",
  markdownTransformers = [],
}: SmoothTranscriptRowProps) => {
  const key = useMemo(() => `${item.id ?? item.kind}`, [item.id, item.kind]);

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
};

export const SmoothTranscriptRow = memo(SmoothTranscriptRowComponent, areEqual);

export default SmoothTranscriptRow;
