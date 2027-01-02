// SettingsSelector - bảng cài đặt
// Bắt chước nguyên tắc pi-mono components/settings-selector.ts:
//   - Nhãn canh lề trái, giá trị canh phải theo chiều rộng nhãn dài nhất
//   - Mô tả hiện ở dòng dưới mục được chọn
//   - Enter/Space đổi giá trị hoặc mở submenu; Esc thoát
//   - ~40 cài đặt như pi-mono
// Port sang Ink TSX, khong copy code truc iep.

import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { fg } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import type { SettingRow } from "../../../modes/interactive/types.js";
import { DEFAULT_TERMINAL_WIDTH, SETTINGS_MAX_LABEL_WIDTH, SETTINGS_VALUE_MIN_WIDTH, SETTINGS_VISIBLE_COUNT, SETTINGS_VALUE_PADDING } from "../../../ui-shared/constants.js";

export type { SettingRow };

export interface SettingsSelectorProps {
  settings: SettingRow[];
  onChange: (id: string, value: string) => void;
  onCancel: () => void;
  width?: number;
}

const MAX_VISIBLE = SETTINGS_VISIBLE_COUNT;

interface KeyInput {
  upArrow?: boolean;
  downArrow?: boolean;
  return?: boolean;
  escape?: boolean;
}

interface SettingRowItemProps {
  row: SettingRow;
  index: number;
  selected: number;
  maxLabelWidth: number;
  width: number;
}

const SettingRowItem: React.FC<SettingRowItemProps> = ({
  row,
  index,
  selected,
  maxLabelWidth,
  width,
}) => {
  const isSelected = index === selected;
  const cursor = isSelected ? fg("accent", "› ") : "  ";
  const label = row.label.padEnd(maxLabelWidth, " ");
  const valueWidth = Math.max(SETTINGS_VALUE_MIN_WIDTH, width - maxLabelWidth - SETTINGS_VALUE_PADDING);
  const value = row.value.slice(0, valueWidth);
  return (
    <Text key={row.id}>
      {isSelected
        ? fg("accent", `${cursor}${label}  ${value}`)
        : `${cursor}${fg("text", label)}  ${fg("muted", value)}`}
    </Text>
  );
};

const Indicator: React.FC<{
  show: boolean;
  selected: number;
  total: number;
}> = ({ show, selected, total }) =>
  show ? <Text>{fg("dim", `  (${selected + 1}/${total})`)}</Text> : null;

const Description: React.FC<{ description: string | undefined }> = ({ description }) =>
  description !== undefined && description !== "" ? (
    <>
      <Text> </Text>
      <Text>{fg("muted", `  ${description}`)}</Text>
    </>
  ) : null;

const Footer: React.FC = () => (
  <>
    <Text> </Text>
    <Text>{fg("dim", "  Enter/Space để đổi · Esc để đóng")}</Text>
    <DynamicBorder />
  </>
);

const calculateVisibleRange = (selected: number, total: number, maxVisible: number) => {
  const start = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), total - maxVisible));
  return { start, end: Math.min(start + maxVisible, total) };
};

const cycleValue = (row: SettingRow, onChange: (id: string, value: string) => void) => {
  if (row.values !== undefined && row.values !== null && row.values.length > 0) {
    const idx = row.values.indexOf(row.value);
    const next = row.values[(idx + 1) % row.values.length];
    if (next !== undefined) onChange(row.id, next);
  }
};

const handleKeyPress = (
  input: string,
  key: KeyInput,
  selected: number,
  settings: SettingRow[],
  onChange: (id: string, value: string) => void,
  onCancel: () => void,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
) => {
  if (key.upArrow === true) {
    setSelected((i) => (i === 0 ? settings.length - 1 : i - 1));
    return;
  }
  if (key.downArrow === true) {
    setSelected((i) => (i === settings.length - 1 ? 0 : i + 1));
    return;
  }
  if (key.return === true || input === " ") {
    const row = settings[selected];
    if (row === undefined || row === null) return;
    cycleValue(row, onChange);
    return;
  }
  if (key.escape === true) {
    onCancel();
    return;
  }
};

export const SettingsSelector: React.FC<SettingsSelectorProps> = ({
  settings,
  onChange,
  onCancel,
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const [selected, setSelected] = useState(0);
  const maxLabelWidth = useMemo(
    () => Math.min(SETTINGS_MAX_LABEL_WIDTH, Math.max(...settings.map((s) => s.label.length), 1)),
    [settings],
  );

  useInput((input, key) => {
    handleKeyPress(input, key, selected, settings, onChange, onCancel, setSelected);
  });

  const { start, end } = calculateVisibleRange(selected, settings.length, MAX_VISIBLE);
  const visible = settings.slice(start, end);
  const selectedRow = settings[selected];
  const showIndicator = start > 0 || end < settings.length;

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{fg("accent", "Cài đặt")}</Text>
      <Text> </Text>
      {visible.map((row, offset) => (
        <SettingRowItem
          key={row.id}
          row={row}
          index={start + offset}
          selected={selected}
          maxLabelWidth={maxLabelWidth}
          width={width}
        />
      ))}
      <Indicator show={showIndicator} selected={selected} total={settings.length} />
      <Description description={selectedRow?.description} />
      <Footer />
    </Box>
  );
};

export default SettingsSelector;