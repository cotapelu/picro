// ThinkingSelector - chọn cấp độ suy nghĩ
// Bắt chước nguyên tắc pi-mono components/thinking-selector.ts:
//   - Danh sách cấp độ kèm mô tả, đánh dấu cấp hiện tại bằng "✓"
//   - Ô tìm kiếm lọc mờ
//   - Enter chọn; phím riêng đặt làm mặc định; Esc hủy
// Port sang Ink TSX, khong copy code truc iep.

import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { SelectList } from "./SelectList.js";
import { TextInput } from "./TextInput.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

const LEVEL_DESCRIPTIONS: Record<string, string> = {
  off: "Không suy luận",
  minimal: "Suy luận rất ngắn (~1k token)",
  low: "Suy luận nhẹ (~2k token)",
  medium: "Suy luận vừa (~8k token)",
  high: "Suy luận sâu (~16k token)",
  xhigh: "Suy luận rất sâu (~32k token)",
  max: "Suy luận tối đa",
};

interface ItemWithMeta {
  value: string;
  label: string;
  description: string;
}

export interface ThinkingSelectorProps {
  currentLevel: string;
  availableLevels: string[];
  onSelect: (level: string) => void;
  onCancel: () => void;
  onSelectAsDefault?: (level: string) => void;
  defaultLevel?: string;
  width?: number;
}

const buildItems = (
  availableLevels: string[],
  currentLevel: string,
  defaultLevel: string | undefined,
): ItemWithMeta[] =>
  availableLevels.map((level) => ({
    value: level,
    label: `${level === currentLevel ? "✓ " : "  "}${level}`,
    description:
      level === defaultLevel ? `${LEVEL_DESCRIPTIONS[level] ?? ""} · mặc định` : (LEVEL_DESCRIPTIONS[level] ?? ""),
  }));

const filterItems = (items: ItemWithMeta[], query: string): ItemWithMeta[] =>
  query.trim() ? fuzzyFilter(items, query, (item) => `${item.value} ${item.description ?? ""}`) : items;

const handleDefaultSelect = (
  key: { ctrl?: boolean },
  data: string,
  filtered: ItemWithMeta[],
  currentLevel: string,
  onSelectAsDefault: ((level: string) => void) | undefined,
) => {
  if (key.ctrl === true && data === "s" && onSelectAsDefault) {
    const selected = filtered.find((item) => item.value === currentLevel) ?? filtered[0];
    if (selected !== undefined && selected !== null) onSelectAsDefault(selected.value);
    return true;
  }
  return false;
};

const handleCancel = (key: { escape?: boolean }, onCancel: () => void) => {
  if (key.escape === true) {
    onCancel();
    return true;
  }
  return false;
};

const handleSelect = (key: { return?: boolean }, filtered: ItemWithMeta[], onSelect: (level: string) => void) => {
  if (key.return === true) {
    const selected = filtered[0];
    if (selected !== undefined && selected !== null) onSelect(selected.value);
    return true;
  }
  return false;
};

const Footer: React.FC<{
  theme: ReturnType<typeof getTheme>;
  onSelectAsDefault?: (level: string) => void;
}> = ({ theme, onSelectAsDefault }) => (
  <>
    <Text> </Text>
    <Text>
      {theme.fg("dim", "  Enter để chọn")}
      {onSelectAsDefault ? theme.fg("dim", " · Ctrl+S đặt mặc định") : ""}
      {theme.fg("dim", " · Esc để hủy")}
    </Text>
    <DynamicBorder />
  </>
);

export const ThinkingSelector: React.FC<ThinkingSelectorProps> = ({
  currentLevel,
  availableLevels,
  onSelect,
  onCancel,
  onSelectAsDefault,
  defaultLevel,
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const t = getTheme();
  const [query, setQuery] = useState("");

  const allItems = useMemo(
    () => buildItems(availableLevels, currentLevel, defaultLevel),
    [availableLevels, currentLevel, defaultLevel],
  );

  const filtered = useMemo(
    () => filterItems(allItems, query),
    [allItems, query],
  );

  useInput((data, key) => {
    if (handleDefaultSelect(key, data, filtered, currentLevel, onSelectAsDefault)) return;
    if (handleCancel(key, onCancel)) return;
    handleSelect(key, filtered, onSelect);
  });

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{t.fg("accent", "Cấp độ suy nghĩ")}</Text>
      <Text> </Text>
      <TextInput value={query} placeholder="Tìm cấp độ…" onChange={setQuery} />
      <Text> </Text>
      <SelectList
        items={filtered}
        initialValue={currentLevel}
        onSelect={(item) => onSelect(item.value)}
        onCancel={onCancel}
        width={width}
      />
      <Footer theme={t} onSelectAsDefault={onSelectAsDefault} />
    </Box>
  );
};