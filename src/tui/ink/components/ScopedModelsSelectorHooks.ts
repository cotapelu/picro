// ScopedModelsSelector - Custom Hooks
// Extracted from ScopedModelsSelector.tsx

import { useMemo, useState } from "react";
import { ModelsConfig, ModelsCallbacks, ModelItemInput } from "./ScopedModelsSelector.js";
import { SCOPED_MODELS_MAX_VISIBLE } from "../../../ui-shared/constants.js";
import {
  getAllIds,
  buildIdMap,
  computeItemOrder,
  filterItems,
  type EnabledIds,
} from "./ScopedModelsSelectorHelpers.js";
import { selectWindow } from "../../../ui-shared/window/select-window.js";

function createSelectorState(config: ModelsConfig) {
  const allIds = getAllIds(config.allModels);
  const byId = buildIdMap(config.allModels);
  return { allIds, byId };
}

function computeFilteredItems(enabled: EnabledIds, allIds: string[], query: string, byId: Map<string, ModelItemInput>) {
  const items = computeItemOrder(enabled, allIds);
  return filterItems(items, query, byId);
}

function computeVisibleItems(
  selected: number,
  filtered: string[],
  maxVisible: number,
) {
  const window = selectWindow(selected, filtered.length, maxVisible);
  const clamped = window.clamped;
  const { start } = window;
  const visible = filtered.slice(start, start + maxVisible);
  return { clamped, start, visible };
}

interface UseScopedModelsSelectorReturn {
  query: string;
  setQuery: (updater: string | ((prev: string) => string)) => void;
  enabled: EnabledIds;
  isDirty: boolean;
  allIds: string[];
  byId: Map<string, ModelItemInput>;
  filtered: string[];
  clamped: number;
  start: number;
  visible: string[];
  update: (next: EnabledIds) => void;
}

export function useScopedModelsSelector(
  config: ModelsConfig,
  callbacks: ModelsCallbacks,
): UseScopedModelsSelectorReturn {
  const [query, setQuery] = useState("");
  const [enabled, setEnabled] = useState<EnabledIds>(config.enabledModelIds);
  const [isDirty, setDirty] = useState(false);

  const { allIds, byId } = useMemo(() => createSelectorState(config), [config.allModels]);

  const filtered = useMemo(
    () => computeFilteredItems(enabled, allIds, query, byId),
    [enabled, allIds, query, byId],
  );

  const { clamped, start, visible } = computeVisibleItems(0, filtered, SCOPED_MODELS_MAX_VISIBLE);

  const update = (next: EnabledIds) => {
    setEnabled(next);
    setDirty(true);
    void callbacks.onChange(next);
  };

  return {
    query,
    setQuery,
    enabled,
    isDirty,
    allIds,
    byId,
    filtered,
    clamped,
    start,
    visible,
    update,
  };
}