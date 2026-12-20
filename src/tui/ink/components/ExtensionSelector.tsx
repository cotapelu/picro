// ExtensionSelector - hộp thoại chọn một phương án cho extension
// Bắt chước nguyên tắc pi-mono components/extension-selector.ts:
//   - Viền động hai đầu, tiêu đề, mô tả, danh sách phương án
//   - Mục được chọn có "→ ", cuộn theo cửa sổ maxVisible
//   - Hỗ trợ j/k, Enter chọn, Esc hủy, đếm ngược tự hủy
// Port sang Ink TSX, khong copy code truc iep.

import React, { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import { fg } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { CountdownTimer } from "./CountdownTimer.js";
import { KeyHintText } from "./KeyHintText.jsx";
import { DEFAULT_TERMINAL_WIDTH, SELECTOR_VISIBLE_COUNT } from "../../../ui-shared/constants.js";

export interface ExtensionSelectorProps {
  title: string;
  options: string[];
  description?: string;
  timeout?: number;
  initialIndex?: number;
  onSelect: (option: string) => void;
  onCancel: () => void;
  width?: number;
}

const MAX_VISIBLE = SELECTOR_VISIBLE_COUNT;

const calculateVisibleRange = (selected: number, total: number, maxVisible: number) => {
  const start = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), total - maxVisible));
  return { start, end: Math.min(start + maxVisible, total) };
};

const buildOptionText = (option: string, isSelected: boolean): string =>
  isSelected ? `${fg("accent", "→ ")}${fg("accent", option)}` : `  ${fg("text", option)}`;

const isEscapeKey = (input: string, key: { ctrl?: boolean; meta?: boolean }): boolean =>
  input === "\u001b" && key.ctrl !== true && key.meta !== true;

interface InputKey {
  return?: boolean;
  upArrow?: boolean;
  downArrow?: boolean;
  ctrl?: boolean;
  meta?: boolean;
}

const handleInput = (
  input: string,
  key: InputKey,
  selected: number,
  options: string[],
  onSelect: (option: string) => void,
  onCancel: () => void,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
) => {
  if (key.return === true) {
    const option = options[selected];
    if (option !== undefined && option !== "") onSelect(option);
    return;
  }
  if (isEscapeKey(input, key)) {
    onCancel();
    return;
  }
  if (key.upArrow === true || input === "k") {
    setSelected((i) => Math.max(0, i - 1));
    return;
  }
  if (key.downArrow === true || input === "j") {
    setSelected((i) => Math.min(options.length - 1, i + 1));
    return;
  }
};

const OptionList: React.FC<{
  visible: string[];
  start: number;
  selected: number;
}> = ({ visible, start, selected }) =>
  visible.map((option, offset) => {
    const index = start + offset;
    return <Text key={`${index}-${option}`}>{buildOptionText(option, index === selected)}</Text>;
  });

const Indicator: React.FC<{
  show: boolean;
  selected: number;
  total: number;
}> = ({ show, selected, total }) =>
  show ? <Text>{fg("muted", `  (${selected + 1}/${total})`)}</Text> : null;

const Description: React.FC<{ description: string | undefined }> = ({ description }) =>
  description !== undefined && description !== "" ? (
    <>
      <Text> </Text>
      <Text>{fg("text", description)}</Text>
    </>
  ) : null;

const Footer: React.FC = () => (
  <>
    <Text> </Text>
    <Box flexDirection="row">
      <KeyHintText keys="↑↓" description="chọn" />
      <Text>  </Text>
      <KeyHintText keys="Enter" description="xác nhận" />
      <Text>  </Text>
      <KeyHintText keys="Esc" description="hủy" />
    </Box>
    <DynamicBorder />
  </>
);

export const ExtensionSelector: React.FC<ExtensionSelectorProps> = ({
  title,
  options,
  description,
  timeout,
  initialIndex = 0,
  onSelect,
  onCancel,
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const [selected, setSelected] = useState(initialIndex);

  useEffect(() => {
    if (selected >= options.length) setSelected(Math.max(0, options.length - 1));
  }, [selected, options.length]);

  useInput((input, key) => {
    handleInput(input, key, selected, options, onSelect, onCancel, setSelected);
  });

  const { start, end } = calculateVisibleRange(selected, options.length, MAX_VISIBLE);
  const visible = options.slice(start, end);
  const showIndicator = start > 0 || end < options.length;

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{fg("accent", title)}</Text>
      <Description description={description} />
      <Text> </Text>
      <OptionList visible={visible} start={start} selected={selected} />
      <Indicator show={showIndicator} selected={selected} total={options.length} />
      {timeout !== undefined && timeout !== null && timeout > 0 ? (
        <CountdownTimer durationMs={timeout} onTimeout={onCancel} label="tự đóng sau" />
      ) : null}
      <Footer />
    </Box>
  );
};