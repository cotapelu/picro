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
/* eslint-disable @typescript-eslint/no-unused-vars, complexity, @typescript-eslint/no-explicit-any */

import { randomUUID, randomBytes, scryptSync, createCipheriv, createDecipheriv } from "node:crypto";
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

export const CURRENT_SESSION_VERSION = 4;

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
    const id = randomUUID().slice(0, ID_SLICE_LEN);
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

/**
 * V3→V4: đổi tên role "bashExecution" → "inappExecution".
 * Lý do: "bashExecution" dễ nhầm với toolcall `bash` của LLM; role này CHỈ
 * dùng cho lệnh bash chạy trong app (!cmd / !!cmd từ ô nhập TUI).
 */
function migrateV3ToV4(entries: FileEntry[]): void {
  for (const entry of entries) {
    if (entry.type === "session") {
      (entry as any).version = 4;
      continue;
    }

    if (entry.type === "message") {
      const msgEntry = entry as SessionEntry & { message: any };
      if (msgEntry.message && msgEntry.message.role === "bashExecution") {
        msgEntry.message.role = "inappExecution";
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
  if (version < 4) migrateV3ToV4(entries);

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

const ID_SLICE_LEN = 8;
/**
 * Build SessionInfo from a session file.
 * Extracts metadata, name, first message, message count.
 */
async function readSessionFile(filePath: string): Promise<{ entries: FileEntry[]; mtime: Awaited<ReturnType<typeof stat>> } | null> {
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
    return { entries, mtime };
  } catch {
    return null;
  }
}

function buildSessionInfoFromEntries(
  entries: FileEntry[],
  filePath: string,
  mtime: Awaited<ReturnType<typeof stat>>,
): SessionInfo | null {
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

  accumulateMessageStats(entries, info);

  return info;
}

function accumulateMessageStats(entries: FileEntry[], info: SessionInfo): void {
  let first = true;
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    info.messageCount++;
    const msgText = JSON.stringify(entry.message);
    info.allMessagesText += msgText + '\n';
    if (first) {
      const content = entry.message.content;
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

export async function buildSessionInfo(filePath: string): Promise<SessionInfo | null> {
  const parsed = await readSessionFile(filePath);
  if (!parsed) return null;
  if (parsed.entries.length === 0) return null;
  return buildSessionInfoFromEntries(parsed.entries, filePath, parsed.mtime);
}

// ============================================================================
// Session context building
// ============================================================================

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
    appendMessageToList(messages, path[i]);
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
// ============================================================================
// Session encryption — XOR LEGACY (chỉ giữ để IMPORT export v1 cũ)
//
// F-22 (AUDIT.md): XOR charCode không KDF/salt là security theater — crack tức
// thì. Export mới dùng encryptSessionTextSecure (AES-256-GCM) ở section dưới.
// Các hàm trong section này KHÔNG được dùng cho export mới.
// ============================================================================

/** Độ dài mục tiêu của mảng khóa XOR (băm mật khẩu). */
export const SESSION_KEY_TARGET_LENGTH = 32;

/**
 * Băm mật khẩu thành mảng số dài SESSION_KEY_TARGET_LENGTH (lặp khóa nếu ngắn).
 * @deprecated Legacy XOR (export v1) — chỉ dùng để import dữ liệu cũ; xem F-22.
 */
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

/**
 * Mã hóa XOR text bằng password, trả về base64.
 * @deprecated Legacy XOR (export v1) — chỉ giữ để import dữ liệu cũ; dùng
 * encryptSessionTextSecure cho export mới (F-22).
 */
export function encryptSessionText(text: string, password: string): string {
  const key = hashSessionPassword(password);
  const result: number[] = [];
  for (let i = 0; i < text.length; i++) {
    result.push(text.charCodeAt(i) ^ key[i % key.length]);
  }
  return Buffer.from(result).toString('base64');
}

/**
 * Giải mã base64 XOR bằng password.
 * @deprecated Legacy XOR (export v1) — chỉ giữ để import dữ liệu cũ; dùng
 * decryptSessionTextSecure cho dữ liệu mới (F-22).
 */
export function decryptSessionText(encrypted: string, password: string): string {
  const key = hashSessionPassword(password);
  const buffer = Buffer.from(encrypted, 'base64');
  let result = '';
  for (let i = 0; i < buffer.length; i++) {
    result += String.fromCharCode(buffer[i] ^ key[i % key.length]);
  }
  return result;
}

// ============================================================================
// Session encryption — AES-256-GCM (F-22, thay XOR)
//
// Blob = salt(16) ‖ iv(12) ‖ authTag(16) ‖ ciphertext, base64. Key suy ra từ
// password qua scrypt (KDF thật, salt ngẫu nhiên mỗi lần mã hóa). Sai password
// hoặc dữ liệu hỏng → GCM auth tag fail → throw (không im lặng trả garbage
// như XOR).
// ============================================================================

const AES_SALT_BYTES = 16;
const AES_IV_BYTES = 12;
const AES_TAG_BYTES = 16;
const AES_KEY_BYTES = 32;
/** scrypt CPU/memory cost N — 2^14 (mặc định Node); ghi rõ để tránh magic number. */
const AES_SCRYPT_N = 16384;

/** Mã hóa AES-256-GCM: blob = salt‖iv‖tag‖ciphertext (base64). */
export function encryptSessionTextSecure(text: string, password: string): string {
  const salt = randomBytes(AES_SALT_BYTES);
  const iv = randomBytes(AES_IV_BYTES);
  const key = scryptSync(password, salt, AES_KEY_BYTES, { N: AES_SCRYPT_N });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const blob = Buffer.concat([salt, iv, cipher.getAuthTag(), ciphertext]);
  return blob.toString('base64');
}

/** Giải mã blob AES-256-GCM; throw nếu sai password hoặc dữ liệu hỏng. */
export function decryptSessionTextSecure(encrypted: string, password: string): string {
  const blob = Buffer.from(encrypted, 'base64');
  const headerBytes = AES_SALT_BYTES + AES_IV_BYTES + AES_TAG_BYTES;
  // `<` (không phải `<=`): ciphertext rỗng hợp lệ — blob đúng bằng header.
  if (blob.length < headerBytes) {
    throw new Error('encrypted payload too short');
  }
  const salt = blob.subarray(0, AES_SALT_BYTES);
  const iv = blob.subarray(AES_SALT_BYTES, AES_SALT_BYTES + AES_IV_BYTES);
  const tag = blob.subarray(AES_SALT_BYTES + AES_IV_BYTES, headerBytes);
  const ciphertext = blob.subarray(headerBytes);
  const key = scryptSync(password, salt, AES_KEY_BYTES, { N: AES_SCRYPT_N });
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
