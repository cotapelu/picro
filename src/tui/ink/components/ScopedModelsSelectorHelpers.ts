// ScopedModelsSelector - Helper functions
// Pure logic extracted from ScopedModelsSelector.tsx

import { ModelItemInput } from "./ScopedModelsSelector.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import { getDistinctModelName } from "../core/ModelSearch.js";
import { isPrintableText } from "../core/input-chunk.js";

/** null = tất cả; mảng = danh sách tường minh. */
export type EnabledIds = string[] | null;

function buildModelId(model: ModelItemInput): string {
  return `${model.provider}/${model.id}`;
}

export function getAllIds(models: ModelItemInput[]): string[] {
  return models.map(buildModelId);
}

export function buildIdMap(models: ModelItemInput[]): Map<string, ModelItemInput> {
  return new Map(models.map((m) => [buildModelId(m), m]));
}

export function isEnabled(enabled: EnabledIds, id: string): boolean {
  return enabled === null || enabled.includes(id);
}

/** Gộp lại thành null khi danh sách đã phủ mọi mô hình. */
export function normalizeEnabled(result: string[], allIds: string[]): EnabledIds {
  return result.length === allIds.length && result.every((id) => allIds.includes(id)) ? null : result;
}

export function toggleIds(enabled: EnabledIds, allIds: string[], id: string): EnabledIds {
  if (enabled === null) return allIds.filter((modelId) => modelId !== id);
  const index = enabled.indexOf(id);
  if (index >= 0) return [...enabled.slice(0, index), ...enabled.slice(index + 1)];
  return normalizeEnabled([...enabled, id], allIds);
}

export function enableAllIds(enabled: EnabledIds, allIds: string[], targetIds?: string[]): EnabledIds {
  if (enabled === null) return null;
  const targets = targetIds ?? allIds;
  const result = [...enabled];
  for (const id of targets) if (!result.includes(id)) result.push(id);
  return normalizeEnabled(result, allIds);
}

export function clearAllIds(enabled: EnabledIds, allIds: string[], targetIds?: string[]): EnabledIds {
  if (enabled === null) return targetIds ? allIds.filter((id) => !targetIds.includes(id)) : [];
  const targets = new Set(targetIds ?? enabled);
  return enabled.filter((id) => !targets.has(id));
}

export function computeItemOrder(enabled: EnabledIds, allIds: string[]): string[] {
  if (enabled === null) return allIds;
  const enabledSet = new Set(enabled);
  return [...enabled, ...allIds.filter((id) => !enabledSet.has(id))];
}

export function filterItems(items: string[], query: string, byId: Map<string, ModelItemInput>): string[] {
  if (!query.trim()) return items;
  return fuzzyFilter(items, query, (id) => {
    const m = byId.get(id);
    return `${m?.id ?? id} ${m?.name ?? ""} ${m?.provider ?? ""}`;
  });
}

export function handleToggleItem(
  enabled: EnabledIds,
  allIds: string[],
  filtered: string[],
  clamped: number,
  update: (next: EnabledIds) => void,
): void {
  const id = filtered[clamped];
  if (id) update(toggleIds(enabled, allIds, id));
}

export function handlePersist(
  enabled: EnabledIds,
  persist: (ids: EnabledIds) => void | Promise<void>,
  setDirty: (dirty: boolean) => void,
): void {
  void persist(enabled);
  setDirty(false);
}

export function handleSelectAll(
  enabled: EnabledIds,
  allIds: string[],
  filtered: string[],
  query: string,
  update: (next: EnabledIds) => void,
): void {
  update(enableAllIds(enabled, allIds, query.trim() ? filtered : undefined));
}

export function handleClearAll(
  enabled: EnabledIds,
  allIds: string[],
  filtered: string[],
  query: string,
  update: (next: EnabledIds) => void,
): void {
  update(clearAllIds(enabled, allIds, query.trim() ? filtered : undefined));
}

export function handleToggleProvider(
  enabled: EnabledIds,
  allIds: string[],
  filtered: string[],
  clamped: number,
  byId: Map<string, ModelItemInput>,
  update: (next: EnabledIds) => void,
): void {
  const id = filtered[clamped];
  const provider = id ? byId.get(id)?.provider : undefined;
  if (!provider) return;
  const providerIds = allIds.filter((fullId) => byId.get(fullId)?.provider === provider);
  const allOn = providerIds.every((fullId) => isEnabled(enabled, fullId));
  update(allOn ? clearAllIds(enabled, allIds, providerIds) : enableAllIds(enabled, allIds, providerIds));
}

export function handleReorder(
  enabled: EnabledIds,
  filtered: string[],
  clamped: number,
  delta: number,
  update: (next: EnabledIds) => void,
  setSelected: (sel: number) => void,
): void {
  if (enabled === null) return;
  const id = filtered[clamped];
  if (!id || !isEnabled(enabled, id)) return;
  const index = enabled.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= enabled.length) return;
  const next = [...enabled];
  const a = next[index];
  const b = next[target];
  if (a !== undefined && b !== undefined) {
    next[index] = b;
    next[target] = a;
  }
  update(next);
  setSelected(Math.max(0, Math.min(clamped + delta, filtered.length - 1)));
}

export function handleNavigation(
  key: { upArrow?: boolean; downArrow?: boolean },
  filtered: string[],
  setSelected: (sel: number | ((prev: number) => number)) => void,
): void {
  if (key.upArrow) setSelected((i) => (i <= 0 ? Math.max(0, filtered.length - 1) : i - 1));
  if (key.downArrow) setSelected((i) => (i >= filtered.length - 1 ? 0 : i + 1));
}

export function handleBackspace(setQuery: (updater: string | ((prev: string) => string)) => void): void {
  setQuery((prev: string) => prev.slice(0, -1));
}

export function handlePrintableChar(data: string, key: { ctrl?: boolean }, setQuery: (updater: string | ((prev: string) => string)) => void): void {
  if (!key.ctrl && isPrintableText(data)) setQuery((prev: string) => prev + data);
}

export function getEnabledCount(enabled: EnabledIds, allIds: string[], byId: Map<string, ModelItemInput>): number {
  return enabled === null ? allIds.length : enabled.filter((id) => byId.has(id)).length;
}

export function getModelDisplayInfo(model: ModelItemInput | undefined): { label: string; nameText: string; badge: string } {
  const label = model?.id ?? "";
  const name = model ? getDistinctModelName(model) : undefined;
  const nameText = name ? ` (${name})` : "";
  const badge = ` [${model?.provider ?? "không rõ"}]`;
  return { label, nameText, badge };
}