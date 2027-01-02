// AssistantMessage - render tin nhắn trợ lý
// Bắt chước nguyên tắc pi-mono components/assistant-message.ts:
//   - Duyệt content theo thứ tự: text, thinking, toolCall
//   - Khối text: markdown không nền; khối thinking: mờ/nghiêng, bấp để ẩn/hiện
//   - Slot markdown tái sửng cho cùng loại nội dung nên stream không nháy
//   - Spacer chỉ xuất hiện ngay trước khối hiển thị tiếp theo
//   - stopReason: length -> thông báo cắt; aborted/error -> dòng lỗi
// KHÔNG render OSC133 zones / spacer <Text> </Text>: mỗi dòng vô hình chiếm
// 1 dòng thực, làm lệch phép đo dòng của transcriptLineCount → frame cao hơn
// terminal → Ink bị terminal scroll, fragment cũ kẹt trên màn hình.
// Xem test transcript-measure.test.tsx (drift phải bằng 0).
// Port sang Ink TSX, không copy code trực tiếp.

import React, { useMemo } from "react";
import { Box, Text } from "ink";
import { theme, fg } from "../theme/index.js";
import { MarkdownRenderer } from "./MarkdownRenderer.js";
import { createMarkdownTransform, type MarkdownTransformer } from "../../../modes/interactive/renderers/markdown-transform.js";
import { ASSISTANT_MESSAGE_DEFAULT_WIDTH, ASSISTANT_MESSAGE_MIN_CONTENT_WIDTH } from "../../../ui-shared/constants.js";

export interface AssistantContent {
  type: string;
  text?: string;
  thinking?: string;
}

export interface AssistantMessageInput {
  content: AssistantContent[];
  stopReason?: string;
  errorMessage?: string;
}

export interface AssistantMessageProps {
  message?: AssistantMessageInput;
  /** Ẩn toàn bộ khối thinking. */
  hideThinkingBlock?: boolean;
  /** Nhãn thay thế khi thinking bị ẩn. */
  hiddenThinkingLabel?: string;
  /** Đệm ngang cho nội dung markdown. */
  outputPad?: number;
  markdownTransformers?: readonly MarkdownTransformer[];
  isStreaming?: boolean;
  messageId?: string;
  timestamp?: string;
  width?: number;
}

interface TextBlockProps {
  text: string;
  width: number;
  transform: ReturnType<typeof createMarkdownTransform>;
  outputPad: number;
  index: number;
}

function TextBlock({ text, width, transform, outputPad, index }: TextBlockProps) {
  return (
    <MarkdownRenderer
      key={`text-${index}`}
      content={text}
      width={Math.max(ASSISTANT_MESSAGE_MIN_CONTENT_WIDTH, width - outputPad * 2)}
      transform={transform}
      paddingX={outputPad}
    />
  );
}

interface ThinkingBlockProps {
  thinking: string;
  width: number;
  transform: ReturnType<typeof createMarkdownTransform>;
  outputPad: number;
  index: number;
}

function ThinkingBlock({ thinking, width, transform, outputPad, index }: ThinkingBlockProps) {
  return (
    <MarkdownRenderer
      key={`th-${index}`}
      content={thinking}
      width={Math.max(ASSISTANT_MESSAGE_MIN_CONTENT_WIDTH, width - outputPad * 2)}
      transform={transform}
      paddingX={outputPad}
      italic
      color="thinkingText"
    />
  );
}

interface HiddenThinkingProps {
  hiddenThinkingLabel: string;
}

function HiddenThinking({ hiddenThinkingLabel }: HiddenThinkingProps) {
  return <Text>{theme.italic(fg("thinkingText", hiddenThinkingLabel))}</Text>;
}

function extractThinkingParts(content: AssistantContent[], startIndex: number): { parts: string[]; nextIndex: number } {
  const thinkingParts: string[] = [];
  let i = startIndex;
  for (; i < content.length; i++) {
    const item = content[i];
    if (item === undefined || item.type !== "thinking") break;
    const thinking = item.thinking?.trim();
    if (thinking) thinkingParts.push(thinking);
  }
  return { parts: thinkingParts, nextIndex: i - 1 };
}

function renderStopNote(message: AssistantMessageInput, hasToolCalls: boolean): React.ReactNode | null {
  if (message.stopReason === "length") {
    return <Text key="len">{fg("error", "Phản hồi bị cắt trước khi hoàn thành.")}</Text>;
  }
  if (hasToolCalls) return null;
  if (message.stopReason === "aborted") {
    const msg =
      message.errorMessage && message.errorMessage !== "Request was aborted"
        ? message.errorMessage
        : "Thao tác đã bị hủy";
    return <Text key="abort">{fg("error", msg)}</Text>;
  }
  if (message.stopReason === "error") {
    return <Text key="err">{fg("error", `Lỗi: ${message.errorMessage || "Không rõ"}`)}</Text>;
  }
  return null;
}

function buildContentBlocks(
  message: AssistantMessageInput,
  width: number,
  transform: ReturnType<typeof createMarkdownTransform>,
  outputPad: number,
  hideThinkingBlock: boolean,
  hiddenThinkingLabel: string,
): React.ReactNode[] {
  const blocks: React.ReactNode[] = [];

  for (let i = 0; i < message.content.length; i++) {
    const content = message.content[i];
    if (content === undefined) continue;
    if (content.type === "text" && content.text?.trim()) {
      const text = content.text.trim();
      blocks.push(<TextBlock key={`text-${i}`} text={text} width={width} transform={transform} outputPad={outputPad} index={i} />);
      continue;
    }
    if (content.type === "thinking") {
      const { parts: thinkingParts, nextIndex } = extractThinkingParts(message.content, i);
      i = nextIndex;
      if (thinkingParts.length === 0) continue;
      // Khối thinking bị ẩn với nhãn rỗng thì không render gì, kể cả khoảng cách.
      if (hideThinkingBlock && !hiddenThinkingLabel.trim()) continue;

      const thinking = thinkingParts.join("\n\n");
      blocks.push(
        hideThinkingBlock ? (
          <HiddenThinking key={`th-${i}`} hiddenThinkingLabel={hiddenThinkingLabel} />
        ) : (
          <ThinkingBlock key={`th-${i}`} thinking={thinking} width={width} transform={transform} outputPad={outputPad} index={i} />
        ),
      );
    }
  }

  return blocks;
}

export const AssistantMessage: React.FC<AssistantMessageProps> = ({
  message,
  hideThinkingBlock = false,
  hiddenThinkingLabel = "Thinking...",
  outputPad = 1,
  markdownTransformers = [],
  isStreaming = false,
  messageId,
  timestamp,
  width = ASSISTANT_MESSAGE_DEFAULT_WIDTH,
}) => {
  const transform = useMemo(
    () =>
      createMarkdownTransform("assistant", () => isStreaming, markdownTransformers, messageId, timestamp),
    [isStreaming, markdownTransformers, messageId, timestamp],
  );

  if (!message) return null;

  const hasToolCalls = message.content.some((c) => c.type === "toolCall");
  const blocks = buildContentBlocks(message, width, transform, outputPad, hideThinkingBlock, hiddenThinkingLabel);
  const stop = renderStopNote(message, hasToolCalls);

  return (
    <Box flexDirection="column">
      {blocks}
      {stop}
    </Box>
  );
};

export default AssistantMessage;