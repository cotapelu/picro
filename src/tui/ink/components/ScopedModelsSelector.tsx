// ScopedModelsSelector - bật/tắt và sắp xếp mô hình cho Ctrl+P
// Bắt chước nguyên tắc pi-mono components/scoped-models-selector.ts:
//   - enabledIds: null = tất cả; mảng = danh sách tường minh có thứ tự
//   - Toggle/enableAll/clearAll/toggleProvider/reorder theo từng provider
//   - Thay đổi chỉ áp cho phiên tới khi Ctrl+S lưu vào settings
//   - Lọc mờ theo id/tên/provider
// Port sang Ink TSX, không copy code trực tiếp.

import React from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { TextInput } from "./TextInput.js";
import { matchesKey } from "../core/Keys.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";
import {
  handleToggleItem,
  handlePersist,
  handleSelectAll,
  handleClearAll,
  handleToggleProvider,
  handleReorder,
  handleNavigation,
  handleBackspace,
  handlePrintableChar,
  type EnabledIds,
} from "./ScopedModelsSelectorHelpers.js";
import { VisibleItem, EmptyState, PaginationInfo, Footer, Header } from "./ScopedModelsSelectorComponents.js";
import { useScopedModelsSelector } from "./ScopedModelsSelectorHooks.js";

export interface ModelItemInput {
  id: string;
  provider: string;
  name?: string;
}

export interface ModelsConfig {
  allModels: ModelItemInput[];
  /** null = tất cả đang bật. */
  enabledModelIds: EnabledIds;
  refreshStatus?: string;
}

export interface ModelsCallbacks {
  onChange: (enabledModelIds: string[] | null) => void | Promise<void>;
  onPersist: (enabledModelIds: string[] | null) => void | Promise<void>;
  onCancel: () => void;
}

interface ScopedModelsSelectorProps {
  config: ModelsConfig;
  callbacks: ModelsCallbacks;
  width?: number;
}

function isEscapeKey(data: string): boolean {
  return matchesKey(data, "escape");
}

function isEnterKey(key: { return?: boolean }): boolean {
  return key.return === true;
}

function isCtrlS(key: { ctrl?: boolean }, data: string): boolean {
  return key.ctrl === true && data === "s";
}

function isCtrlA(key: { ctrl?: boolean }, data: string): boolean {
  return key.ctrl === true && data === "a";
}

function isCtrlX(key: { ctrl?: boolean }, data: string): boolean {
  return key.ctrl === true && data === "x";
}

function isCtrlB(key: { ctrl?: boolean }, data: string): boolean {
  return key.ctrl === true && data === "b";
}

function isCtrlLeftBracket(key: { ctrl?: boolean }, data: string): boolean {
  return key.ctrl === true && data === "[";
}

function isCtrlRightBracket(key: { ctrl?: boolean }, data: string): boolean {
  return key.ctrl === true && data === "]";
}

function handleSpecialKeys(
  data: string,
  key: { ctrl?: boolean; return?: boolean },
  enabled: EnabledIds,
  allIds: string[],
  filtered: string[],
  clamped: number,
  query: string,
  byId: Map<string, ModelItemInput>,
  update: (next: EnabledIds) => void,
  setDirty: (dirty: boolean) => void,
  persist: (ids: EnabledIds) => void | Promise<void>,
  onCancel: () => void,
): boolean {
  if (isEscapeKey(data)) {
    onCancel();
    return true;
  }
  if (isEnterKey(key)) {
    handleToggleItem(enabled, allIds, filtered, clamped, update);
    return true;
  }
  if (isCtrlS(key, data)) {
    handlePersist(enabled, persist, setDirty);
    return true;
  }
  if (isCtrlA(key, data)) {
    handleSelectAll(enabled, allIds, filtered, query, update);
    return true;
  }
  if (isCtrlX(key, data)) {
    handleClearAll(enabled, allIds, filtered, query, update);
    return true;
  }
  if (isCtrlB(key, data)) {
    handleToggleProvider(enabled, allIds, filtered, clamped, byId, update);
    return true;
  }
  return false;
}

function handleReorderKeys(
  key: { ctrl?: boolean },
  data: string,
  enabled: EnabledIds,
  filtered: string[],
  clamped: number,
  update: (next: EnabledIds) => void,
  setSelected: (sel: number) => void,
): boolean {
  if (isCtrlLeftBracket(key, data)) {
    handleReorder(enabled, filtered, clamped, -1, update, setSelected);
    return true;
  }
  if (isCtrlRightBracket(key, data)) {
    handleReorder(enabled, filtered, clamped, 1, update, setSelected);
    return true;
  }
  return false;
}

function handleNavigationKeys(
  key: { upArrow?: boolean; downArrow?: boolean },
  filtered: string[],
  setSelected: (sel: number | ((prev: number) => number)) => void,
): void {
  handleNavigation(key, filtered, setSelected);
}

function handleTextInput(
  data: string,
  key: { ctrl?: boolean },
  setQuery: (updater: string | ((prev: string) => string)) => void,
): void {
  handleBackspace(setQuery);
  handlePrintableChar(data, key, setQuery);
}

function setupInputHandler(
  enabled: EnabledIds,
  allIds: string[],
  filtered: string[],
  clamped: number,
  query: string,
  byId: Map<string, ModelItemInput>,
  update: (next: EnabledIds) => void,
  persist: (ids: EnabledIds) => void | Promise<void>,
  onCancel: () => void,
  _setSelected: (sel: number | ((prev: number) => number)) => void,
  setQuery: (updater: string | ((prev: string) => string)) => void,
) {
  return (data: string, key: { ctrl?: boolean; return?: boolean; upArrow?: boolean; downArrow?: boolean }) => {
    if (handleSpecialKeys(data, key, enabled, allIds, filtered, clamped, query, byId, update, (_dirty: boolean) => { /* no-op: dirty tracking không được dùng tại call-site này */ }, persist, onCancel)) return;
    if (handleReorderKeys(key, data, enabled, filtered, clamped, update, _setSelected)) return;
    handleNavigationKeys(key, filtered, _setSelected);
    handleTextInput(data, key, setQuery);
  };
}

function renderItemList(
  visible: string[],
  start: number,
  clamped: number,
  byId: Map<string, ModelItemInput>,
  enabled: EnabledIds,
  theme: ReturnType<typeof getTheme>,
) {
  if (visible.length === 0) return <EmptyState theme={theme} />;
  return visible.map((id, offset) => {
    const index = start + offset;
    const isSelected = index === clamped;
    const model = byId.get(id);
    const on = enabled === null || enabled.includes(id);
    return <VisibleItem key={id} id={id} isSelected={isSelected} model={model} on={on} />;
  });
}

function renderPaginationInfo(
  start: number,
  visible: string[],
  filtered: string[],
  clamped: number,
  theme: ReturnType<typeof getTheme>,
) {
  if (start > 0 || visible.length < filtered.length) return <PaginationInfo clamped={clamped} filteredLength={filtered.length} theme={theme} />;
  return null;
}

export const ScopedModelsSelector: React.FC<ScopedModelsSelectorProps> = ({
  config,
  callbacks,
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const t = getTheme();
  const {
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
  } = useScopedModelsSelector(config, callbacks);

  const handleInput = setupInputHandler(
    enabled,
    allIds,
    filtered,
    clamped,
    query,
    byId,
    update,
    callbacks.onPersist,
    callbacks.onCancel,
    () => { /* setSelected is handled in hook */ },
    setQuery,
  );

  useInput(handleInput);

  return (
    <Box flexDirection="column" width={width}>
      <Header theme={t} />
      <TextInput value={query} placeholder="Tìm mô hình…" onChange={setQuery} />
      <Text> </Text>
      {renderItemList(visible, start, clamped, byId, enabled, t)}
      {renderPaginationInfo(start, visible, filtered, clamped, t)}
      <Text> </Text>
      <Footer isDirty={isDirty} enabled={enabled} allIds={allIds} theme={t} />
      <DynamicBorder />
    </Box>
  );
};

import { DynamicBorder } from "./DynamicBorder.js";