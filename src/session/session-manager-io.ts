// SPDX-License-Identifier: Apache-2.0
/**
 * Pure I/O helpers for session file persistence.
 * Extracted from session-manager.ts to reduce God Object size.
 * All functions are side-effectful only via node:fs writes (no business logic).
 */

import { existsSync, unlinkSync, writeFileSync, renameSync } from "node:fs";
import type { FileEntry } from "./session-manager-types.js";

/**
 * Atomic full-file write: write a temp file in the same directory, then
 * rename(2) over the target. A plain writeFileSync truncates first — a crash
 * (or a second process rewriting the same session file) mid-write destroyed
 * the whole session. rename is atomic on POSIX and Windows.
 */
export function atomicWriteJsonl(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, file);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    throw err;
  }
}

/**
 * Serialize all session entries to JSONL content (one JSON per line).
 */
export function serializeJsonl(entries: readonly FileEntry[]): string {
  return `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;
}

/**
 * Rewrite a session JSONL file atomically from current in-memory entries.
 * Returns the written content.
 */
export function rewriteJsonlFile(
  file: string,
  entries: readonly FileEntry[]
): string {
  const content = serializeJsonl(entries);
  atomicWriteJsonl(file, content);
  return content;
}
