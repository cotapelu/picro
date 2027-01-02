// ConfigSelector - Pure helper functions (no React)

import {
  CONFIG_PAGE_JUMP,
  CONFIG_PATH_TRUNCATE_THRESHOLD,
  CONFIG_PATH_TRUNCATE_KEEP,
} from "../../../ui-shared/constants.js";

import type {
  FlatEntry,
  ResourceGroup,
  ResourceItem,
  ResourceSubgroup,
} from "../../../ui-shared/select/config-types.js";

import { matchesKey } from "../core/Keys.js";
import { isPrintableText } from "../core/input-chunk.js";

export const TYPE_LABELS: Record<string, string> = {
  extensions: "Extension",
  skills: "Skill",
  prompts: "Prompt",
  themes: "Chủ đề",
};

// Type guards for FlatEntry
export const isGroupEntry = (entry: FlatEntry): entry is { type: "group"; group: ResourceGroup } => entry.type === "group";

export const isSubgroupEntry = (entry: FlatEntry): entry is { type: "subgroup"; subgroup: ResourceSubgroup; group: ResourceGroup } => entry.type === "subgroup";

export const isItemEntry = (entry: FlatEntry): entry is { type: "item"; item: ResourceItem } => entry.type === "item";

const pushSubgroupEntries = (entries: FlatEntry[], subgroup: ResourceSubgroup, group: ResourceGroup): void => {
  entries.push({ type: "subgroup", subgroup, group });
  for (const item of subgroup.items) entries.push({ type: "item", item });
};

export const buildFlatEntries = (groups: ResourceGroup[]): FlatEntry[] => {
  const entries: FlatEntry[] = [];
  for (const group of groups) {
    entries.push({ type: "group", group });
    for (const subgroup of group.subgroups) pushSubgroupEntries(entries, subgroup, group);
  }
  return entries;
};

export const findFirstItemIndex = (filtered: FlatEntry[]): number =>
  Math.max(0, filtered.findIndex((e) => e.type === "item"));

export const findNextItem = (filtered: FlatEntry[], from: number, direction: 1 | -1): number => {
  let idx = from + direction;
  while (idx >= 0 && idx < filtered.length) {
    const entry = filtered[idx];
    if (entry === undefined) break;
    if (entry.type === "item") return idx;
    idx += direction;
  }
  return from;
};

export const truncatePath = (path: string): string =>
  path.length > CONFIG_PATH_TRUNCATE_THRESHOLD ? `…${path.slice(-CONFIG_PATH_TRUNCATE_KEEP)}` : path;

export const isPrintableChar = (data: string, key: { ctrl?: boolean; meta?: boolean }): boolean =>
  key.ctrl !== true && key.meta !== true && isPrintableText(data);

// ============================================================================
// Input handlers (pure functions)
// ============================================================================

export interface InputHandlersDeps {
  query: string;
  firstItemIndex: number;
  onClose: () => void;
  onExit: (() => void) | undefined;
  projectModeAvailable: boolean;
  onSwitchMode: (() => boolean) | undefined;
  setFlash: (msg: string) => void;
  filtered: FlatEntry[];
  clamped: number;
  onChange: (item: ResourceItem, newEnabled: boolean) => void;
  setQuery: (q: string | ((prev: string) => string)) => void;
  setSelected: (idx: number | ((prev: number) => number)) => void;
}

export const handleEscapeKey = (
  matches: boolean,
  deps: InputHandlersDeps,
): boolean => {
  if (!matches) return false;
  if (deps.query) {
    deps.setQuery("");
    deps.setSelected(deps.firstItemIndex);
    return true;
  }
  deps.onClose();
  return true;
};

export const handleCtrlCKey = (matches: boolean, onExit: (() => void) | undefined): boolean => {
  if (!matches) return false;
  onExit?.();
  return true;
};

export const handleTabKey = (
  matches: boolean,
  deps: Pick<InputHandlersDeps, "projectModeAvailable" | "onSwitchMode" | "setFlash">,
): boolean => {
  if (!matches) return false;
  if (deps.projectModeAvailable && deps.onSwitchMode) {
    deps.onSwitchMode();
    deps.setFlash("Đã đổi phạm vi ghi");
    return true;
  }
  return false;
};

export const handleNavigationKeys = (
  key: { upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean },
  filtered: FlatEntry[],
  setSelected: (idx: number | ((prev: number) => number)) => void,
): boolean => {
  if (key.upArrow === true) {
    setSelected((i) => findNextItem(filtered, i, -1));
    return true;
  }
  if (key.downArrow === true) {
    setSelected((i) => findNextItem(filtered, i, 1));
    return true;
  }
  if (key.pageUp === true) {
    setSelected((i) => Math.max(0, i - CONFIG_PAGE_JUMP));
    return true;
  }
  if (key.pageDown === true) {
    setSelected((i) => Math.min(filtered.length - 1, i + CONFIG_PAGE_JUMP));
    return true;
  }
  return false;
};

export const handleToggleKey = (
  data: string,
  clamped: number,
  filtered: FlatEntry[],
  onChange: (item: ResourceItem, newEnabled: boolean) => void,
  setFlash: (msg: string) => void,
): boolean => {
  if (data === " ") {
    const entry = filtered[clamped];
    if (entry?.type === "item") {
      onChange(entry.item, !entry.item.enabled);
      setFlash(`${entry.item.displayName} ${entry.item.enabled ? "tắt" : "bật"}`);
      return true;
    }
  }
  return false;
};

export const handleBackspaceKey = (
  key: { backspace?: boolean },
  setQuery: (q: string | ((prev: string) => string)) => void,
): boolean => {
  if (key.backspace === true) {
    setQuery((q) => q.slice(0, -1));
    return true;
  }
  return false;
};

export const handlePrintableKey = (
  data: string,
  key: { ctrl?: boolean; meta?: boolean },
  setQuery: (q: string | ((prev: string) => string)) => void,
  setSelected: (idx: number | ((prev: number) => number)) => void,
): boolean => {
  if (isPrintableChar(data, key)) {
    setQuery((q) => q + data);
    setSelected(0);
    return true;
  }
  return false;
};

export const processInput = (
  data: string,
  key: { ctrl?: boolean; meta?: boolean; upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean; backspace?: boolean },
  deps: InputHandlersDeps,
): void => {
  if (handleEscapeKey(matchesKey(data, "escape"), deps)) return;
  if (handleCtrlCKey(matchesKey(data, "ctrl+c"), deps.onExit)) return;
  if (handleTabKey(matchesKey(data, "tab"), deps)) return;
  if (handleNavigationKeys(key, deps.filtered, deps.setSelected)) return;
  if (handleToggleKey(data, deps.clamped, deps.filtered, deps.onChange, deps.setFlash)) return;
  if (handleBackspaceKey(key, deps.setQuery)) return;
  handlePrintableKey(data, key, deps.setQuery, deps.setSelected);
};