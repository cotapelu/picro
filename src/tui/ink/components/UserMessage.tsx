// UserMessage - render tin nhắn người dùng
// Bắt chước nguyên tắc pi-mono components/user-message.ts:
//   - Markdown với nền userMessageBg, chữ userMessageText
// Port sang Ink TSX, khon copy code truc iep.

import React, { useMemo } from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { MarkdownRenderer } from "./MarkdownRenderer.js";
import { createMarkdownTransform, type MarkdownTransformer } from "./markdown-transform.js";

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
  width = 80,
}) => {
  const t = getTheme();
  const transform = useMemo(
    () => createMarkdownTransform("user", () => false, markdownTransformers, messageId, timestamp),
    [markdownTransformers, messageId, timestamp],
  );
  // Nền áp cho từng dòng: MarkdownRenderer chỉ lo nội dung, ta tự tô nền.
  const pad = " ".repeat(outputPad);

  return (
    <Box flexDirection="column">
      {/* OSC133 markers không render thành Text để tránh tạo dòng trống */}
      <MarkdownRenderer
        content={text}
        width={Math.max(20, width - outputPad * 2)}
        transform={transform}
        paddingX={outputPad}
        color="userMessageText"
      />
    </Box>
  );
};
