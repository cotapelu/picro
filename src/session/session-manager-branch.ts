// SPDX-License-Identifier: Apache-2.0
/**
 * Pure branch & tree helpers for SessionManager.
 * Extracted from session-manager.ts to reduce God Object size.
 * All functions are side-effect free and operate on in-memory state only.
 */

import { generateId } from "./session-manager-helpers.js";
import type {
  BranchSummaryEntry,
  CompactionEntry,
  SessionEntry,
  SessionTreeNode,
} from "./session-manager-types.js";

/**
 * Build a session entry tree from flat entries, grouped by parentId.
 * Children sorted by timestamp ascending.
 */
export function buildTree(
  entries: SessionEntry[],
  labelsById: ReadonlyMap<string, string>,
  labelTimestampsById: ReadonlyMap<string, string>
): SessionTreeNode[] {
  const nodeMap = new Map<string, SessionTreeNode>();
  const roots: SessionTreeNode[] = [];

  for (const entry of entries) {
    const label = labelsById.get(entry.id);
    const labelTimestamp = labelTimestampsById.get(entry.id);
    nodeMap.set(entry.id, { entry, children: [], label, labelTimestamp });
  }

  for (const entry of entries) {
    const node = nodeMap.get(entry.id);
    if (node === undefined) continue;
    if (entry.parentId === null || entry.parentId === entry.id) {
      roots.push(node);
    } else {
      const parent = nodeMap.get(entry.parentId);
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }
  }

  // Sort children by timestamp
  const stack: SessionTreeNode[] = [...roots];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) break;
    node.children.sort(
      (a, b) =>
        new Date(a.entry.timestamp).getTime() -
        new Date(b.entry.timestamp).getTime()
    );
    stack.push(...node.children);
  }

  return roots;
}

/**
 * Walk from a starting entry up to the root via parentId chain.
 * Returns path from root to leaf (oldest → newest).
 */
export function walkBranch(
  fromId: string | null,
  byId: ReadonlyMap<string, SessionEntry>,
  leafId: string | null
): SessionEntry[] {
  const path: SessionEntry[] = [];
  const startId = fromId ?? leafId;
  let current = startId ? byId.get(startId) : undefined;
  while (current) {
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

/**
 * Find the latest compaction entry in a branch (scanning from newest to oldest).
 */
export function findLatestCompactionEntry(
  branch: SessionEntry[]
): CompactionEntry | null {
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry === undefined) continue;
    if (entry.type === "compaction") {
      return entry as CompactionEntry;
    }
  }
  return null;
}

/**
 * Build a branch_summary entry (id generated, parentId = branchFromId).
 * Caller is responsible for appending to fileEntries and persisting.
 */
export function createBranchSummaryEntry(
  branchFromId: string | null,
  byId: ReadonlyMap<string, SessionEntry>,
  summary: string,
  details?: unknown,
  fromHook?: boolean
): BranchSummaryEntry {
  return {
    type: "branch_summary",
    id: generateId(byId),
    parentId: branchFromId,
    timestamp: new Date().toISOString(),
    fromId: branchFromId ?? "root",
    summary,
    details,
    fromHook,
  };
}
