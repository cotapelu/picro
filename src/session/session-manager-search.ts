// SPDX-License-Identifier: Apache-2.0
/**
 * Pure search & filtering helpers for SessionManager.
 * Extracted from session-manager.ts to reduce God Object size.
 * All functions are side-effect free and operate on in-memory state only.
 */

import type {
  FileEntry,
  SessionEntry,
  SessionMessageEntry,
} from "./session-manager-types.js";

/**
 * Find entries whose label contains the given substring (case-sensitive).
 */
export function findByLabel(
  labelsById: ReadonlyMap<string, string>,
  byId: ReadonlyMap<string, SessionEntry>,
  label: string
): SessionEntry[] {
  const result: SessionEntry[] = [];
  for (const [entryId, entryLabel] of labelsById) {
    if (entryLabel.includes(label)) {
      const entry = byId.get(entryId);
      if (entry) result.push(entry);
    }
  }
  return result;
}

/**
 * Find entries whose type is in the given list.
 */
export function findByTypes(
  fileEntries: readonly FileEntry[],
  types: readonly string[]
): SessionEntry[] {
  return fileEntries.filter(
    (e): e is SessionEntry => types.includes(e.type) && e.type !== "session"
  );
}

/**
 * Search message content case-insensitively.
 */
export function searchMessages(
  fileEntries: readonly FileEntry[],
  query: string
): SessionMessageEntry[] {
  const lowerQ = query.toLowerCase();
  return fileEntries.filter((e): e is SessionMessageEntry => {
    if (e.type !== "message") return false;
    const content = JSON.stringify(e.message).toLowerCase();
    return content.includes(lowerQ);
  });
}
