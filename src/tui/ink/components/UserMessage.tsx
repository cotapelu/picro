// UserMessage - render tin nhắn người dùng
// Bắt chước nguyên tắc pi-mono components/user-message.tsx:
//   - Markdown với nền userMessageBg, chữ userMessageText
// KHÔNG render OSC133 markers thành <Text>: mỗi marker chiếm 1 dòng trống
// (terminal không hiển thị escape nhưng Ink vị tính là 1 dòng) → làm lệch
// phép đo dòng của transcriptLineCount → frame cao hơn terminal → Ink bị
// terminal scroll, fragment cũ kẹt trên màn hình. Xem test
// transcript-measure.test.tsx (drift phải bằng 0).
// Port sang Ink TSX, không copy code trực tiếp.

import React, { useMemo } from "react";
import { Box } from "ink";
import { MarkdownRenderer } from "./MarkdownRenderer.js";
import { createMarkdownTransform, type MarkdownTransformer } from "../../../modes/interactive/renderers/markdown-transform.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

const DEFAULT_CONTENT_MIN_WIDTH = 20;

export interface UserMessageProps {
  text: string;
  outputPad?: number;
  markdownTransformers?: readonly MarkdownTransformer[];
  messageId?: string;
  timestamp?: string;
  width?: number;
}

export const UserMessage: React.FC<UserMessageProps> = ({
  text,
  outputPad = 1,
  markdownTransformers = [],
  messageId,
  timestamp,
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const transform = useMemo(
    () => createMarkdownTransform("user", () => false, markdownTransformers, messageId, timestamp),
    [markdownTransformers, messageId, timestamp],
  );
  return (
    <Box flexDirection="column">
      <MarkdownRenderer
        content={text}
        width={Math.max(DEFAULT_CONTENT_MIN_WIDTH, width - outputPad * 2)}
        transform={transform}
        paddingX={outputPad}
        color="userMessageText"
        bgColor="userMessageBg"
      />
    </Box>
  );
};
