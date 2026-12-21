// HelpBody - nội dung trợ giúp của cửa sổ phụ /help
// Bắt chước nguyên tắc pi-mono BUILTIN_SLASH_COMMANDS + keybinding hints:
//   - Liệt kê lệnh slash kèm mô tả một dòng
//   - Gợi ý phím tắt cấp app (interrupt/clear/model/thinking...)
//   - Esc đóng overlay (trước đây ghi chú "Esc để đóng" nhưng KHÔNG có handler
//     nào — overlay help không bao giờ đóng được bằng bàn phím).
// Port sang Ink TSX, khong copy code truc iep.

import React from "react";
import { Box, Text, useInput } from "ink";
import { fg } from "../theme/index.js";
import { HELP_COMMANDS, HELP_KEYS } from "../../../ui-shared/help/help-content.js";

const DEFAULT_HELP_WIDTH = 80;
const COMMAND_PAD_END = 24;

export const HelpBody: React.FC<{ width?: number; onClose?: () => void }> = ({ width: _width = DEFAULT_HELP_WIDTH, onClose }) => {
  // Esc đóng (dòng gợi ý cuối màn hình hứa đúng việc này).
  useInput((_input, key) => {
    if (key.escape) onClose?.();
  });
  return (
    <Box flexDirection="column">
      <Text bold>{fg("accent", "Trợ giúp")}</Text>
      <Text> </Text>
      {HELP_COMMANDS.map((entry) => (
        <Text key={entry.command}>
          {fg("dim", entry.command.padEnd(COMMAND_PAD_END, " "))}
          {fg("muted", entry.description)}
        </Text>
      ))}
      <Text> </Text>
      <Text bold>{fg("accent", "Phím tắt")}</Text>
      {HELP_KEYS.map((entry) => (
        <Text key={entry.command}>
          {fg("dim", entry.command.padEnd(COMMAND_PAD_END, " "))}
          {fg("muted", entry.description)}
        </Text>
      ))}
      <Text> </Text>
      <Text>{fg("dim", "Esc để đóng")}</Text>
    </Box>
  );
};

export default HelpBody;
