// SettingsList - bảng cài đặt kiểu pi-tui SettingsList
// Bắt chước nguyên tắc pi-tui components/settings-list.ts:
//   - Mỗi dòng: nhãn canh lề theo nhãn dài nhất, giá trị canh phải
//   - Enter/Space đổi giá trị xoay vòng hoặc mở submenu
//   - Mô tả mục được chọn hiện dưới danh sách
//   - Cửa sổ cuộn cân trên mục chọn, chỉ báo (i/n)
// Port sang Ink TSX, khong copy code truc iep.

const DEFAULT_SETTINGS_WIDTH = 80;
const MAX_LABEL_WIDTH = 36;
const VALUE_PADDING = 6;

import React, { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import { fg } from "../theme/index.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import { matchesKey } from "../core/Keys.js";
import { getKeybindings } from "../core/Keybindings.js";
import { SelectList, type SelectItem } from "./SelectList.js";
import { TextInput } from "./TextInput.js";
import { nextCycleValue } from "../../../ui-shared/settings/settings-cycle.js";
import { selectWindow } from "../../../ui-shared/window/select-window.js";
import { isPrintableText } from "../core/input-chunk.js";

export interface SettingItem {
  /** Định danh cài đặt. */
  id: string;
  /** Nhãn hiển thị bên trái. */
  label: string;
  /** Mô tả hiện khi mục được chọn. */
  description?: string;
  /** Giá trị hiện tại hiện bên phải. */
  currentValue: string;
  /** Nếu có, Enter xoay vòng qua các giá trị này. */
  values?: string[];
  /** Nếu có, Enter mở submenu; nhận giá trị hiện tại và callback hoàn tất. */
  submenu?: (
    currentValue: string,
    done: (selectedValue?: string, options?: { navigateTo?: string }) => void,
  ) => React.ReactNode;
}

export interface SettingsListTheme {
  label: (text: string, selected: boolean) => string;
  value: (text: string, selected: boolean) => string;
  description: (text: string) => string;
  cursor: string;
  hint: (text: string) => string;
}

export interface SettingsListProps {
  items: SettingItem[];
  theme?: SettingsListTheme;
  maxVisible?: number;
  onChange: (id: string, newValue: string) => void;
  onCancel: () => void;
  enableSearch?: boolean;
  width?: number;
}

const defaultTheme: SettingsListTheme = {
  label: (text, selected) => (selected ? fg("accent", text) : fg("text", text)),
  value: (text, selected) => (selected ? fg("accent", text) : fg("muted", text)),
  description: (text) => fg("muted", text),
  cursor: "› ",
  hint: (text) => fg("dim", text),
};

function renderListItem(
  item: SettingItem,
  index: number,
  start: number,
  clamped: number,
  maxLabelWidth: number,
  width: number,
  theme: typeof defaultTheme,
): React.ReactNode {
  void start;
  void width;
  const isSelected = index === clamped;
  const cursor = isSelected ? theme.cursor : "  ";
  const labelPadded = item.label.padEnd(maxLabelWidth, " ");
  const valueMax = Math.max(4, width - maxLabelWidth - VALUE_PADDING);
  const value = item.currentValue.slice(0, valueMax);
  return (
    <Text key={item.id}>
      {`${cursor}${theme.label(labelPadded, isSelected)}  ${theme.value(value, isSelected)}`}
    </Text>
  );
}

function renderPagination(
  start: number,
  end: number,
  clamped: number,
  displayLength: number,
  theme: typeof defaultTheme,
): React.ReactNode {
  return start > 0 || end < displayLength ? (
    <Text>{theme.hint(`  (${clamped + 1}/${displayLength})`)}</Text>
  ) : null;
}

function renderSelectedDescription(selected: SettingItem | undefined, theme: typeof defaultTheme): React.ReactNode {
  return selected?.description ? (
    <>
      <Text> </Text>
      <Text>{theme.description(`  ${selected.description}`)}</Text>
    </>
  ) : null;
}

function renderSettingsListBody(
  enableSearch: boolean,
  search: string,
  setSearch: React.Dispatch<React.SetStateAction<string>>,
  submenuValue: string | null,
  renderSubmenu: () => React.ReactNode,
  visible: SettingItem[],
  maxLabelWidth: number,
  width: number,
  theme: typeof defaultTheme,
  start: number,
  clamped: number,
  displayLength: number,
  end: number,
  selected: SettingItem | undefined,
): React.ReactNode {
  return (
    <Box flexDirection="column" width={width}>
      {enableSearch ? (
        <>
          <TextInput value={search} placeholder="Tìm cài đặt…" onChange={setSearch} />
          <Text> </Text>
        </>
      ) : null}
      {submenuValue !== null ? (
        renderSubmenu()
      ) : (
        <>
          {visible.map((item, offset) => renderListItem(item, start + offset, start, clamped, maxLabelWidth, width, theme))}
          {displayLength === 0 ? <Text>{theme.hint("  Không có cài đặt")}</Text> : null}
          {renderPagination(start, end, clamped, displayLength, theme)}
          {renderSelectedDescription(selected, theme)}
          <Text> </Text>
          <Text>{theme.hint("  Enter/Space để đổi · Esc để đóng")}</Text>
        </>
      )}
    </Box>
  );
}

function handleNavigationKeys(
  key: { upArrow?: boolean; downArrow?: boolean },
  data: string,
  kb: ReturnType<typeof getKeybindings>,
  displayLength: number,
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>,
): boolean {
  void key;
  if (kb.matches(data, "tui.select.up")) {
    setSelectedIndex((i) => (i <= 0 ? Math.max(0, displayLength - 1) : i - 1));
    return true;
  }
  if (kb.matches(data, "tui.select.down")) {
    setSelectedIndex((i) => (i >= displayLength - 1 ? 0 : i + 1));
    return true;
  }
  return false;
}

function handleEscapeKey(
  data: string,
  search: string,
  setSearch: React.Dispatch<React.SetStateAction<string>>,
  onCancel: () => void,
): boolean {
  if (matchesKey(data, "escape")) {
    if (search) {
      setSearch("");
      return true;
    }
    onCancel();
    return true;
  }
  return false;
}

function handleConfirmKey(
  item: SettingItem | undefined,
  onChange: (id: string, value: string) => void,
  setSubmenuValue: React.Dispatch<React.SetStateAction<string | null>>,
): boolean {
  if (!item) return false;
  if (item.values && item.values.length > 0) {
    onChange(item.id, nextCycleValue(item.values, item.currentValue));
    return true;
  }
  if (item.submenu) {
    setSubmenuValue(item.currentValue);
    return true;
  }
  return false;
}

function handleSearchInput(
  enableSearch: boolean,
  key: any,
  data: string,
  search: string,
  setSearch: React.Dispatch<React.SetStateAction<string>>,
): boolean {
  if (enableSearch && !key.ctrl && isPrintableText(data)) {
    setSearch(search + data);
    return true;
  }
  if (enableSearch && key.backspace) {
    setSearch(search.slice(0, -1));
    return true;
  }
  return false;
}

function handleSettingsListKeyInput(
  data: string,
  key: any,
  submenuValue: string | null,
  search: string,
  display: SettingItem[],
  clamped: number,
  items: SettingItem[],
  kb: ReturnType<typeof getKeybindings>,
  matchesKey: (data: string, key: any) => boolean,
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>,
  setSearch: React.Dispatch<React.SetStateAction<string>>,
  setSubmenuValue: React.Dispatch<React.SetStateAction<string | null>>,
  onChange: (id: string, value: string) => void,
  onCancel: () => void,
  enableSearch: boolean,
): void {
  void items;
  void matchesKey;
  if (submenuValue !== null) {
    return;
  }
  if (handleNavigationKeys(key, data, kb, display.length, setSelectedIndex)) return;
  if (handleEscapeKey(data, search, setSearch, onCancel)) return;
  if (handleConfirmKey(display[clamped], onChange, setSubmenuValue)) return;
  if (handleSearchInput(enableSearch, key, data, search, setSearch)) return;
}

function computeMaxLabelWidth(items: SettingItem[]): number {
  return Math.min(MAX_LABEL_WIDTH, Math.max(...items.map((i) => i.label.length), 1));
}

function computeFilteredDisplay(items: SettingItem[], search: string): SettingItem[] {
  const query = search.trim();
  if (!query) return items;
  return fuzzyFilter(items, query, (item) => `${item.label} ${item.description ?? ""}`);
}

function useSettingsListState(
  items: SettingItem[],
  _width: number,
  maxVisible: number,
  _onChange: (id: string, value: string) => void,
  _onCancel: () => void,
  _enableSearch: boolean,
): UseSettingsListState {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [search, setSearch] = useState("");
  const [submenuValue, setSubmenuValue] = useState<string | null>(null);

  const maxLabelWidth = computeMaxLabelWidth(items);
  const display = computeFilteredDisplay(items, search);

  const window = selectWindow(selectedIndex, display.length, maxVisible);
  const clamped = window.clamped;
  const selected = display[clamped];

  useEffect(() => {
    if (clamped >= 0 && clamped !== selectedIndex) setSelectedIndex(clamped);
  }, [clamped, selectedIndex]);

  return {
    selectedIndex,
    setSelectedIndex,
    search,
    setSearch,
    submenuValue,
    setSubmenuValue,
    maxLabelWidth,
    display,
    clamped,
    selected,
    start: window.start,
    end: window.end,
  };
}

interface UseSettingsListState {
  selectedIndex: number;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
  search: string;
  setSearch: React.Dispatch<React.SetStateAction<string>>;
  submenuValue: string | null;
  setSubmenuValue: React.Dispatch<React.SetStateAction<string | null>>;
  maxLabelWidth: number;
  display: SettingItem[];
  clamped: number;
  selected: SettingItem | undefined;
  start: number;
  end: number;
}

function handleSettingsListInput(
  data: string,
  key: any,
  submenuValue: string | null,
  search: string,
  display: SettingItem[],
  clamped: number,
  items: SettingItem[],
  kb: ReturnType<typeof getKeybindings>,
  matchesKey: (data: string, key: any) => boolean,
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>,
  setSearch: React.Dispatch<React.SetStateAction<string>>,
  setSubmenuValue: React.Dispatch<React.SetStateAction<string | null>>,
  onChange: (id: string, value: string) => void,
  onCancel: () => void,
  enableSearch: boolean,
): void {
  handleSettingsListKeyInput(
    data, key, submenuValue, search, display, clamped, items, kb, matchesKey,
    setSelectedIndex, setSearch, setSubmenuValue, onChange, onCancel, enableSearch,
  );
}

export const SettingsList: React.FC<SettingsListProps> = ({
  items,
  theme = defaultTheme,
  maxVisible = 10,
  onChange: _onChange,
  onCancel: _onCancel,
  enableSearch: _enableSearch = false,
  width = DEFAULT_SETTINGS_WIDTH,
}) => {
  const { search, setSearch, setSelectedIndex, submenuValue, setSubmenuValue, maxLabelWidth, display, clamped, selected, start, end } = useSettingsListState(items, width, maxVisible, _onChange, _onCancel, _enableSearch);
  const kb = getKeybindings();

  const visible = display.slice(start, end);

  useInput((data, key) => {
    handleSettingsListInput(data, key, submenuValue, search, display, clamped, items, kb, matchesKey,
      setSelectedIndex, setSearch, setSubmenuValue, _onChange, _onCancel, _enableSearch);
  });

  return renderSettingsListBody(
    _enableSearch,
    search,
    setSearch,
    submenuValue,
    () => {
      if (selected === undefined) return null;
      return renderSubmenu(selected, _onChange, setSubmenuValue, width);
    },
    visible,
    maxLabelWidth,
    width,
    theme,
    start,
    clamped,
    display.length,
    end,
    selected,
  );
};

function renderSubmenu(
  item: SettingItem,
  onChange: (id: string, value: string) => void,
  setSubmenuValue: React.Dispatch<React.SetStateAction<string | null>>,
  width: number,
): React.ReactNode | null {
  if (!item?.submenu) {
    setSubmenuValue(null);
    return null;
  }
  const options: SelectItem[] = (item.values ?? [item.currentValue]).map((v) => ({ value: v, label: v }));
  return (
    <SelectList
      items={options}
      initialValue={item.currentValue}
      onSelect={(picked) => {
        onChange(item.id, picked.value);
        setSubmenuValue(null);
      }}
      onCancel={() => setSubmenuValue(null)}
      width={width}
    />
  );
}