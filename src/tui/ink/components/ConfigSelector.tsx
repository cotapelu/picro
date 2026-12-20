// ConfigSelector - bật/tắt tài nguyên package (extension/skill/prompt/theme)
// Bắt chước nguyên tắc pi-mono components/config-selector.ts:
//   - Nhóm theo origin (package/top-level) rồi scope (user/project/path)
//   - Trong mỗi nhóm: nhóm con theo loại tài nguyên, rồi từng mục
//   - Ô tìm kiếm lọc theo tên/loại/đường dẫn
//   - Space/Enter đổi trạng thái; Tab đổi phạm vi ghi (global/project)
//   - Phạm vi project: vòng tròn inherit -> load -> unload
//   - Mục kế thừa toàn cục hiện mờ
// Port sang Ink TSX, khong copy code truc iep.

import React, { useEffect, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { TextInput } from "./TextInput.js";
import { filterConfigEntries } from "../../../ui-shared/select/config-filter.js";
import { selectWindow } from "../../../ui-shared/window/select-window.js";
import {
  DEFAULT_TERMINAL_WIDTH,
  CONFIG_MAX_VISIBLE,
  CONFIG_FLASH_DURATION_MS,
} from "../../../ui-shared/constants.js";

import type {
  ConfigWriteScope,
  FlatEntry,
  ProjectOverrideState,
  ResourceGroup,
  ResourceItem,
  ResourceSubgroup,
  ResourceType,
} from "../../../ui-shared/select/config-types.js";

import { buildFlatEntries, findFirstItemIndex, type InputHandlersDeps, processInput } from "./ConfigSelectorHelpers.js";
import { EntryRenderer, Header, FlashMessage, Footer, EmptyState } from "./ConfigSelectorComponents.js";

// Re-export tương thích ngược: các import cũ từ ConfigSelector vẫn chạy.
export type {
  ConfigWriteScope,
  FlatEntry,
  ProjectOverrideState,
  ResourceGroup,
  ResourceItem,
  ResourceSubgroup,
  ResourceType,
};

export interface ConfigSelectorProps {
  groups: ResourceGroup[];
  onChange: (item: ResourceItem, newEnabled: boolean) => void;
  onClose: () => void;
  onExit?: () => void;
  /** Đổi phạm vi ghi; trả về true nếu chuyển được. */
  onSwitchMode?: () => boolean;
  projectModeAvailable?: boolean;
  writeScope?: ConfigWriteScope;
  width?: number;
}

const buildInputDeps = (
  query: string,
  firstItemIndex: number,
  clamped: number,
  filtered: FlatEntry[],
  onClose: () => void,
  onExit: (() => void) | undefined,
  onSwitchMode: (() => boolean) | undefined,
  projectModeAvailable: boolean,
  onChange: (item: ResourceItem, newEnabled: boolean) => void,
  setFlash: (msg: string) => void,
  setQuery: (q: string | ((prev: string) => string)) => void,
  setSelected: (idx: number | ((prev: number) => number)) => void,
): InputHandlersDeps => ({
  query,
  firstItemIndex,
  onClose,
  onExit,
  projectModeAvailable,
  onSwitchMode,
  setFlash,
  filtered,
  clamped,
  onChange,
  setQuery,
  setSelected,
});

const createInputHandler = (deps: InputHandlersDeps) => (
  data: string,
  key: { ctrl?: boolean; meta?: boolean; upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean; backspace?: boolean },
) => processInput(data, key, deps);

const renderEntry = (
  entry: FlatEntry,
  index: number,
  clamped: number,
  writeScope: ConfigWriteScope,
  width: number,
  theme: ReturnType<typeof getTheme>,
) => (
  <EntryRenderer
    key={entry.type === "item" ? `i-${entry.item.path}-${index}` : entry.type === "group" ? `g-${entry.group.label}-${index}` : `sg-${entry.subgroup.label}-${index}`}
    entry={entry}
    index={index}
    clamped={clamped}
    writeScope={writeScope}
    width={width}
    theme={theme}
  />
);

const renderContent = (
  filtered: FlatEntry[],
  start: number,
  visible: FlatEntry[],
  clamped: number,
  writeScope: ConfigWriteScope,
  width: number,
  theme: ReturnType<typeof getTheme>,
) => {
  if (filtered.length === 0) return <EmptyState theme={theme} />;
  return visible.map((entry, i) => renderEntry(entry, start + i, clamped, writeScope, width, theme));
};

const useSelectedEffect = (clamped: number, selected: number, setSelected: (idx: number) => void) => {
  useEffect(() => {
    if (clamped >= 0 && clamped !== selected) setSelected(clamped);
  }, [clamped, selected, setSelected]);
};

const useFlashTimer = (flash: string | undefined, setFlash: (msg: string | undefined) => void) => {
  useEffect(() => {
    if (flash === undefined || flash === "") return;
    const timer = setTimeout(() => setFlash(undefined), CONFIG_FLASH_DURATION_MS);
    return () => clearTimeout(timer);
  }, [flash, setFlash]);
};

const useInputHandler = (
  query: string,
  firstItemIndex: number,
  clamped: number,
  filtered: FlatEntry[],
  onClose: () => void,
  onExit: (() => void) | undefined,
  onSwitchMode: (() => boolean) | undefined,
  projectModeAvailable: boolean,
  onChange: (item: ResourceItem, newEnabled: boolean) => void,
  setFlash: (msg: string) => void,
  setQuery: (q: string | ((prev: string) => string)) => void,
  setSelected: (idx: number | ((prev: number) => number)) => void,
) => {
  const deps = buildInputDeps(query, firstItemIndex, clamped, filtered, onClose, onExit, onSwitchMode, projectModeAvailable, onChange, setFlash, setQuery, setSelected);
  useInput(createInputHandler(deps));
};

export const ConfigSelector: React.FC<ConfigSelectorProps> = ({
  groups,
  onChange,
  onClose,
  onExit,
  onSwitchMode,
  projectModeAvailable = true,
  writeScope = "global",
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const t = getTheme();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [flash, setFlash] = useState<string | undefined>(undefined);

  const flat = useMemo<FlatEntry[]>(() => buildFlatEntries(groups), [groups]);

  const filtered = useMemo(
    () => filterConfigEntries(flat, groups, query),
    [flat, groups, query],
  );

  const firstItemIndex = findFirstItemIndex(filtered);
  const window = selectWindow(selected, filtered.length, CONFIG_MAX_VISIBLE);
  const clamped = window.clamped;

  useSelectedEffect(clamped, selected, setSelected);

  useInputHandler(query, firstItemIndex, clamped, filtered, onClose, onExit, onSwitchMode, projectModeAvailable, onChange, setFlash, setQuery, setSelected);

  useFlashTimer(flash, setFlash);

  const { start } = window;
  const visible = filtered.slice(start, start + CONFIG_MAX_VISIBLE);

  return (
    <Box flexDirection="column" width={width}>
      <Header theme={t} writeScope={writeScope} projectModeAvailable={projectModeAvailable} />
      <TextInput value={query} placeholder="Tìm tài nguyên…" onChange={setQuery} />
      <Text> </Text>
      {renderContent(filtered, start, visible, clamped, writeScope, width, t)}
      <Footer theme={t} start={start} visible={visible} filtered={filtered} clamped={clamped} />
      <FlashMessage theme={t} flash={flash} />
    </Box>
  );
};

/** Gợi ý phím cho đầu bảng cấu hình. */
export function renderConfigHeaderHint(projectModeAvailable: boolean, writeScope: ConfigWriteScope): string {
  const switchHint = projectModeAvailable ? "Tab đổi phạm vi · " : "";
  return `${switchHint}Space bật/tắt · Esc đóng (${writeScope})`;
}