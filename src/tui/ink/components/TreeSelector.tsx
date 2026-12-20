// TreeSelector - cây phiên làm việc để điều hướng nhánh
// Bắt chước nguyên tắc pi-mono components/tree-selector.ts:
//   - Làm phẳng cây: indent 3 ký tự mỗi cấp, connector ├─/└─
//   - Gutter "│" cho nhánh tổ tiên còn mở
//   - Gấp/mở nhánh: chỉ nhánh con có nhiều nhánh hoặc gốc mới gấp được
//   - Bộ lọc: default/no-tools/user-only/labeled-only/all
//   - Nhãn [label] + dấu thời gian; bấm để đổi nhãn
//   - Cuộn ngang khi mục chọn quá sâu so với khung nhìn
//   - Nhảy theo đoạn nhánh (segment start) với phím gấp/mở
// Port sang Ink TSX, không copy code trực tiếp.

import React, { useEffect, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.js";
import { inkKeyId } from "../core/InkKeys.js";
import { getKeybindings } from "../core/Keybindings.js";
import { clipToWidth } from "../../../ui-shared/select/clipToWidth.js";
import { flattenTree } from "../../../ui-shared/select/flattenTree.js";
import { isMultiRoot } from "../../../ui-shared/select/isMultiRoot.js";
import {
  DEFAULT_TERMINAL_WIDTH,
  DEFAULT_TERMINAL_HEIGHT,
  PRINTABLE_CHAR_MIN,
} from "../../../ui-shared/constants.js";
import {
  FilterMode,
  searchableText,
  entryLabel,
  statusLabels,
  computeFoldableIds,
  filterVisibleNodes,
  buildToolCallsMap,
  getSelectedIndex,
  computeVisibleRows,
  formatLabelTime,
  copyTextOf,
  isActivePath,
  buildTreeRow,
} from "./TreeSelectorHelpers.js";

export interface TreeSelectorProps {
  tree: import("../../../ui-shared/select/flattenTree.js").SessionTreeNode[];
  currentLeafId: string | null;
  terminalHeight?: number;
  onSelect: (entryId: string) => void;
  onCancel: () => void;
  onLabelChange?: (entryId: string, label: string | undefined) => void;
  onCopy?: (text: string | undefined) => void;
  initialSelectedId?: string;
  initialFilterMode?: FilterMode;
  width?: number;
}

function useTreeState(props: TreeSelectorProps) {
  const { tree, currentLeafId, initialSelectedId, initialFilterMode = "default", width = DEFAULT_TERMINAL_WIDTH } = props;
  const t = getTheme();
  const allFlat = useMemo(() => flattenTree(tree, currentLeafId), [tree, currentLeafId]);
  const toolCalls = useMemo(() => buildToolCallsMap(allFlat), [allFlat]);

  const [filterMode, setFilterMode] = useState<FilterMode>(initialFilterMode);
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState(() => getSelectedIndex(allFlat, initialSelectedId, currentLeafId));
  const [showTime, setShowTime] = useState(false);
  const [labelInput, setLabelInput] = useState<{ id: string; value: string } | null>(null);

  const visible = useMemo(
    () => filterVisibleNodes(allFlat, currentLeafId, query, filterMode, folded),
    [allFlat, query, filterMode, folded, currentLeafId],
  );

  const foldableIds = useMemo(() => computeFoldableIds(visible, allFlat), [visible, allFlat]);

  const { clamped, start, rows, maxVisible } = computeVisibleRows(visible, selected, props.terminalHeight ?? DEFAULT_TERMINAL_HEIGHT);

  return {
    t,
    allFlat,
    toolCalls,
    filterMode,
    setFilterMode,
    query,
    setQuery,
    folded,
    setFolded,
    selected,
    setSelected,
    showTime,
    setShowTime,
    labelInput,
    setLabelInput,
    visible,
    foldableIds,
    clamped,
    start,
    rows,
    maxVisible,
  };
}

function handleLabelInput(
  labelInput: { id: string; value: string } | null,
  key: { return?: boolean; backspace?: boolean; escape?: boolean },
  data: string,
  onLabelChange: TreeSelectorProps["onLabelChange"],
  setLabelInput: (v: { id: string; value: string } | null) => void,
): boolean {
  if (!labelInput) return false;
  if (key.return) {
    const value = labelInput.value.trim();
    onLabelChange?.(labelInput.id, value || undefined);
    setLabelInput(null);
    return true;
  }
  if (key.escape) {
    setLabelInput(null);
    return true;
  }
  if (key.backspace) {
    setLabelInput({ ...labelInput, value: labelInput.value.slice(0, -1) });
    return true;
  }
  if (data.length === 1 && data.charCodeAt(0) >= PRINTABLE_CHAR_MIN) {
    setLabelInput({ ...labelInput, value: labelInput.value + data });
    return true;
  }
  return true;
}

function handleNavigation(
  key: { upArrow?: boolean; downArrow?: boolean; leftArrow?: boolean; rightArrow?: boolean; pageUp?: boolean; pageDown?: boolean; return?: boolean; escape?: boolean; backspace?: boolean },
  data: string,
  visible: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  clamped: number,
  start: number,
  maxVisible: number,
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  setSelected: (fn: (i: number) => number) => void,
  setQuery: React.Dispatch<React.SetStateAction<string>>,
  setFolded: React.Dispatch<React.SetStateAction<Set<string>>>,
  onCancel: () => void,
  onSelect: (entryId: string) => void,
  query: string,
  foldableIds: Set<string>,
  folded: Set<string>,
  setFilterMode: (mode: FilterMode) => void,
  filterMode: FilterMode,
  setShowTime: (v: boolean) => void,
  onLabelChange: TreeSelectorProps["onLabelChange"],
  onCopy: TreeSelectorProps["onCopy"],
  setLabelInput: (v: { id: string; value: string } | null) => void,
): boolean {
  const keyId = inkKeyId(data, key);
  const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);

  if (key.escape) {
    if (query) {
      setQuery("");
      setFolded(new Set<string>());
    } else onCancel();
    return true;
  }
  if (key.upArrow) {
    setSelected((i) => (i <= 0 ? visible.length - 1 : i - 1));
    return true;
  }
  if (key.downArrow) {
    setSelected((i) => (i >= visible.length - 1 ? 0 : i + 1));
    return true;
  }
  if (key.leftArrow || key.pageUp) {
    setSelected((i) => Math.max(0, i - maxVisible));
    return true;
  }
  if (key.rightArrow || key.pageDown) {
    setSelected((i) => Math.min(visible.length - 1, i + maxVisible));
    return true;
  }
  if (key.return) {
    const node = rows[clamped - start];
    if (node) onSelect(node.node.entry.id);
    return true;
  }
  return false;
}

function handleActions(
  key: { return?: boolean; escape?: boolean },
  data: string,
  clamped: number,
  start: number,
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  foldableIds: Set<string>,
  folded: Set<string>,
  setFolded: React.Dispatch<React.SetStateAction<Set<string>>>,
  setSelected: (fn: (i: number) => number) => void,
  setFilterMode: (mode: FilterMode) => void,
  filterMode: FilterMode,
  setShowTime: React.Dispatch<React.SetStateAction<boolean>>,
  showTime: boolean,
  onLabelChange: TreeSelectorProps["onLabelChange"],
  onCopy: TreeSelectorProps["onCopy"],
  setLabelInput: (v: { id: string; value: string } | null) => void,
): boolean {
  const keyId = inkKeyId(data, key);
  const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);

  // Gấp/mở nhánh hoặc nhảy đoạn nhánh.
  if (hit("app.tree.foldOrUp") || data === "h") {
    const id = rows[clamped - start]?.node.entry.id;
    if (id && foldableIds.has(id) && !folded.has(id)) {
      setFolded((prev) => new Set(prev).add(id));
    } else {
      setSelected((i) => Math.max(0, i - 1));
    }
    return true;
  }
  if (hit("app.tree.unfoldOrDown") || data === "l") {
    const id = rows[clamped - start]?.node.entry.id;
    if (id && folded.has(id)) setFolded((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    else setSelected((i) => Math.min(rows.length - 1, i + 1));
    return true;
  }
  // Xoay vòng bộ lọc.
  if (hit("app.tree.filter.cycleForward")) {
    const modes: FilterMode[] = ["default", "no-tools", "user-only", "labeled-only", "all"];
    const idx = modes.indexOf(filterMode);
    setFilterMode(modes[(idx + 1) % modes.length]);
    setFolded(new Set<string>());
    return true;
  }
  // Bật/tắt thời gian nhãn.
  if (hit("app.tree.toggleLabelTimestamp")) {
    setShowTime(!showTime);
    return true;
  }
  // Sửa nhãn.
  if (hit("app.tree.editLabel") || data === "L") {
    const node = rows[clamped - start];
    if (node && onLabelChange) setLabelInput({ id: node.node.entry.id, value: node.node.label ?? "" });
    return true;
  }
  // Sao chép nội dung nút.
  if (hit("app.message.copy") || data === "y") {
    onCopy?.(copyTextOf(rows[clamped - start]?.node));
    return true;
  }
  return false;
}

function handleTextInput(
  data: string,
  key: { backspace?: boolean },
  setQuery: React.Dispatch<React.SetStateAction<string>>,
): boolean {
  if (key.backspace) {
    setQuery((q) => q.slice(0, -1));
    return true;
  }
  if (data.length === 1 && data.charCodeAt(0) >= PRINTABLE_CHAR_MIN) {
    setQuery((q) => q + data);
    return true;
  }
  return false;
}

export const TreeSelector: React.FC<TreeSelectorProps> = ({
  tree,
  currentLeafId,
  terminalHeight = DEFAULT_TERMINAL_HEIGHT,
  onSelect,
  onCancel,
  onLabelChange,
  onCopy,
  initialSelectedId,
  initialFilterMode = "default",
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const {
    t,
    allFlat,
    toolCalls,
    filterMode,
    setFilterMode,
    query,
    setQuery,
    folded,
    setFolded,
    selected,
    setSelected,
    showTime,
    setShowTime,
    labelInput,
    setLabelInput,
    visible,
    foldableIds,
    clamped,
    start,
    rows,
    maxVisible,
  } = useTreeState({
    tree,
    currentLeafId,
    terminalHeight,
    initialSelectedId,
    initialFilterMode,
    width,
    onSelect,
    onCancel,
    onLabelChange,
    onCopy,
  });

  useEffect(() => {
    if (clamped !== selected) setSelected(clamped);
  }, [clamped, selected]);

  useInput((data, key) => {
    if (handleLabelInput(labelInput, key, data, onLabelChange, setLabelInput)) return;
    if (handleNavigation(key, data, visible, clamped, start, maxVisible, rows, setSelected, setQuery, setFolded, onCancel, onSelect, query, foldableIds, folded, setFilterMode, filterMode, setShowTime, onLabelChange, onCopy, setLabelInput)) return;
    if (handleActions(key, data, clamped, start, rows, foldableIds, folded, setFolded, setSelected, setFilterMode, filterMode, setShowTime, showTime, onLabelChange, onCopy, setLabelInput)) return;
    handleTextInput(data, key, setQuery);
  });

  if (labelInput) {
    return (
      <Box flexDirection="column" width={width}>
        <DynamicBorder />
        <Text bold>{t.fg("accent", "  Cây phiên")}</Text>
        <Text>{t.fg("muted", "  Nhãn (để trống để xóa):")}</Text>
        <TextInput value={labelInput.value} onChange={(v) => setLabelInput({ ...labelInput, value: v })} width={width - 2} />
        <Text>{t.fg("dim", "  Enter lưu · Esc hủy")}</Text>
        <DynamicBorder />
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{t.fg("accent", "  Cây phiên")}</Text>
      <Text>{t.fg("muted", "  ↑↓ di chuyển · ←→ trang · h/l gấp mở · y chép · L nhãn · t thời gian · Tab lọc · tìm bằng cách gõ")}</Text>
      <Text>{t.fg("muted", `  ${query ? `Tìm: ${query}` : "Gõ để tìm:"} `)}</Text>
      <DynamicBorder />
      <Text> </Text>
      {visible.length === 0 ? (
        <Text>{t.fg("muted", "  Không có mục nào")}</Text>
      ) : (
        rows.map((flat, i) => {
          const index = start + i;
          const isSelected = index === clamped;
          const { cursor, body } = buildTreeRow(
            flat,
            visible,
            allFlat,
            foldableIds,
            folded,
            toolCalls,
            isSelected,
            t,
            showTime,
            currentLeafId,
          );
          const clipWidth = Math.max(4, width - 2);
          return (
            <Text key={`${flat.node.entry.id}-${index}`}>
              {clipToWidth(`${cursor}${body}`, clipWidth)}
            </Text>
          );
        })
      )}
      <Text>{t.fg("muted", `  (${clamped + 1}/${visible.length})${statusLabels(filterMode, showTime)}`)}</Text>
      <DynamicBorder />
    </Box>
  );
};