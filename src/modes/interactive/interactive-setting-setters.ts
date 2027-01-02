// SPDX-License-Identifier: Apache-2.0

/**
 * interactive-setting-setters.ts — bảng ánh xạ id → setter cho updateSetting().
 *
 * Extract từ interactive-controller-base.ts (iteration 132 slice 7a): bảng
 * setters + 2 constant default đi theo, updateSetting() trong Base chỉ còn
 * orchestration (~13 dòng). Bodies verbatim — hành vi không đổi.
 */

import type { SettingsManager } from '../../runtime/settings-manager.js';
import { isThinkingLevel, isQueueMode, isDoubleEscapeAction, isTransport } from '../../runtime/settings-value-guards.js';

const DEFAULT_AUTOCOMPLETE_MAX_VISIBLE = 8;
const DEFAULT_IMAGE_WIDTH_CELLS = 60;

export interface SettingUpdateDeps {
  settings: SettingsManager | undefined;
  applyTheme: (name: string) => void | Promise<void>;
}

/**
 * Áp một cài đặt từ bảng /settings (pi-mono SettingsList onChange).
 *
 * Bảng hiển thị nhiều chục mục nên cần bảng ánh xạ: mỗi id -> setter của
 * SettingsManager + kiểu giá trị (bool/number/enum). Bản cũ chỉ có theme và
 * thinking level nên mọi hàng khác báo "chưa hỗ trợ".
 *
 * Trả về false nếu id không có trong bảng (gọi tự hiện toast "chưa hỗ trợ").
 */
export function applySettingUpdate(id: string, value: string, deps: SettingUpdateDeps): boolean {
  const settings = deps.settings;
  const on = value === 'bật' || value === 'true' || value === 'on';

  const setters: Record<string, () => void> = {
    theme: () => {
      settings?.setTheme?.(value);
      void deps.applyTheme(value);
    },
    defaultThinkingLevel: () => {
      if (isThinkingLevel(value)) settings?.setDefaultThinkingLevel?.(value);
    },
    hideThinkingBlock: () => settings?.setHideThinkingBlock?.(on),
    defaultProvider: () => settings?.setDefaultProvider?.(value),
    defaultModel: () => settings?.setDefaultModel?.(value),
    steeringMode: () => {
      if (isQueueMode(value)) settings?.setSteeringMode?.(value);
    },
    followUpMode: () => {
      if (isQueueMode(value)) settings?.setFollowUpMode?.(value);
    },
    compactionEnabled: () => settings?.setCompactionEnabled?.(on),
    compactionSummarize: () => settings?.setCompactionSummarize?.(on),
    retryEnabled: () => settings?.setRetryEnabled?.(on),
    showImages: () => settings?.setShowImages?.(on),
    showTerminalProgress: () => settings?.setShowTerminalProgress?.(on),
    quietStartup: () => settings?.setQuietStartup?.(on),
    doubleEscapeAction: () => {
      if (isDoubleEscapeAction(value)) settings?.setDoubleEscapeAction?.(value);
    },
    editorPaddingX: () => settings?.setEditorPaddingX?.(Number.parseInt(value, 10) || 1),
    autocompleteMaxVisible: () => settings?.setAutocompleteMaxVisible?.(Number.parseInt(value, 10) || DEFAULT_AUTOCOMPLETE_MAX_VISIBLE),
    autocompleteProvider: () => settings?.setAutocompleteProvider?.(value),
    shellPath: () => settings?.setShellPath?.(value),
    shellCommandPrefix: () => settings?.setShellCommandPrefix?.(value),
    enableSkillCommands: () => settings?.setEnableSkillCommands?.(on),
    transport: () => {
      if (isTransport(value)) settings?.setTransport?.(value);
    },
    imageWidthCells: () => settings?.setImageWidthCells?.(Number.parseInt(value, 10) || DEFAULT_IMAGE_WIDTH_CELLS),
    clearOnShrink: () => settings?.setClearOnShrink?.(on),
    showHardwareCursor: () => settings?.setShowHardwareCursor?.(on),
  };

  const apply = setters[id];
  if (!apply) return false;
  apply();
  return true;
}