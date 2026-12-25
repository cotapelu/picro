// TreeSelectorViews - các view con của TreeSelector (tách ra để giữ kích thước file)
import React from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.js";
import { clipToWidth } from "../../../ui-shared/select/clipToWidth.js";
import type { FlatNode, ToolCallInfo } from "../../../ui-shared/select/flattenTree.js";
import { buildTreeRow, statusLabels, type FilterMode } from "./TreeSelectorHelpers.js";

export const LabelInputView: React.FC<{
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

export const TreeRow: React.FC<{
  flat: FlatNode;
  index: number;
  isSelected: boolean;
  visible: FlatNode[];
  allFlat: FlatNode[];
  foldableIds: Set<string>;
  folded: Set<string>;
  toolCalls: Map<string, ToolCallInfo>;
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

export const TreeBody: React.FC<{
  t: ReturnType<typeof getTheme>;
  visible: FlatNode[];
  allFlat: FlatNode[];
  toolCalls: Map<string, ToolCallInfo>;
  filterMode: FilterMode;
  query: string;
  folded: Set<string>;
  foldableIds: Set<string>;
  clamped: number;
  start: number;
  rows: FlatNode[];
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
