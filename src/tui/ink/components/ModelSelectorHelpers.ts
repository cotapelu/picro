// ModelSelector - Helper functions
// Pure logic extracted from ModelSelector.tsx

import { useState } from "react";
import { fg } from "../theme/index.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import { selectWindow } from "../../../ui-shared/window/select-window.js";
import {
  MODEL_SELECTOR_MAX_VISIBLE,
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

export type ModelScope = "all" | "scoped";

export function mapScopedModels(scopedModels: ScopedModelItem[]): ModelItem[] {
  return scopedModels.map((s) => ({
    provider: s.provider,
    id: s.id,
    name: s.name,
    model: s as unknown,
  }));
}

export function sortModelsByCurrent(items: ModelItem[], currentModel: string | undefined): ModelItem[] {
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

export function filterModels(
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

export function buildScopeHint(scope: ModelScope, fg: (token: string, text: string) => string) {
  const scopeText = scope === "all" ? fg("muted", "all") : fg("accent", "scoped");
  const otherScopeText = scope === "all" ? fg("accent", "scoped") : fg("muted", "all");
  return `Tab để chuyển: ${scopeText} | ${otherScopeText}`;
}

export function buildFooterHints(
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

export function computeModelList(
  models: ModelItem[],
  scopedModels: ScopedModelItem[],
  currentModel: string | undefined,
  scope: ModelScope,
  query: string,
) {
  const allModels = models;
  const scopedModelItems = mapScopedModels(scopedModels);
  const sortedModels = sortModelsByCurrent(allModels, currentModel);
  const sortedScopedModels = sortModelsByCurrent(scopedModelItems, currentModel);

  const source = scope === "scoped" ? sortedScopedModels : sortedModels;
  const filtered = filterModels(source, query, currentModel);

  const list = filtered;
  const window = selectWindow(0, list.length, MODEL_SELECTOR_MAX_VISIBLE);
  const clamped = window.clamped;
  const { start, end } = window;
  const visible = list.slice(start, end);
  const active = list[clamped];

  return { list, clamped, start, end, visible, active };
}

export function useSelectionSync(clamped: number, selected: number, setSelected: (sel: number) => void) {
  // Simple sync function - no side effects in hook
  return { clamped, selected, setSelected };
}

export function useRefreshHandler(onRefresh: ModelSelectorProps["onRefresh"], refreshing: boolean) {
  return () => {
    if (!onRefresh || refreshing) return;
    onRefresh();
  };
}

export function useModelSelectorInnerLogic({
  models,
  currentModel,
  onSelectAsDefault,
  scopedModels = [],
  onRefresh,
  refreshing = false,
}: Pick<ModelSelectorInnerProps, "models" | "currentModel" | "onSelectAsDefault" | "scopedModels" | "onRefresh" | "refreshing">) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [scope, setScope] = useState<ModelScope>(scopedModels.length > 0 ? "scoped" : "all");

  const { list, clamped, start, end, visible, active } = computeModelList(
    models,
    scopedModels,
    currentModel,
    scope,
    query,
  );

  const handleRefresh = () => {
    if (!onRefresh || refreshing) return;
    onRefresh();
  };
  const scopeHint = buildScopeHint(scope, fg);
  const footerHints = buildFooterHints(onSelectAsDefault, onRefresh);

  return {
    query,
    setQuery,
    selected,
    setSelected,
    scope,
    setScope,
    list,
    clamped,
    start,
    end,
    visible,
    active,
    handleRefresh,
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