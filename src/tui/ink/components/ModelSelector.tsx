// ModelSelector - chọn mô hình
// Bắt chước nguyên tắc pi-mono components/model-selector.ts:
//   - Ô tìm kiếm phía trên danh sách
//   - Danh sách mô hình kèm nhà cung cấp, mục hiện tại đánh dấu "✓"
//   - Lọc mờ theo id/tên/nhà cung cấp
//   - Phạm vi: tất cả / chỉ scoped models
//   - Làm mới danh mục mô hình
//   - Đặt làm mặc định (Ctrl+S)
// Port sang Ink TSX, không copy code trực tiếp.

import React, { useState } from "react";
import { Box, Text } from "ink";
import { fg } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.js";
import { selectWindow } from "../../../ui-shared/window/select-window.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import {
  MODEL_SELECTOR_DEFAULT_WIDTH,
  MODEL_SELECTOR_MAX_VISIBLE,
  MODEL_SELECTOR_TITLE_PADDING,
} from "../../../ui-shared/constants.js";

const getModelSearchText = (item: { id: string; provider: string; name?: string }) => `${item.id} ${item.provider} ${item.name ?? ""}`;

export interface ModelItem {
  id: string;
  provider: string;
  name?: string;
  model?: unknown;
}

export interface ScopedModelItem {
  id: string;
  provider: string;
  name?: string;
  thinkingLevel?: string;
}

export interface ModelSelectorProps {
  models: ModelItem[];
  currentModel?: string;
  onSelect: (model: ModelItem) => void;
  onCancel: () => void;
  /** Đặt làm mô hình mặc định (thay vì chỉ phiên hiện tại). */
  onSelectAsDefault?: (model: ModelItem) => void;
  /** Scoped models (giới hạn trong phạm vi). */
  scopedModels?: ScopedModelItem[];
  /** Callback để làm mới danh mục mô hình. */
  onRefresh?: () => void;
  /** Trạng thái đang làm mới. */
  refreshing?: boolean;
  /** Thông báo lỗi từ lần làm mới cuối. */
  refreshError?: string;
  /** Thông báo thành công từ lần làm mới cuối. */
  refreshSuccess?: string;
  width?: number;
}

type ModelScope = "all" | "scoped";

function mapScopedModels(scopedModels: ScopedModelItem[]): ModelItem[] {
  return scopedModels.map((s): ModelItem => ({
    provider: s.provider,
    id: s.id,
    name: s.name,
    model: s as unknown,
  }));
}

function sortModelsByCurrent(items: ModelItem[], currentModel: string | undefined): ModelItem[] {
  const sorted = [...items];
  sorted.sort((a, b) => {
    const aIsCurrent = a.id === currentModel;
    const bIsCurrent = b.id === currentModel;
    if (aIsCurrent && !bIsCurrent) return -1;
    if (!aIsCurrent && bIsCurrent) return 1;
    return a.provider.localeCompare(b.provider);
  });
  return sorted;
}

function filterModels(
  items: ModelItem[],
  query: string,
  currentModel: string | undefined,
): ModelItem[] {
  if (!query.trim()) return items;
  return fuzzyFilter(items, query, (item) => {
    const defaultText = item.id === currentModel ? " default" : "";
    return `${getModelSearchText({ id: item.id, provider: item.provider, name: item.name })}${defaultText}`;
  });
}

function buildScopeHint(scope: ModelScope, fg: (token: string, text: string) => string) {
  const scopeText = scope === "all" ? fg("muted", "all") : fg("accent", "scoped");
  const otherScopeText = scope === "all" ? fg("accent", "scoped") : fg("muted", "all");
  return `Tab để chuyển: ${scopeText} | ${otherScopeText}`;
}

function buildFooterHints(
  onSelectAsDefault: ModelSelectorProps["onSelectAsDefault"],
  onRefresh: ModelSelectorProps["onRefresh"],
): string[] {
  const hints = ["Enter để chọn"];
  if (onSelectAsDefault) hints.push("Ctrl+S đặt mặc định");
  if (onRefresh) hints.push("Ctrl+R làm mới");
  hints.push("Tab đổi phạm vi");
  hints.push("Esc để hủy");
  return hints;
}

function computeModelList(
  models: ModelItem[],
  scopedModels: ScopedModelItem[],
  currentModel: string | undefined,
  scope: ModelScope,
  query: string,
  selected: number,
) {
  const allModels = models;
  const scopedModelItems = mapScopedModels(scopedModels);
  const sortedModels = sortModelsByCurrent(allModels, currentModel);
  const sortedScopedModels = sortModelsByCurrent(scopedModelItems, currentModel);

  const source = scope === "scoped" ? sortedScopedModels : sortedModels;
  const filtered = filterModels(source, query, currentModel);

  const list = filtered;
  const window = selectWindow(selected, list.length, MODEL_SELECTOR_MAX_VISIBLE);
  const clamped = window.clamped;
  const { start, end } = window;
  const visible = list.slice(start, end);
  const active = list[clamped];

  return { list, clamped, start, end, visible, active };
}

function useModelSelectorInnerLogic({
  models,
  currentModel,
  onSelectAsDefault,
  scopedModels = [],
  onRefresh,
  refreshing = false,
}: Pick<ModelSelectorInnerProps, "models" | "currentModel" | "onSelectAsDefault" | "scopedModels" | "onRefresh" | "refreshing">) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ModelScope>(scopedModels.length > 0 ? "scoped" : "all");
  const [selected, setSelected] = useState(0);

  const { list, clamped, start, end, visible, active } = computeModelList(
    models,
    scopedModels,
    currentModel,
    scope,
    query,
    selected,
  );

  const scopeHint = buildScopeHint(scope, fg);
  const footerHints = buildFooterHints(onSelectAsDefault, onRefresh);

  return {
    query,
    setQuery,
    setSelected,
    setScope,
    list,
    clamped,
    start,
    end,
    visible,
    active,
    handleRefresh: () => { if (!onRefresh || refreshing) return; onRefresh(); },
    scopeHint,
    footerHints,
  };
}

interface ModelSelectorInnerProps {
  models: ModelItem[];
  currentModel?: string;
  onSelect: (model: ModelItem) => void;
  onCancel: () => void;
  onSelectAsDefault?: (model: ModelItem) => void;
  scopedModels?: ScopedModelItem[];
  onRefresh?: () => void;
  refreshing?: boolean;
  refreshError?: string;
  refreshSuccess?: string;
  width?: number;
}

function renderModelSelectorTextInput(
  query: string,
  setQuery: (v: string) => void,
  list: ModelItem[],
  clamped: number,
  onSelect: (model: ModelItem) => void,
  onCancel: () => void,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
  scopedModels: ScopedModelItem[],
  setScope: React.Dispatch<React.SetStateAction<ModelScope>>,
  onRefresh: (() => void) | undefined,
  refreshing: boolean,
  onSelectAsDefault: ((model: ModelItem) => void) | undefined,
): React.ReactNode {
  return (
    <TextInput
      value={query}
      placeholder="Tìm mô hình…"
      onChange={setQuery}
      onSubmit={() => {
        const model = list[clamped];
        if (model !== undefined) onSelect(model);
      }}
      onEscape={onCancel}
      onKey={(_input, isUp, isDown) => {
        if (isUp) setSelected((i: number) => (i <= 0 ? Math.max(0, list.length - 1) : i - 1));
        if (isDown) setSelected((i: number) => (i >= list.length - 1 ? 0 : i + 1));
      }}
      onTab={() => {
        if (scopedModels.length > 0) {
          setScope((prev: ModelScope) => (prev === "all" ? "scoped" : "all"));
        }
      }}
      onCtrlR={() => {
        if (!onRefresh || refreshing) return;
        onRefresh();
      }}
      onCtrlS={() => {
        if (onSelectAsDefault) {
          const model = list[clamped];
          if (model !== undefined) onSelectAsDefault(model);
        }
      }}
      interactive={true}
    />
  );
}

function renderModelItem(
  model: ModelItem,
  index: number,
  start: number,
  clamped: number,
  currentModel: string | undefined,
  fg: typeof import("../theme/index.js").fg,
): React.ReactNode {
  const isSelected = index === clamped;
  const isCurrent = model.id === currentModel;
  const mark = isCurrent ? fg("success", "✓ ") : "  ";
  const cursor = isSelected ? fg("accent", "→ ") : "  ";
  const label = `${model.id}${model.name !== undefined && model.name !== "" ? ` (${model.name})` : ""}`;
  const badge = fg("dim", ` [${model.provider}]`);
  const defaultBadge = isCurrent ? fg("muted", " (default)") : "";
  return (
    <Text key={`${model.provider}/${model.id}`}>
      {isSelected ? fg("accent", `${cursor}${mark}${label}${badge}${defaultBadge}`) : `${cursor}${mark}${label}${badge}${defaultBadge}`}
    </Text>
  );
}

function renderRefreshStatus(
  refreshing: boolean,
  refreshError: string | undefined,
  refreshSuccess: string | undefined,
  fg: typeof import("../theme/index.js").fg,
): React.ReactNode {
  return (
    <>
      {refreshing === true && <Text>{fg("muted", "  Đang làm mới danh mục mô hình…")}</Text>}
      {refreshError !== undefined && refreshError !== "" && <Text>{fg("error", `  Lỗi: ${refreshError}`)}</Text>}
      {refreshSuccess !== undefined && refreshSuccess !== "" && <Text>{fg("success", `  Đã làm mới danh mục mô hình.`)}</Text>}
    </>
  );
}

function renderModelSelectorComponent(
  query: string,
  setQuery: (v: string) => void,
  list: ModelItem[],
  clamped: number,
  onSelect: (model: ModelItem) => void,
  onCancel: () => void,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
  scopedModels: ScopedModelItem[],
  setScope: React.Dispatch<React.SetStateAction<ModelScope>>,
  onRefresh: (() => void) | undefined,
  onSelectAsDefault: ((model: ModelItem) => void) | undefined,
  visible: ModelItem[],
  start: number,
  end: number,
  currentModel: string | undefined,
  fg: typeof import("../theme/index.js").fg,
  listLength: number,
  active: { id: string; name?: string } | undefined,
  refreshing: boolean,
  refreshError: string | undefined,
  refreshSuccess: string | undefined,
  footerHints: string[],
  scopeHint: string,
  width: number,
): React.ReactNode {
  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder width={width} />
      <Text bold>{fg("accent", "Chọn mô hình")}</Text>
      <Text>{" ".repeat(Math.max(1, width - MODEL_SELECTOR_TITLE_PADDING))}</Text>
      <Text>{fg("muted", scopeHint)}</Text>
      <Text> </Text>
      {renderModelSelectorTextInput(query, setQuery, list, clamped, onSelect, onCancel, setSelected, scopedModels, setScope, onRefresh, refreshing, onSelectAsDefault)}
      <Text> </Text>
      {visible.map((model, offset) => renderModelItem(model, start + offset, start, clamped, currentModel, fg))}
      {listLength === 0 ? <Text>{fg("muted", "  Không có mô hình")}</Text> : null}
      {start > 0 || end < listLength ? <Text>{fg("dim", `  (${clamped + 1}/${listLength})`)}</Text> : null}
      {active !== undefined ? <> <Text> </Text><Text>{fg("muted", `  ${active.name ?? active.id}`)}</Text> </> : null}
      {renderRefreshStatus(refreshing, refreshError, refreshSuccess, fg)}
      <Text> </Text>
      <Text>{footerHints.map((h, i) => (i === 0 ? h : ` · ${h}`)).join("")}</Text>
      <DynamicBorder width={width} />
    </Box>
  );
}

const ModelSelectorInner: React.FC<ModelSelectorInnerProps> = ({ models, currentModel, onSelect, onCancel, onSelectAsDefault, scopedModels = [], onRefresh, refreshing = false, refreshError, refreshSuccess, width = MODEL_SELECTOR_DEFAULT_WIDTH }) => {
  const {
    query,
    setQuery,
    setSelected,
    setScope,
    list,
    clamped,
    start,
    end,
    visible,
    active,
    scopeHint,
    footerHints,
  } = useModelSelectorInnerLogic({
    models,
    currentModel,
    onSelectAsDefault,
    scopedModels,
    onRefresh,
    refreshing,
  });

  return renderModelSelectorComponent(
    query,
    setQuery,
    list,
    clamped,
    onSelect,
    onCancel,
    setSelected,
    scopedModels,
    setScope,
    onRefresh,
    onSelectAsDefault,
    visible,
    start,
    end,
    currentModel,
    fg,
    list.length,
    active,
    refreshing,
    refreshError,
    refreshSuccess,
    footerHints,
    scopeHint,
    width,
  );
};


export const ModelSelector: React.FC<ModelSelectorProps> = (props) => <ModelSelectorInner {...props} />;

export default ModelSelector;