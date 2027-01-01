// SelectList - danh sách mục chọn một
// Bắt chước nguyên tắc pi-tui components/select-list.ts:
//   - Mục được chọn có tiền tố "→ ", mục khác "  "
//   - Cửa sổ cuộn cân trên mục chọn, giới hạn maxVisible
//   - Phân cột nhãn bên trái, mô tả bên phải khi đủ rộng
//   - Chỉ báo (i/n) khi vượt khung nhìn
//   - Keyboard navigation (Up/Down wrap, PageUp/PageDown, Enter, Escape)
//   - Mouse click handling
//   - Focusable interface với capturesViewportInput
// Port sang Ink TSX, không copy code trực tiếp.

import React, { useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef } from "react";
import { Box, Text, useInput } from "ink";
import { fg } from "../theme/index.js";
import { truncateToWidth, visibleWidth } from "../../../ui-shared/text/TerminalText.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";
import { inkKeyId, type InkKeyFlags } from "../core/InkKeys.js";
import { getKeybindings } from "../core/Keybindings.js";
import { Focusable } from "../core/TuiTypes.js";

const DEFAULT_MAX_VISIBLE = 8;
const MIN_WIDTH_FOR_COLUMNS = 40;

export interface SelectItem {
  value: string;
  label: string;
  description?: string;
}

export interface SelectListProps {
  items: SelectItem[];
  /** Số mục hiển thị đồng thời. */
  maxVisible?: number;
  /** Mục được chọn sẵn theo value. */
  initialValue?: string;
  /** Hiện mô tả ở cột phải (bị tắt khi terminal hẹp). */
  showDescription?: boolean;
  onSelect?: (item: SelectItem) => void;
  onCancel?: () => void;
  onHighlight?: (item: SelectItem) => void;
  width?: number;
}

const PRIMARY_MIN = 16;
const PRIMARY_MAX = 32;
const COLUMN_GAP = 2;
const MIN_DESC_WIDTH = 10;

/** Cắt chuỗi theo số cột hiển thị, bỏ qua ANSI. */
function clip(text: string, width: number): string {
  return truncateToWidth(text, Math.max(0, width), "", false);
}

function renderSelectListItem(
  item: SelectItem,
  isSelected: boolean,
  prefix: string,
  useColumns: boolean,
  columnWidth: number,
  width: number,
): React.ReactNode {
  const label = useColumns
    ? clip(item.label, columnWidth - COLUMN_GAP).padEnd(columnWidth - COLUMN_GAP, " ")
    : clip(item.label, width - 2);

  if (useColumns && item.description) {
    const descStart = prefix.length + columnWidth;
    const descWidth = Math.max(MIN_DESC_WIDTH, width - descStart - 2);
    const desc = clip(item.description, descWidth);
    return (
      <Text key={item.value}>
        {isSelected
          ? fg("accent", `${prefix}${label}${desc}`)
          : `${prefix}${label}${fg("muted", desc)}`}
      </Text>
    );
  }

  return (
    <Text key={item.value}>
      {isSelected ? fg("accent", `${prefix}${label}`) : `${prefix}${label}`}
    </Text>
  );
}

/** Bề rộng cột nhãn: vừa với nhãn dài nhất, kẹp trong [min,max]. */
function primaryColumnWidth(items: SelectItem[], _totalWidth: number): number {
  const widest = items.reduce((max, item) => Math.max(max, visibleWidth(item.label)), 0) + COLUMN_GAP;
  const min = PRIMARY_MIN;
  const max = PRIMARY_MAX;
  return Math.max(min, Math.min(max, widest));
}

interface SelectListHandle extends Focusable {
  selectItem(value: string): void;
  cancel(): void;
  getSelectedItem(): SelectItem | undefined;
}

/**
 * SelectList - single-select list with keyboard, mouse, and focus support.
 */
function handleSelectListNavigationKey(
  hit: (action: string) => boolean,
  items: SelectItem[],
  selected: number,
  maxVisible: number,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
): boolean {
  void selected;
  if (hit("tui.select.up")) {
    setSelected((i) => (i <= 0 ? items.length - 1 : i - 1));
    return true;
  }
  if (hit("tui.select.down")) {
    setSelected((i) => (i >= items.length - 1 ? 0 : i + 1));
    return true;
  }
  if (hit("tui.select.pageUp")) {
    setSelected((i) => Math.max(0, i - maxVisible));
    return true;
  }
  if (hit("tui.select.pageDown")) {
    setSelected((i) => Math.min(items.length - 1, i + maxVisible));
    return true;
  }
  if (hit("tui.select.first")) {
    setSelected(0);
    return true;
  }
  if (hit("tui.select.last")) {
    setSelected(items.length - 1);
    return true;
  }
  return false;
}

function handleSelectListActionKey(
  hit: (action: string) => boolean,
  items: SelectItem[],
  selected: number,
  onSelect: ((item: SelectItem) => void) | undefined,
  onCancel: (() => void) | undefined,
): boolean {
  if (hit("tui.select.confirm") || hit("tui.input.submit")) {
    const item = items[selected];
    if (item) onSelect?.(item);
    return true;
  }
  if (hit("tui.select.cancel") || hit("escape")) {
    onCancel?.();
    return true;
  }
  return false;
}

function handleSelectListKey(
  data: string,
  key: InkKeyFlags,
  items: SelectItem[],
  selected: number,
  maxVisible: number,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
  onSelect: ((item: SelectItem) => void) | undefined,
  onCancel: (() => void) | undefined,
): boolean {
  if (items.length === 0) return false;
  const keyId = inkKeyId(data, key);
  const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);

  if (handleSelectListNavigationKey(hit, items, selected, maxVisible, setSelected)) return true;
  return handleSelectListActionKey(hit, items, selected, onSelect, onCancel);
}

function createSelectListImperativeHandle(
  focusedRef: React.MutableRefObject<boolean>,
  items: SelectItem[],
  selected: number,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
  onCancel: (() => void) | undefined,
): {
  focused: boolean;
  setFocused(value: boolean): void;
  capturesViewportInput: boolean;
  selectItem(value: string): void;
  cancel(): void;
  getSelectedItem(): SelectItem | undefined;
} {
  focusedRef.current = false;
  return {
    focused: focusedRef.current,
    setFocused(value: boolean) {
      focusedRef.current = value;
    },
    get capturesViewportInput() {
      return focusedRef.current;
    },
    selectItem(value: string) {
      const idx = items.findIndex((i) => i.value === value);
      if (idx >= 0) setSelected(idx);
    },
    cancel() {
      onCancel?.();
    },
    getSelectedItem() {
      return items[selected];
    },
  };
}

function computeSelectListWindow(
  selected: number,
  items: SelectItem[],
  maxVisible: number,
): { start: number; end: number } {
  const start = Math.max(
    0,
    Math.min(selected - Math.floor(maxVisible / 2), items.length - maxVisible),
  );
  const end = Math.min(start + maxVisible, items.length);
  return { start, end };
}

function computeInitialIndex(items: SelectListProps["items"], initialValue: SelectListProps["initialValue"]): number {
  if (initialValue === undefined) return 0;
  const found = items.findIndex((item) => item.value === initialValue);
  return found >= 0 ? found : 0;
}

const SelectList = forwardRef<SelectListHandle, SelectListProps>(
  (
    {
      items,
      maxVisible = DEFAULT_MAX_VISIBLE,
      initialValue,
      showDescription = true,
      onSelect,
      onCancel,
      onHighlight,
      width = DEFAULT_TERMINAL_WIDTH,
    },
    ref,
  ) => {
    const initialIndex = useMemo(() => computeInitialIndex(items, initialValue), [items, initialValue]);

    const [selected, setSelected] = useState(initialIndex);
    getKeybindings()
    const focusedRef = useRef(false);

    useEffect(() => { if (selected >= items.length) setSelected(Math.max(0, items.length - 1)); }, [selected, items.length]);
    useEffect(() => { const highlighted = items[selected]; if (highlighted) onHighlight?.(highlighted); }, [selected, items]);

    const imperativeHandle = createSelectListImperativeHandle(focusedRef, items, selected, setSelected, onCancel);
    useImperativeHandle(ref, () => imperativeHandle, [items, selected]);

    const handleKey = (data: string, key: InkKeyFlags) =>
      handleSelectListKey(data, key, items, selected, maxVisible, setSelected, onSelect, onCancel);

    useInput(handleKey);

    if (items.length === 0) return <Text>{fg("muted", "  Không có mục nào")}</Text>;

    const { start, end } = computeSelectListWindow(selected, items, maxVisible);
    const useColumns = showDescription && width > MIN_WIDTH_FOR_COLUMNS && items.some((i) => i.description);
    const columnWidth = useColumns ? primaryColumnWidth(items, width) : 0;

    return (
      <Box flexDirection="column">
        {items.slice(start, end).map((item, offset) => {
          const index = start + offset;
          const isSelected = index === selected;
          const prefix = isSelected ? fg("accent", "→ ") : "  ";
          return renderSelectListItem(item, isSelected, prefix, useColumns, columnWidth, width);
        })}
        {start > 0 || end < items.length ? <Text>{fg("muted", `  (${selected + 1}/${items.length})`)}</Text> : null}
      </Box>
    );
  }
);

export { SelectList };