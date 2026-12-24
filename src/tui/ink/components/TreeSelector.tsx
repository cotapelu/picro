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
import {
  DEFAULT_TERMINAL_WIDTH,
  DEFAULT_TERMINAL_HEIGHT,
} from "../../../ui-shared/constants.js";
import { isPrintableText } from "../core/input-chunk.js";
import {
  FilterMode,
  statusLabels,
  computeFoldableIds,
  filterVisibleNodes,
  buildToolCallsMap,
  getSelectedIndex,
  computeVisibleRows,
  copyTextOf,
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
  const { tree, currentLeafId, initialSelectedId, initialFilterMode = "default", width: _width = DEFAULT_TERMINAL_WIDTH } = props;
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
  if (isPrintableText(data)) {
    setLabelInput({ ...labelInput, value: labelInput.value + data });
    return true;
  }
  return true;
}

function handleNavigationEscape(
  query: string,
  setQuery: React.Dispatch<React.SetStateAction<string>>,
  setFolded: React.Dispatch<React.SetStateAction<Set<string>>>,
  onCancel: () => void,
): boolean {
  if (query) {
    setQuery("");
    setFolded(new Set<string>());
  } else {
    onCancel();
  }
  return true;
}

function handleNavigationArrowKeys(
  key: { upArrow?: boolean; downArrow?: boolean },
  visible: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  setSelected: (fn: (i: number) => number) => void,
): boolean {
  if (key.upArrow) {
    setSelected((i) => (i <= 0 ? visible.length - 1 : i - 1));
    return true;
  }
  if (key.downArrow) {
    setSelected((i) => (i >= visible.length - 1 ? 0 : i + 1));
    return true;
  }
  return false;
}

function handleNavigationPageKeys(
  key: { leftArrow?: boolean; rightArrow?: boolean; pageUp?: boolean; pageDown?: boolean; return?: boolean },
  visible: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  clamped: number,
  start: number,
  maxVisible: number,
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  onSelect: (entryId: string) => void,
  setSelected: (fn: (i: number) => number) => void,
): boolean {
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
  _foldableIds: Set<string>,
  _folded: Set<string>,
  _setFilterMode: (mode: FilterMode) => void,
  _filterMode: FilterMode,
  _setShowTime: (v: boolean) => void,
  _onLabelChange: TreeSelectorProps["onLabelChange"],
  _onCopy: TreeSelectorProps["onCopy"],
  _setLabelInput: (v: { id: string; value: string } | null) => void,
): boolean {
  const keyId = inkKeyId(data, key);
  const _hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);

  if (key.escape) {
    return handleNavigationEscape(query, setQuery, setFolded, onCancel);
  }
  if (handleNavigationArrowKeys(key, visible, setSelected)) return true;
  if (handleNavigationPageKeys(key, visible, clamped, start, maxVisible, rows, onSelect, setSelected)) return true;
  return false;
}

function handleActionsFold(
  keyId: string,
  hit: (action: string) => boolean,
  data: string,
  clamped: number,
  start: number,
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  foldableIds: Set<string>,
  folded: Set<string>,
  setFolded: React.Dispatch<React.SetStateAction<Set<string>>>,
  setSelected: (fn: (i: number) => number) => void,
): boolean {
  if (hit("app.tree.foldOrUp") || data === "h") {
    const id = rows[clamped - start]?.node.entry.id;
    if (id && foldableIds.has(id) && !folded.has(id)) {
      setFolded((prev) => new Set(prev).add(id));
    } else {
      setSelected((i) => Math.max(0, i - 1));
    }
    return true;
  }
  return false;
}

function handleActionsUnfold(
  keyId: string,
  hit: (action: string) => boolean,
  data: string,
  clamped: number,
  start: number,
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  folded: Set<string>,
  setFolded: React.Dispatch<React.SetStateAction<Set<string>>>,
  setSelected: (fn: (i: number) => number) => void,
): boolean {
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
  return false;
}

function handleActionsFilterCycle(
  hit: (action: string) => boolean,
  filterMode: FilterMode,
  setFilterMode: (mode: FilterMode) => void,
  setFolded: React.Dispatch<React.SetStateAction<Set<string>>>,
): boolean {
  if (hit("app.tree.filter.cycleForward")) {
    const modes: FilterMode[] = ["default", "no-tools", "user-only", "labeled-only", "all"];
    const idx = modes.indexOf(filterMode);
    setFilterMode(modes[(idx + 1) % modes.length]);
    setFolded(new Set<string>());
    return true;
  }
  return false;
}

function handleActionsToggleTimestamp(
  hit: (action: string) => boolean,
  showTime: boolean,
  setShowTime: React.Dispatch<React.SetStateAction<boolean>>,
): boolean {
  if (hit("app.tree.toggleLabelTimestamp")) {
    setShowTime(!showTime);
    return true;
  }
  return false;
}

function handleActionsEditLabel(
  hit: (action: string) => boolean,
  data: string,
  clamped: number,
  start: number,
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  onLabelChange: TreeSelectorProps["onLabelChange"],
  setLabelInput: (v: { id: string; value: string } | null) => void,
): boolean {
  if (hit("app.tree.editLabel") || data === "L") {
    const node = rows[clamped - start];
    if (node && onLabelChange) setLabelInput({ id: node.node.entry.id, value: node.node.label ?? "" });
    return true;
  }
  return false;
}

function handleActionsCopy(
  hit: (action: string) => boolean,
  data: string,
  clamped: number,
  start: number,
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[],
  onCopy: TreeSelectorProps["onCopy"],
): boolean {
  if (hit("app.message.copy") || data === "y") {
    onCopy?.(copyTextOf(rows[clamped - start]?.node));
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
  if (!keyId) return false;
  const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);

  if (handleActionsFold(keyId, hit, data, clamped, start, rows, foldableIds, folded, setFolded, setSelected)) return true;
  if (handleActionsUnfold(keyId, hit, data, clamped, start, rows, folded, setFolded, setSelected)) return true;
  if (handleActionsFilterCycle(hit, filterMode, setFilterMode, setFolded)) return true;
  if (handleActionsToggleTimestamp(hit, showTime, setShowTime)) return true;
  if (handleActionsEditLabel(hit, data, clamped, start, rows, onLabelChange, setLabelInput)) return true;
  if (handleActionsCopy(hit, data, clamped, start, rows, onCopy)) return true;
  return false;
}

function handleTextInput(
  data: string,
  key: { backspace?: boolean },
  setQuery: React.Dispatch<React.SetStateAction<string>>,
): boolean {
  if (!data) return false;
  if (key.backspace) {
    setQuery((q) => q.slice(0, -1));
    return true;
  }
  if (isPrintableText(data)) {
    setQuery((q) => q + data);
    return true;
  }
  return false;
}

const LabelInputView: React.FC<{
  t: ReturnType<typeof getTheme>;
  labelInput: { id: string; value: string };
  setLabelInput: (v: { id: string; value: string } | null) => void;
  width: number;
}> = ({ t, labelInput, setLabelInput, width }) => (
  <Box flexDirection="column" width={width}>
    <DynamicBorder />
    <Text bold>{t.fg("accent", "  Cây phiên")}</Text>
    <Text>{t.fg("muted", "  Nhãn (để trống để xóa):")}</Text>
    <TextInput value={labelInput.value} onChange={(v) => setLabelInput({ ...labelInput, value: v })} width={width - 2} />
    <Text>{t.fg("dim", "  Enter lưu · Esc hủy")}</Text>
    <DynamicBorder />
  </Box>
);

const TreeRow: React.FC<{
  flat: import("../../../ui-shared/select/flattenTree.js").FlatNode;
  index: number;
  isSelected: boolean;
  visible: import("../../../ui-shared/select/flattenTree.js").FlatNode[];
  allFlat: import("../../../ui-shared/select/flattenTree.js").FlatNode[];
  foldableIds: Set<string>;
  folded: Set<string>;
  toolCalls: Map<string, import("../../../ui-shared/select/flattenTree.js").ToolCallInfo>;
  t: ReturnType<typeof getTheme>;
  showTime: boolean;
  currentLeafId: string | null;
  width: number;
}> = ({ flat, index, isSelected, visible, allFlat, foldableIds, folded, toolCalls, t, showTime, currentLeafId, width }) => {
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
};

const TreeBody: React.FC<{
  t: ReturnType<typeof getTheme>;
  visible: import("../../../ui-shared/select/flattenTree.js").FlatNode[];
  allFlat: import("../../../ui-shared/select/flattenTree.js").FlatNode[];
  toolCalls: Map<string, import("../../../ui-shared/select/flattenTree.js").ToolCallInfo>;
  filterMode: FilterMode;
  query: string;
  folded: Set<string>;
  foldableIds: Set<string>;
  clamped: number;
  start: number;
  rows: import("../../../ui-shared/select/flattenTree.js").FlatNode[];
  showTime: boolean;
  currentLeafId: string | null;
  width: number;
}> = ({ t, visible, allFlat, toolCalls, filterMode, query, folded, foldableIds, clamped, start, rows, showTime, currentLeafId, width }) => (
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
        return (
          <TreeRow
            key={`${flat.node.entry.id}-${index}`}
            flat={flat}
            index={index}
            isSelected={index === clamped}
            visible={visible}
            allFlat={allFlat}
            foldableIds={foldableIds}
            folded={folded}
            toolCalls={toolCalls}
            t={t}
            showTime={showTime}
            currentLeafId={currentLeafId}
            width={width}
          />
        );
      })
    )}
    <Text>{t.fg("muted", `  (${clamped + 1}/${visible.length})${statusLabels(filterMode, showTime)}`)}</Text>
    <DynamicBorder />
  </Box>
);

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
    return <LabelInputView t={t} labelInput={labelInput} setLabelInput={setLabelInput} width={width} />;
  }

  return (
    <TreeBody
      t={t}
      visible={visible}
      allFlat={allFlat}
      toolCalls={toolCalls}
      filterMode={filterMode}
      query={query}
      folded={folded}
      foldableIds={foldableIds}
      clamped={clamped}
      start={start}
      rows={rows}
      showTime={showTime}
      currentLeafId={currentLeafId}
      width={width}
    />
  );
};