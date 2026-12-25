// MessageList - hiển thị danh sách tin nhắn hội thoại
// Bắt chước nguyên tắc pi-mono user-message.ts / assistant-message.ts:
//   - Tin nhắn người dùng: khối riêng, đệm hai bên, nền nhạt
//   - Tin nhắn trợ lý: render markdown, không nền
//   - Khoảng cách giữa các tin nhắn (Spacer) để đọc rõ
// Viet lai bang Ink TSX, khong copy code truc tiep.

import React from "react";
import { Box, Text } from "ink";
import { MarkdownRenderer } from "./MarkdownRenderer.js";
import { theme, fg } from "../theme/index.js";
import { visibleWidth } from "../../../ui-shared/text/TerminalText.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";
import type { ChatMessageLike } from "../../../modes/interactive/types.js";

export type { ChatMessageLike };

/** Chiều rộng tối thiểu cho khối tin nhắn người dùng khi không biết width. */
const MIN_USER_MESSAGE_WIDTH = 20;

interface MessageListProps {
  messages: ChatMessageLike[];
  viewportHeight?: number;
  viewportWidth?: number;
}

/** Tin nhắn người dùng: khối có nền nhạt, đệm ngang. */
const UserMessageBlock: React.FC<{ text: string; width?: number }> = ({
  text,
  width,
}) => {
  const contentWidth = Math.max(MIN_USER_MESSAGE_WIDTH, (width ?? DEFAULT_TERMINAL_WIDTH) - 2);
  const pad = " ".repeat(Math.max(0, contentWidth - visibleWidth(text)));
  return (
    <Box borderStyle="round" borderColor="gray" paddingX={1}>
      <Text>{theme.bg("userMessageBg", fg("userMessageText", text + pad))}</Text>
    </Box>
  );
};

/** Tin nhắn trợ lý: markdown không nền. */
const AssistantMessageBlock: React.FC<{ text: string; width?: number }> = ({ text, width }) => (
  <Box paddingLeft={2}>
    <MarkdownRenderer content={text} width={width} />
  </Box>
);

/** Tin nhắn hệ thống/công cụ: dòng mờ. */
const SystemMessageBlock: React.FC<{ text: string }> = ({ text }) => (
  <Text>{fg("dim", text)}</Text>
);

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  viewportWidth,
}) => {
  if (messages.length === 0) {
    return (
      <Box paddingX={1}>
        <Text>{fg("dim", "Chưa có tin nhắn. Gõ gì đó rồi nhấn Enter.")}</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      {messages.map((msg) => (
        <Box key={msg.id} flexDirection="column">
          {msg.role === "user" ? (
            <UserMessageBlock text={msg.content} width={viewportWidth} />
          ) : msg.role === "assistant" ? (
            <AssistantMessageBlock text={msg.content} width={viewportWidth} />
          ) : (
            <SystemMessageBlock text={msg.content} />
          )}
        </Box>
      ))}
    </Box>
  );
};
