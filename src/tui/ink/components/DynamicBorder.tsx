// DynamicBorder - đường kẻ ngang vừa chiều rộng khung nhìn
// Bắt chước nguyên tắc pi-mono components/dynamic-border.ts:
//   - Ký tự "─" lặp lại đúng bằng chiều rộng hiển thị
//   - Hàm màu nhận từ ngoài để tái sử dụng với nhiều ngữ cảnh
// Port sang Ink TSX, khong copy code truc iep.

import React from "react";
import { Text } from "ink";
import { theme } from "../theme/index.js";
import { DEFAULT_TERMINAL_WIDTH_80 } from "../../../ui-shared/constants.js";

export interface DynamicBorderProps {
  /** Hàm tô màu cho đường kẻ. */
  color?: (text: string) => string;
  /** Chiều rộng hiển thị (số ký tự). Nếu không truyền, dùng 80. */
  width?: number;
}

const defaultColor = theme['fgBorder'] as (text: string) => string;

export const DynamicBorder: React.FC<DynamicBorderProps> = ({ color = defaultColor, width = DEFAULT_TERMINAL_WIDTH_80 }) => {
  return <Text>{color("─".repeat(Math.max(1, width)))}</Text>;
};