// SPDX-License-Identifier: Apache-2.0
/**
 * Settings deep-merge + migration + scoped content merge
 * (tách từ settings-manager.ts — Iteration 92). Pure functions, không I/O.
 */
import type { Settings } from './settings-types.js';

// ============================================================================
// Deep Merge
// ============================================================================

export function deepMergeSettings(base: Settings, overrides: Settings): Settings {
  const result: Settings = { ...base };

  for (const key of Object.keys(overrides) as (keyof Settings)[]) {
    const overrideValue = overrides[key];
    const baseValue = base[key];

    if (overrideValue === undefined) {
      continue;
    }

    if (
      typeof overrideValue === "object" &&
      overrideValue !== null &&
      !Array.isArray(overrideValue) &&
      typeof baseValue === "object" &&
      baseValue !== null &&
      !Array.isArray(baseValue)
    ) {
      (result as Record<string, unknown>)[key] = { ...baseValue, ...overrideValue };
    } else {
      (result as Record<string, unknown>)[key] = overrideValue;
    }
  }

  return result;
}

/** Migrating legacy field shapes in-place (queueMode→steeringMode, websockets→transport). */
export function migrateSettings(settings: Record<string, unknown>): Settings {
  // Migrate queueMode -> steeringMode
  if ("queueMode" in settings && !("steeringMode" in settings)) {
    settings['steeringMode'] = settings['queueMode'];
    delete settings['queueMode'];
  }

  // Migrate legacy websockets boolean -> transport enum
  if (!("transport" in settings) && typeof settings['websockets'] === "boolean") {
    settings['transport'] = settings['websockets'] ? "websocket" : "sse";
    delete settings['websockets'];
  }

  return settings;
}

/**
 * Hợp nhất nội dung file settings hiện tại (JSON text | undefined) với các field
 * đã modified trong phiên này — pure, trả JSON text mới cho withLock ghi xuống.
 * Nested field chỉ merge các nested key đã modified (giữ field khác trong file).
 */
export function mergeScopedSettingsContent(
  current: string | undefined,
  snapshotSettings: Settings,
  modifiedFields: ReadonlySet<keyof Settings>,
  modifiedNestedFields: ReadonlyMap<keyof Settings, Set<string>>,
): string {
  const currentFileSettings = current
    ? migrateSettings(JSON.parse(current) as Record<string, unknown>)
    : {};
  const mergedSettings: Settings = { ...currentFileSettings };

  for (const field of modifiedFields) {
    const value = snapshotSettings[field];
    if (modifiedNestedFields.has(field) && typeof value === "object" && value !== null) {
      const nestedModified = modifiedNestedFields.get(field) ?? new Set<string>();
      const baseNested = (currentFileSettings[field] as Record<string, unknown>) ?? {};
      const inMemoryNested = value as Record<string, unknown>;
      const mergedNested = { ...baseNested };
      for (const nestedKey of nestedModified) {
        mergedNested[nestedKey] = inMemoryNested[nestedKey];
      }
      (mergedSettings as Record<string, unknown>)[field] = mergedNested;
    } else {
      (mergedSettings as Record<string, unknown>)[field] = value;
    }
  }

  return JSON.stringify(mergedSettings, null, 2);
}