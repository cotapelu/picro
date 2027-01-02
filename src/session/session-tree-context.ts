// SPDX-License-Identifier: Apache-2.0
/**
 * Session tree traversal + context building (tách từ session-manager-helpers.ts —
 * Iteration 111, file-level max-lines). buildSessionContext re-export qua
 * session-manager-helpers.js giữ contract.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { convertSessionMessagesToLlm } from "./convert-to-llm.js";
import type {
  SessionEntry,
  SessionContext,
  CompactionEntry,
} from "./session-manager-types.js";

function buildByIdMap(entries: SessionEntry[]): Map<string, SessionEntry> {
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) {
    byId.set(entry.id, entry);
  }
  return byId;
}

function resolveLeaf(
  entries: SessionEntry[],
  byId: Map<string, SessionEntry>,
  leafId?: string | null,
): SessionEntry | undefined {
  if (leafId === null) return undefined;
  let leaf: SessionEntry | undefined;
  if (leafId) {
    leaf = byId.get(leafId);
  }
  if (!leaf) {
    leaf = entries[entries.length - 1];
  }
  return leaf;
}

function collectPath(leaf: SessionEntry, byId: Map<string, SessionEntry>): SessionEntry[] {
  const path: SessionEntry[] = [];
  let current: SessionEntry | undefined = leaf;
  while (current) {
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

interface SessionStateInfo {
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
  compaction: CompactionEntry | null;
}

function deriveSessionState(path: SessionEntry[]): SessionStateInfo {
  let thinkingLevel = "off";
  let model: { provider: string; modelId: string } | null = null;
  let compaction: CompactionEntry | null = null;

  for (const entry of path) {
    if (entry.type === "thinking_level_change") {
      thinkingLevel = entry.thinkingLevel;
    } else if (entry.type === "model_change") {
      model = {
        provider: entry.provider,
        modelId: entry.modelId,
      };
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const msg = entry.message;
      if (msg.provider && msg.model) {
        model = { provider: msg.provider, modelId: msg.model };
      }
    } else if (entry.type === "compaction") {
      compaction = entry;
    }
  }

  return { thinkingLevel, model, compaction };
}

function appendMessageToList(messages: any[], entry: SessionEntry): void {
  if (entry.type === "message") {
    messages.push(entry.message);
  } else if (entry.type === "custom_message") {
    const cme = entry;
    messages.push({
      role: "custom",
      customType: cme.customType,
      content: cme.content,
      details: cme.details,
      timestamp: cme.timestamp,
    });
  } else if (entry.type === "branch_summary") {
    const bse = entry;
    messages.push({
      role: "branchSummary",
      summary: bse.summary,
      fromId: bse.fromId,
      timestamp: bse.timestamp,
    });
  }
  // Note: compaction entries are handled separately
}

function appendKeptEntriesBeforeCompaction(
  path: SessionEntry[],
  compaction: CompactionEntry,
  compactionIdx: number,
  messages: any[],
): void {
  let foundFirstKept = false;
  for (let i = 0; i < compactionIdx; i++) {
    const entry = path[i];
    if (entry === undefined) continue;
    if (entry.id === compaction.firstKeptEntryId) {
      foundFirstKept = true;
    }
    if (foundFirstKept) {
      appendMessageToList(messages, entry);
    }
  }
}

function appendPathEntries(path: SessionEntry[], start: number, end: number, messages: any[]): void {
  for (let i = start; i < end; i++) {
    const entry = path[i];
    if (entry === undefined) continue;
    appendMessageToList(messages, entry);
  }
}

function appendPathMessages(path: SessionEntry[], compaction: CompactionEntry | null): any[] {
  const messages: any[] = [];

  if (compaction) {
    // Emit compaction summary first
    messages.push({
      role: "compactionSummary",
      summary: compaction.summary,
      tokensBefore: compaction.tokensBefore,
      timestamp: compaction.timestamp,
    });

    // Find compaction index in path
    const compactionIdx = path.findIndex((e) => e.id === compaction.id);

    // Emit kept messages before compaction (starting from firstKeptEntryId)
    appendKeptEntriesBeforeCompaction(path, compaction, compactionIdx, messages);

    // Emit messages after compaction
    appendPathEntries(path, compactionIdx + 1, path.length, messages);
  } else {
    // No compaction - emit all messages in path order
    appendPathEntries(path, 0, path.length, messages);
  }

  return messages;
}
export function buildSessionContext(
  entries: SessionEntry[],
  leafId?: string | null,
  byId?: Map<string, SessionEntry>
): SessionContext {
  const map = byId ?? buildByIdMap(entries);
  const leaf = resolveLeaf(entries, map, leafId);
  if (!leaf) {
    return { messages: [], thinkingLevel: "off", model: null };
  }

  // Walk from leaf to root
  const path = collectPath(leaf, map);
  const state = deriveSessionState(path);
  const messages = appendPathMessages(path, state.compaction);

  // Convert session-specific messages to LLM-compatible format
  const convertedMessages = convertSessionMessagesToLlm(messages);
  return { messages: convertedMessages, thinkingLevel: state.thinkingLevel, model: state.model };
}
