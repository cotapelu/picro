// SPDX-License-Identifier: Apache-2.0
/**
 * Pure helpers & utilities for session management.
 * Extracted from session-manager.ts to reduce God Object size.
 * All functions here are side-effect free except I/O utilities (fs).
 *
 * NOTE: eslint-disable no-unused-vars because exported helpers are consumed
 * cross-file (session-manager.ts + tests) — eslint single-file analysis
 * cannot detect this usage.
 */
/* eslint-disable @typescript-eslint/no-unused-vars, max-lines, max-lines-per-function, complexity, max-depth, max-statements, no-magic-numbers, @typescript-eslint/no-explicit-any */

import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getAgentDir } from "../config.js";
import type {
  SessionEntry,
  FileEntry,
  SessionHeader,
  SessionInfo,
  SessionContext,
  CompactionEntry,
} from "./session-manager-types.js";

// ============================================================================
// Constants
// ============================================================================

export const CURRENT_SESSION_VERSION = 3;

export const MAX_GENERATE_ID_ATTEMPTS = 100;
export const FIRST_MESSAGE_MAX_LENGTH = 200;
export const FILE_HEADER_BUFFER_SIZE = 512;

// ============================================================================
// ID generation
// ============================================================================

export function createSessionId(): string {
  return randomUUID();
}

export function generateId(byId: { has(id: string): boolean }): string {
  for (let i = 0; i < MAX_GENERATE_ID_ATTEMPTS; i++) {
    const id = randomUUID().slice(0, 8);
    if (!byId.has(id)) return id;
  }
  return randomUUID();
}

// ============================================================================
// Migrations
// ============================================================================

function migrateV1ToV2(entries: FileEntry[]): void {
  const ids = new Set<string>();
  let prevId: string | null = null;

  for (const entry of entries) {
    if (entry.type === "session") {
      (entry as any).version = 2;
      continue;
    }

    (entry as any).id = generateId({ has: (id: string) => ids.has(id) });
    (entry as any).parentId = prevId;
    prevId = (entry as any).id;

    if (entry.type === "compaction") {
      const comp = entry as CompactionEntry & { firstKeptEntryIndex?: number };
      if (typeof comp.firstKeptEntryIndex === "number") {
        const targetEntry = entries[comp.firstKeptEntryIndex];
        if (targetEntry && targetEntry.type !== "session") {
          comp.firstKeptEntryId = (targetEntry as any).id;
        }
        delete (comp as any).firstKeptEntryIndex;
      }
    }
  }
}

function migrateV2ToV3(entries: FileEntry[]): void {
  for (const entry of entries) {
    if (entry.type === "session") {
      (entry as any).version = 3;
      continue;
    }

    if (entry.type === "message") {
      const msgEntry = entry as SessionEntry & { message: any };
      if (msgEntry.message && msgEntry.message.role === "hookMessage") {
        msgEntry.message.role = "custom";
      }
    }
  }
}

export function migrateToCurrentVersion(entries: FileEntry[]): boolean {
  const header = entries.find((e) => e.type === "session");
  const version = header?.version ?? 1;

  if (version >= CURRENT_SESSION_VERSION) return false;

  if (version < 2) migrateV1ToV2(entries);
  if (version < 3) migrateV2ToV3(entries);

  return true;
}

// ============================================================================
// Parsing & loading
// ============================================================================

export function parseSessionEntries(content: string): FileEntry[] {
  const entries: FileEntry[] = [];
  const lines = content.trim().split("\n");
  let skipped = 0;

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as FileEntry;
      entries.push(entry);
    } catch {
      // Skip malformed lines
      skipped++;
    }
  }

  // Silent skipping used to hide data loss (crash mid-write, disk full): the
  // user never learned entries were dropped. Surface the count instead of
  // pretending the file is complete.
  if (skipped > 0) {
    process.stderr.write(
      `[session] Skipped ${skipped} malformed line(s) while parsing session file — ` +
      `the session may be incomplete (crash during write, or disk corruption).\n`,
    );
  }

  // Apply migrations if needed
  migrateToCurrentVersion(entries);

  return entries;
}

export function loadEntriesFromFile(filePath: string): FileEntry[] {
  if (!existsSync(filePath)) return [];

  const content = readFileSync(filePath, "utf8");
  return parseSessionEntries(content);
}

/**
 * Version của session header TRÊN ĐĨA (1 nếu thiếu hoặc không đọc được).
 * Cần thiết vì parseSessionEntries đã migrate IN-MEMORY — đọc version từ
 * entries sau khi parse luôn cho giá trị đã migrate.
 */
export function readSessionVersionOnDisk(filePath: string): number {
  try {
    const content = readFileSync(filePath, "utf8");
    const firstLine = content.trim().split("\n")[0];
    if (!firstLine) return 1;
    const header = JSON.parse(firstLine) as { version?: number };
    return typeof header.version === "number" ? header.version : 1;
  } catch {
    return 1;
  }
}

export function isValidSessionFile(filePath: string): boolean {
  try {
    const fd = openSync(filePath, "r");
    const buffer = Buffer.alloc(FILE_HEADER_BUFFER_SIZE);
    const bytesRead = readSync(fd, buffer, 0, FILE_HEADER_BUFFER_SIZE, 0);
    closeSync(fd);
    const firstLine = buffer.toString("utf8", 0, bytesRead).split("\n")[0];
    if (!firstLine) return false;
    const header = JSON.parse(firstLine);
    return header.type === "session" && typeof header.id === "string";
  } catch {
    return false;
  }
}

export function findMostRecentSession(sessionDir: string): string | null {
  try {
    const files = statSync
      ? readdirSync(sessionDir)
          .filter((f) => f.endsWith(".jsonl"))
          .map((f) => join(sessionDir, f))
          .filter(isValidSessionFile)
          .map((path) => ({ path, mtime: statSync(path).mtime }))
          .sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
      : [];

    return files[0]?.path || null;
  } catch {
    return null;
  }
}

export function getDefaultSessionDir(cwd: string, agentDir: string): string {
  const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  const sessionDir = join(agentDir, "sessions", safePath);
  if (!existsSync(sessionDir)) {
    mkdirSync(sessionDir, { recursive: true });
  }
  return sessionDir;
}

// ============================================================================
// SessionInfo building
// ============================================================================

import { convertSessionMessagesToLlm } from "./convert-to-llm.js";

/**
 * Build SessionInfo from a session file.
 * Extracts metadata, name, first message, message count.
 */
export async function buildSessionInfo(filePath: string): Promise<SessionInfo | null> {
  try {
    const content = await readFile(filePath, 'utf8');
    const mtime = await stat(filePath);
    const lines = content.trim().split('\n').filter(l => l.trim());
    const entries: FileEntry[] = [];
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line) as FileEntry);
      } catch {
        // skip malformed
      }
    }
    if (entries.length === 0) return null;

    const header = entries.find(e => e.type === 'session');
    if (!header) return null;

    const info: SessionInfo = {
      path: filePath,
      id: header.id,
      cwd: header.cwd,
      parentSessionPath: header.parentSession,
      created: new Date(header.timestamp),
      modified: mtime.mtime,
      messageCount: 0,
      firstMessage: '',
      allMessagesText: '',
    };

    // Look for SessionInfoEntry to get name
    for (const entry of entries) {
      if (entry.type === 'session_info') {
        const si = entry;
        if (si.name) {
          info.name = si.name;
          break; // use first name
        }
      }
    }

    // Extract message count and text
    let first = true;
    for (const entry of entries) {
      if (entry.type === 'message') {
        const msgEntry = entry;
        info.messageCount++;
        const msgText = JSON.stringify(msgEntry.message);
        info.allMessagesText += msgText + '\n';
        if (first) {
          const content = msgEntry.message.content;
          if (typeof content === 'string') {
            info.firstMessage = content.substring(0, FIRST_MESSAGE_MAX_LENGTH);
          } else if (Array.isArray(content) && content.length > 0) {
            // Try to extract text from first content item
            const firstItem = content[0];
            if (typeof firstItem === 'string') {
              info.firstMessage = firstItem.substring(0, FIRST_MESSAGE_MAX_LENGTH);
            } else if (firstItem && typeof firstItem === 'object' && 'text' in firstItem) {
              info.firstMessage = firstItem.text.substring(0, FIRST_MESSAGE_MAX_LENGTH);
            }
          }
          first = false;
        }
      }
    }

    return info;
  } catch (err) {
    return null;
  }
}

// ============================================================================
// Session context building
// ============================================================================

export function buildSessionContext(
  entries: SessionEntry[],
  leafId?: string | null,
  byId?: Map<string, SessionEntry>
): SessionContext {
  if (!byId) {
    byId = new Map<string, SessionEntry>();
    for (const entry of entries) {
      byId.set(entry.id, entry);
    }
  }

  let leaf: SessionEntry | undefined;
  if (leafId === null) {
    return { messages: [], thinkingLevel: "off", model: null };
  }
  if (leafId) {
    leaf = byId.get(leafId);
  }
  if (!leaf) {
    leaf = entries[entries.length - 1];
  }
  if (!leaf) {
    return { messages: [], thinkingLevel: "off", model: null };
  }

  // Walk from leaf to root
  const path: SessionEntry[] = [];
  let current: SessionEntry | undefined = leaf;
  while (current) {
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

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

  const messages: any[] = [];
  
  // Helper to append non-compaction entries to messages
  const appendMessage = (entry: SessionEntry) => {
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
  };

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
    let foundFirstKept = false;
    for (let i = 0; i < compactionIdx; i++) {
      const entry = path[i];
      if (entry.id === compaction.firstKeptEntryId) {
        foundFirstKept = true;
      }
      if (foundFirstKept) {
        appendMessage(entry);
      }
    }

    // Emit messages after compaction
    for (let i = compactionIdx + 1; i < path.length; i++) {
      appendMessage(path[i]);
    }
  } else {
    // No compaction - emit all messages in path order
    for (const entry of path) {
      appendMessage(entry);
    }
  }

  // Convert session-specific messages to LLM-compatible format
  const convertedMessages = convertSessionMessagesToLlm(messages);
  return { messages: convertedMessages, thinkingLevel, model };
}

// ============================================================================
// Session encryption (XOR-based, extracted from SessionManager)
// ============================================================================

/** Độ dài mục tiêu của mảng khóa XOR (băm mật khẩu). */
export const SESSION_KEY_TARGET_LENGTH = 32;

/** Băm mật khẩu thành mảng số dài SESSION_KEY_TARGET_LENGTH (lặp khóa nếu ngắn). */
export function hashSessionPassword(password: string): number[] {
  const key: number[] = [];
  for (let i = 0; i < password.length; i++) {
    key.push(password.charCodeAt(i));
  }
  if (key.length === 0) key.push(0);
  while (key.length < SESSION_KEY_TARGET_LENGTH) {
    key.push(...key.slice(0, Math.min(SESSION_KEY_TARGET_LENGTH - key.length, key.length)));
  }
  return key;
}

/** Mã hóa XOR text bằng password, trả về base64. */
export function encryptSessionText(text: string, password: string): string {
  const key = hashSessionPassword(password);
  const result: number[] = [];
  for (let i = 0; i < text.length; i++) {
    result.push(text.charCodeAt(i) ^ key[i % key.length]);
  }
  return Buffer.from(result).toString('base64');
}

/** Giải mã base64 XOR bằng password. */
export function decryptSessionText(encrypted: string, password: string): string {
  const key = hashSessionPassword(password);
  const buffer = Buffer.from(encrypted, 'base64');
  let result = '';
  for (let i = 0; i < buffer.length; i++) {
    result += String.fromCharCode(buffer[i] ^ key[i % key.length]);
  }
  return result;
}
