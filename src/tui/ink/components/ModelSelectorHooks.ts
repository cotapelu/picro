// ModelSelector - Custom Hooks
// Extracted from ModelSelector.tsx

import { useEffect, useState, useCallback, useRef } from "react";
import { fg } from "../theme/index.js";
import {
  ModelSelectorProps,
  computeModelList,
  buildScopeHint,
  buildFooterHints,
  ModelScope,
  ModelItem,
  ScopedModelItem,
} from "./ModelSelectorHelpers.js";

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

export function useSelectionEffect(clamped: number, selected: number, setSelected: (sel: number) => void) {
  useEffect(() => {
    if (clamped >= 0 && clamped !== selected) setSelected(clamped);
  }, [clamped, selected, setSelected]);
}

export function useRefreshHandler(onRefresh: ModelSelectorProps["onRefresh"], refreshing: boolean) {
  const refreshAbortControllerRef = useRef(new AbortController());
  return useCallback(() => {
    if (!onRefresh || refreshing) return;
    refreshAbortControllerRef.current.abort();
    refreshAbortControllerRef.current = new AbortController();
    onRefresh();
  }, [onRefresh, refreshing]);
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

  useSelectionEffect(clamped, selected, setSelected);

  const handleRefresh = useRefreshHandler(onRefresh, refreshing);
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