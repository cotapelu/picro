// HelpBody - nội dung trợ giúp của cửa sổ phụ /help
// Bắt chước nguyên tắc pi-mono BUILTIN_SLASH_COMMANDS + keybinding hints:
//   - Liệt kê lệnh slash kèm mô tả một dòng
//   - Gợi ý phím tắt cấp app (interrupt/clear/model/thinking...)
//   - Không tự nhận phím: App quyết định component nào nhận useInput
// Port sang Ink TSX, khong copy code truc iep.

import React from "react";
import { Box, Text } from "ink";
import { fg } from "../theme/index.js";
import { HELP_COMMANDS, HELP_KEYS } from "../../../ui-shared/help/help-content.js";

export const HelpBody: React.FC<{ width?: number }> = ({ width = 80 }) => {
  void width;
  return (
    <Box flexDirection="column">
      <Text bold>{fg("accent", "Trợ giúp")}</Text>
      <Text> </Text>
      {HELP_COMMANDS.map((entry) => (
        <Text key={entry.command}>
          {fg("dim", entry.command.padEnd(24, " "))}
          {fg("muted", entry.description)}
        </Text>
      ))}
      <Text> </Text>
      <Text bold>{fg("accent", "Phím tắt")}</Text>
      {HELP_KEYS.map((entry) => (
        <Text key={entry.command}>
          {fg("dim", entry.command.padEnd(24, " "))}
          {fg("muted", entry.description)}
        </Text>
      ))}
      <Text> </Text>
      <Text>{fg("dim", "Esc để đóng")}</Text>
    </Box>
  );
};

export default HelpBody;
