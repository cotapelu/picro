// SPDX-License-Identifier: Apache-2.0
/**
 * Pure entry builders for SessionManager append operations.
 * Extracted from session-manager.ts to reduce God Object size.
 * All functions are side-effect free: they build and return entry objects,
 * leaving persistence to the caller (SessionManager._appendEntry).
 */

import { generateId } from "./session-manager-helpers.js";
import type {
  CompactionEntry,
  CustomEntry,
  CustomMessageEntry,
  LabelEntry,
  ModelChangeEntry,
  SessionInfoEntry,
  SessionMessageEntry,
  ThinkingLevelChangeEntry,
} from "./session-manager-types.js";

const NOW = (): string => new Date().toISOString();

/**
 * Build a message entry.
 * Caller: SessionManager.appendMessage()
 */
export function buildMessageEntry(
  byId: { has(id: string): boolean },
  leafId: string | null,
  message: any
): SessionMessageEntry {
  return {
    type: "message",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    message,
  };
}

/**
 * Build a thinking_level_change entry.
 * Caller: SessionManager.appendThinkingLevelChange()
 */
export function buildThinkingLevelChangeEntry(
  byId: { has(id: string): boolean },
  leafId: string | null,
  thinkingLevel: string
): ThinkingLevelChangeEntry {
  return {
    type: "thinking_level_change",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    thinkingLevel,
  };
}

/**
 * Build a model_change entry.
 * Caller: SessionManager.appendModelChange()
 */
export function buildModelChangeEntry(
  byId: { has(id: string): boolean },
  leafId: string | null,
  provider: string,
  modelId: string
): ModelChangeEntry {
  return {
    type: "model_change",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    provider,
    modelId,
  };
}

/**
 * Build a compaction entry.
 * Caller: SessionManager.appendCompaction()
 */
export function buildCompactionEntry<T>(
  byId: { has(id: string): boolean },
  leafId: string | null,
  summary: string,
  firstKeptEntryId: string,
  tokensBefore: number,
  details?: T,
  fromHook?: boolean
): CompactionEntry<T> {
  return {
    type: "compaction",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    summary,
    firstKeptEntryId,
    tokensBefore,
    details,
    fromHook,
  };
}

/**
 * Build a custom entry.
 * Caller: SessionManager.appendCustomEntry()
 */
export function buildCustomEntry(
  byId: { has(id: string): boolean },
  leafId: string | null,
  customType: string,
  data?: unknown
): CustomEntry {
  return {
    type: "custom",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    customType,
    data,
  };
}

/**
 * Build a session_info entry.
 * Caller: SessionManager.appendSessionInfo()
 */
export function buildSessionInfoEntry(
  byId: { has(id: string): boolean },
  leafId: string | null,
  name: string
): SessionInfoEntry {
  return {
    type: "session_info",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    name: name.trim(),
  };
}

/**
 * Build a custom_message entry.
 * Caller: SessionManager.appendCustomMessageEntry()
 */
export function buildCustomMessageEntry<T>(
  byId: { has(id: string): boolean },
  leafId: string | null,
  customType: string,
  content: string | any[],
  display: boolean,
  details?: T
): CustomMessageEntry<T> {
  return {
    type: "custom_message",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    customType,
    content,
    display,
    details,
  };
}

/**
 * Build a label entry. Throws if targetId not in byId.
 * Caller: SessionManager.appendLabelChange()
 */
export function buildLabelEntry(
  byId: { has(id: string): boolean },
  leafId: string | null,
  targetId: string,
  label: string | undefined
): LabelEntry {
  if (!byId.has(targetId)) {
    throw new Error(`Entry ${targetId} not found`);
  }
  return {
    type: "label",
    id: generateId(byId),
    parentId: leafId,
    timestamp: NOW(),
    targetId,
    label,
  };
}
