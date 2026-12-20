// UserMessageSelector - chọn tin nhắn người dùng để fork nhánh
// Bắt chước nguyên tắc pi-mono components/user-message-selector.ts:
//   - Mỗi tin nhắn: dòng nội dung + dòng "Message i/n"
//   - Mũi tên lên/xuống có wrap; tiền chọn theo id ban đầu
//   - Enter chọn để nhánh; Esc hủy
// Port sang Ink TSX, khon copy code truc iep.

import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { truncateToWidth } from "../core/index.js";
import { DEFAULT_TERMINAL_WIDTH, MIN_TRUNCATE_WIDTH, DEFAULT_PADDING_X, TRUNCATE_ELLIPSIS } from "../../../ui-shared/constants.js";

interface UserMessageItem {
  id: string;
  text: string;
}

const MAX_VISIBLE = 10;

const calculateVisibleRange = (selected: number, total: number, maxVisible: number) => {
  const start = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), total - maxVisible));
  return { start, end: Math.min(start + maxVisible, total) };
};

const getInitialIndex = (messages: UserMessageItem[], initialSelectedId?: string) => {
  if (initialSelectedId !== undefined && initialSelectedId !== "") {
    const found = messages.findIndex((m) => m.id === initialSelectedId);
    if (found >= 0) return found;
  }
  return Math.max(0, messages.length - 1);
};

const handleInput = (
  key: { escape?: boolean; return?: boolean; upArrow?: boolean; downArrow?: boolean },
  selected: number,
  messages: UserMessageItem[],
  onSelect: (entryId: string) => void,
  onCancel: () => void,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
) => {
  if (key.escape === true) {
    onCancel();
    return;
  }
  if (key.return === true) {
    const message = messages[selected];
    if (message !== undefined && message !== null) onSelect(message.id);
    return;
  }
  if (key.upArrow === true) setSelected((i) => (i === 0 ? messages.length - 1 : i - 1));
  if (key.downArrow === true) setSelected((i) => (i === messages.length - 1 ? 0 : i + 1));
};

interface MessageItemProps {
  message: UserMessageItem;
  index: number;
  total: number;
  isSelected: boolean;
  width: number;
  theme: ReturnType<typeof getTheme>;
}

const MessageItem: React.FC<MessageItemProps> = ({
  message,
  index,
  total,
  isSelected,
  width,
  theme,
}) => {
  const t = theme;
  const cursor = isSelected ? t.fg("accent", "› ") : "  ";
  const normalized = message.text.replace(/\n/g, " ").trim();
  const truncated = truncateToWidth(normalized, Math.max(MIN_TRUNCATE_WIDTH, width - DEFAULT_PADDING_X * 2), TRUNCATE_ELLIPSIS);
  return (
    <React.Fragment key={message.id}>
      <Text>{isSelected ? t.fg("accent", `${cursor}${truncated}`) : `${cursor}${truncated}`}</Text>
      <Text>{t.fg("muted", `  Tin nhắn ${index + 1}/${total}`)}</Text>
      <Text> </Text>
    </React.Fragment>
  );
};

;

const Header: React.FC<{ theme: ReturnType<typeof getTheme> }> = ({ theme }) => (
  <>
    <DynamicBorder />
    <Text bold>{theme.fg("accent", "Fork từ tin nhắn")}</Text>
    <Text>{theme.fg("muted", "Chọn tin nhắn người dùng để sao chép đường dẫn hoạt động tới đó sang phiên mới")}</Text>
    <Text> </Text>
  </>
);

const Footer: React.FC<{ theme: ReturnType<typeof getTheme>; selected: number; total: number; showIndicator: boolean }> = (
  { theme, selected, total, showIndicator },
) => (
  <>
    {showIndicator && <Text>{theme.fg("muted", `  (${selected + 1}/${total})`)}</Text>}
    <DynamicBorder />
  </>
);

const EmptyState: React.FC<{ theme: ReturnType<typeof getTheme> }> = ({ theme }) => (
  <Text>{theme.fg("muted", "  Không có tin nhắn người dùng")}</Text>
);

export const UserMessageSelector: React.FC<{
  messages: UserMessageItem[];
  onSelect: (entryId: string) => void;
  onCancel: () => void;
  initialSelectedId?: string;
  width?: number;
}> = ({ messages, onSelect, onCancel, initialSelectedId, width = DEFAULT_TERMINAL_WIDTH }) => {
  const t = getTheme();
  const initialIndex = useMemo(() => getInitialIndex(messages, initialSelectedId), [messages, initialSelectedId]);

  const [selected, setSelected] = useState(initialIndex);

  useInput((_data, key) => {
    handleInput(key, selected, messages, onSelect, onCancel, setSelected);
  });

  const { start, end } = calculateVisibleRange(selected, messages.length, MAX_VISIBLE);
  const visible = messages.slice(start, end);
  const showIndicator = start > 0 || end < messages.length;

  return (
    <Box flexDirection="column" width={width}>
      <Header theme={t} />
      {visible.length === 0 ? (
        <EmptyState theme={t} />
      ) : (
        visible.map((message, offset) => (
          <MessageItem
            key={message.id}
            message={message}
            index={start + offset}
            total={messages.length}
            isSelected={start + offset === selected}
            width={width}
            theme={t}
          />
        ))
      )}
      <Footer
        theme={t}
        selected={selected}
        total={messages.length}
        showIndicator={showIndicator}
      />
    </Box>
  );
};


