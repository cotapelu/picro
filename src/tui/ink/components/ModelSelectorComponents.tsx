// ModelSelector - UI Components
// Extracted from ModelSelector.tsx

import React from "react";
import { Box, Text } from "ink";
import { fg } from "../theme/index.js";
import { MODEL_SELECTOR_TITLE_PADDING } from "../../../ui-shared/constants.js";
import { ModelItem } from "./ModelSelectorHelpers.js";

function renderModelItem(
  model: ModelItem,
  index: number,
  clamped: number,
  start: number,
  currentModel: string | undefined,
) {
  const isSelected = index === clamped;
  const isCurrent = model.id === currentModel;
  const mark = isCurrent ? fg("success", "✓ ") : "  ";
  const cursor = isSelected ? fg("accent", "→ ") : "  ";
  const label = `${model.id}${model.name ? ` (${model.name})` : ""}`;
  const badge = fg("dim", ` [${model.provider}]`);
  const defaultBadge = isCurrent ? fg("muted", " (default)") : "";
  return (
    <Text key={`${model.provider}/${model.id}`}>
      {isSelected ? fg("accent", `${cursor}${mark}${label}${badge}${defaultBadge}`) : `${cursor}${mark}${label}${badge}${defaultBadge}`}
    </Text>
  );
}

function renderStatusMessages({
  refreshing,
  refreshError,
  refreshSuccess,
}: {
  refreshing: boolean;
  refreshError?: string;
  refreshSuccess?: string;
}) {
  return (
    <>
      {refreshing && <Text>{fg("muted", "  Đang làm mới danh mục mô hình…")}</Text>}
      {refreshError && <Text>{fg("error", `  Lỗi: ${refreshError}`)}</Text>}
      {refreshSuccess && <Text>{fg("success", `  Đã làm mới danh mục mô hình.`)}</Text>}
    </>
  );
}

function renderActiveModel(active: ModelItem | undefined) {
  if (!active) return null;
  return (
    <>
      <Text> </Text>
      <Text>{fg("muted", `  ${active.name ?? active.id}`)}</Text>
    </>
  );
}

function renderPagination(start: number, end: number, listLength: number, clamped: number) {
  if (start > 0 || end < listLength) {
    return <Text>{fg("dim", `  (${clamped + 1}/${listLength})`)}</Text>;
  }
  return null;
}

function renderEmptyMessage() {
  return <Text>{fg("muted", "  Không có mô hình")}</Text>;
}

function renderTitleRow({ width, scopeHint }: { width: number; scopeHint: string }) {
  return (
    <Box flexDirection="row">
      <Text bold>{fg("accent", "Chọn mô hình")}</Text>
      <Text>{" ".repeat(Math.max(1, width - MODEL_SELECTOR_TITLE_PADDING))}</Text>
      <Text>{fg("muted", scopeHint)}</Text>
    </Box>
  );
}

function renderModelList(
  visible: ModelItem[],
  start: number,
  clamped: number,
  currentModel: string | undefined,
) {
  return visible.map((model, offset) => renderModelItem(model, start + offset, clamped, start, currentModel));
}

function renderFooter(footerHints: string[]) {
  return <Text>{footerHints.map((h, i) => (i === 0 ? h : ` · ${h}`)).join("")}</Text>;
}

export {
  renderModelItem,
  renderStatusMessages,
  renderActiveModel,
  renderPagination,
  renderEmptyMessage,
  renderTitleRow,
  renderModelList,
  renderFooter,
};