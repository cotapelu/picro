// SPDX-License-Identifier: Apache-2.0
/**
 * Session Manager - Quản lý conversation sessions
 * 
 * Học từ legacy mà KHÔNG copy code:
 * - Session entries với id/parentId cho tree structure
 * - JSONL file format
 * - Branching support
 * - Labels và bookmarks
 */

import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getAgentDir } from "../config.js";

// ============================================================================
// Constants
// ============================================================================

export const CURRENT_SESSION_VERSION = 3;

// ============================================================================
// Types
// ============================================================================

export interface SessionHeader {
  type: "session";
  version?: number;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

export interface SessionEntryBase {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
}

export interface SessionMessageEntry extends SessionEntryBase {
  type: "message";
  message: any; // AgentMessage
}

export interface ThinkingLevelChangeEntry extends SessionEntryBase {
  type: "thinking_level_change";
  thinkingLevel: string;
}

export interface ModelChangeEntry extends SessionEntryBase {
  type: "model_change";
  provider: string;
  modelId: string;
}

export interface CompactionEntry<T = unknown> extends SessionEntryBase {
  type: "compaction";
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  details?: T;
  fromHook?: boolean;
}

export interface BranchSummaryEntry<T = unknown> extends SessionEntryBase {
  type: "branch_summary";
  fromId: string;
  summary: string;
  details?: T;
  fromHook?: boolean;
}

export interface CustomEntry<T = unknown> extends SessionEntryBase {
  type: "custom";
  customType: string;
  data?: T;
}

export interface CustomMessageEntry<T = unknown> extends SessionEntryBase {
  type: "custom_message";
  customType: string;
  content: string | any[];
  details?: T;
  display: boolean;
}

export interface LabelEntry extends SessionEntryBase {
  type: "label";
  targetId: string;
  label: string | undefined;
}

export interface UsageEntry extends SessionEntryBase {
  type: "usage";
  kind: string;
  provider: string;
  model: string;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  };
  note?: string;
}

export interface SessionInfoEntry extends SessionEntryBase {
  type: "session_info";
  name: string;
}

export interface ContextEditEntry extends SessionEntryBase {
  type: "context_edit";
  targetId: string;
  replacement: { content: string | any[] } | null;
}

export type SessionEntry =
  | SessionMessageEntry
  | ThinkingLevelChangeEntry
  | ModelChangeEntry
  | CompactionEntry
  | BranchSummaryEntry
  | CustomEntry
  | CustomMessageEntry
  | LabelEntry
  | SessionInfoEntry
  | UsageEntry
  | ContextEditEntry;

export type FileEntry = SessionHeader | SessionEntry;

export interface SessionTreeNode {
  entry: SessionEntry;
  children: SessionTreeNode[];
  label?: string;
  labelTimestamp?: string;
}

export interface SessionContext {
  messages: any[];
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
}

export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  parentSessionPath?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
  allMessagesText: string;
}

// ============================================================================
// Helper Functions
// ============================================================================

function createSessionId(): string {
  return randomUUID();
}

function generateId(byId: { has(id: string): boolean }): string {
  for (let i = 0; i < 100; i++) {
    const id = randomUUID().slice(0, 8);
    if (!byId.has(id)) return id;
  }
  return randomUUID();
}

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
      const msgEntry = entry as SessionMessageEntry & { message: any };
      if (msgEntry.message && msgEntry.message.role === "hookMessage") {
        msgEntry.message.role = "custom";
      }
    }
  }
}

function migrateToCurrentVersion(entries: FileEntry[]): boolean {
  const header = entries.find((e) => e.type === "session") as SessionHeader | undefined;
  const version = header?.version ?? 1;

  if (version >= CURRENT_SESSION_VERSION) return false;

  if (version < 2) migrateV1ToV2(entries);
  if (version < 3) migrateV2ToV3(entries);

  return true;
}

export function parseSessionEntries(content: string): FileEntry[] {
  const entries: FileEntry[] = [];
  const lines = content.trim().split("\n");

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as FileEntry;
      entries.push(entry);
    } catch {
      // Skip malformed lines
    }
  }

  // Apply migrations if needed
  migrateToCurrentVersion(entries);

  return entries;
}

function loadEntriesFromFile(filePath: string): FileEntry[] {
  if (!existsSync(filePath)) return [];

  const content = readFileSync(filePath, "utf8");
  return parseSessionEntries(content);
}

/**
 * Version của session header TRÊN ĐĨA (1 nếu thiếu hoặc không đọc được).
 * Cần thiết vì parseSessionEntries đã migrate IN-MEMORY — đọc version từ
 * entries sau khi parse luôn cho giá trị đã migrate.
 */
function readSessionVersionOnDisk(filePath: string): number {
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

function isValidSessionFile(filePath: string): boolean {
  try {
    const fd = openSync(filePath, "r");
    const buffer = Buffer.alloc(512);
    const bytesRead = readSync(fd, buffer, 0, 512, 0);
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
    const files = readdirSync(sessionDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(sessionDir, f))
      .filter(isValidSessionFile)
      .map((path) => ({ path, mtime: statSync(path).mtime }))
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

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

    const header = entries.find(e => e.type === 'session') as SessionHeader | undefined;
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
        const si = entry as SessionInfoEntry;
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
        const msgEntry = entry as SessionMessageEntry;
        info.messageCount++;
        const msgText = JSON.stringify(msgEntry.message);
        info.allMessagesText += msgText + '\n';
        if (first) {
          const content = msgEntry.message.content;
          if (typeof content === 'string') {
            info.firstMessage = content.substring(0, 200);
          } else if (Array.isArray(content) && content.length > 0) {
            // Try to extract text from first content item
            const firstItem = content[0];
            if (typeof firstItem === 'string') {
              info.firstMessage = firstItem.substring(0, 200);
            } else if (firstItem && typeof firstItem === 'object' && 'text' in firstItem) {
              info.firstMessage = (firstItem as any).text.substring(0, 200);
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
// Session Context Building
// ============================================================================

import { convertSessionMessagesToLlm } from './convert-to-llm.js';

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
      thinkingLevel = (entry as ThinkingLevelChangeEntry).thinkingLevel;
    } else if (entry.type === "model_change") {
      model = {
        provider: (entry as ModelChangeEntry).provider,
        modelId: (entry as ModelChangeEntry).modelId,
      };
    } else if (entry.type === "message" && (entry as SessionMessageEntry).message.role === "assistant") {
      const msg = (entry as SessionMessageEntry).message;
      if (msg.provider && msg.model) {
        model = { provider: msg.provider, modelId: msg.model };
      }
    } else if (entry.type === "compaction") {
      compaction = entry as CompactionEntry;
    }
  }

  const messages: any[] = [];
  
  // Helper to append non-compaction entries to messages
  const appendMessage = (entry: SessionEntry) => {
    if (entry.type === "message") {
      messages.push((entry as SessionMessageEntry).message);
    } else if (entry.type === "custom_message") {
      const cme = entry as CustomMessageEntry;
      messages.push({
        role: "custom",
        customType: cme.customType,
        content: cme.content,
        details: cme.details,
        timestamp: cme.timestamp,
      });
    } else if (entry.type === "branch_summary") {
      const bse = entry as BranchSummaryEntry;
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
// SessionManager Class
// ============================================================================

export class SessionManager {
  private sessionId: string = "";
  private sessionFile: string | undefined;
  private sessionDir: string;
  private cwd: string;
  private persist: boolean;
  private flushed: boolean = false;
  private fileEntries: FileEntry[] = [];
  private byId: Map<string, SessionEntry> = new Map();
  private labelsById: Map<string, string> = new Map();
  private labelTimestampsById: Map<string, string> = new Map();
  private leafId: string | null = null;

  private constructor(cwd: string, sessionDir: string, sessionFile: string | undefined, persist: boolean) {
    this.cwd = cwd;
    this.sessionDir = sessionDir;
    this.persist = persist;
    if (persist && sessionDir && !existsSync(sessionDir)) {
      mkdirSync(sessionDir, { recursive: true });
    }

    if (sessionFile) {
      this.setSessionFile(sessionFile);
    } else {
      this.newSession();
    }
  }

  setSessionFile(sessionFile: string): void {
    this.sessionFile = resolve(sessionFile);
    if (existsSync(this.sessionFile)) {
      this.fileEntries = loadEntriesFromFile(this.sessionFile);

      if (this.fileEntries.length === 0) {
        const explicitPath = this.sessionFile;
        this.newSession();
        this.sessionFile = explicitPath;
        this._rewriteFile();
        this.flushed = true;
        return;
      }

      const header = this.fileEntries.find((e) => e.type === "session") as SessionHeader | undefined;
      this.sessionId = header?.id ?? createSessionId();

      // parseSessionEntries đã migrate in-memory nên migrateToCurrentVersion
      // không bao giờ trả true ở đây ⇒ file trên đĩa giữ version cũ VÀ thiếu
      // id; entry append sau đó có parentId trỏ tới id không tồn tại trên đĩa
      // ⇒ chain đứt khi load lại. Rewrite khi version trên đĩa < CURRENT.
      if (migrateToCurrentVersion(this.fileEntries) || readSessionVersionOnDisk(this.sessionFile) < CURRENT_SESSION_VERSION) {
        this._rewriteFile();
      }

      this._buildIndex();
      this.flushed = true;
    } else {
      const explicitPath = this.sessionFile;
      this.newSession();
      this.sessionFile = explicitPath;
    }
  }

  newSession(options?: { id?: string; parentSession?: string }): string | undefined {
    this.sessionId = options?.id ?? createSessionId();
    const timestamp = new Date().toISOString();
    const header: SessionHeader = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: this.sessionId,
      timestamp,
      cwd: this.cwd,
      parentSession: options?.parentSession,
    };
    this.fileEntries = [header];
    this.byId.clear();
    this.labelsById.clear();
    this.leafId = null;
    this.flushed = false;

    if (this.persist) {
      const fileTimestamp = timestamp.replace(/[:.]/g, "-");
      this.sessionFile = join(this.getSessionDir(), `${fileTimestamp}_${this.sessionId}.jsonl`);
    }
    return this.sessionFile;
  }

  private _buildIndex(): void {
    this.byId.clear();
    this.labelsById.clear();
    this.labelTimestampsById.clear();
    this.leafId = null;
    for (const entry of this.fileEntries) {
      if (entry.type === "session") continue;
      this.byId.set(entry.id, entry);
      this.leafId = entry.id;
      if (entry.type === "label") {
        const le = entry as LabelEntry;
        if (le.label) {
          this.labelsById.set(le.targetId, le.label);
          this.labelTimestampsById.set(le.targetId, le.timestamp);
        } else {
          this.labelsById.delete(le.targetId);
          this.labelTimestampsById.delete(le.targetId);
        }
      }
    }
  }

  private _rewriteFile(): void {
    if (!this.persist || !this.sessionFile) return;
    const content = `${this.fileEntries.map((e) => JSON.stringify(e)).join("\n")}\n`;
    writeFileSync(this.sessionFile, content);
  }

  isPersisted(): boolean {
    return this.persist;
  }

  getCwd(): string {
    return this.cwd;
  }

  getSessionDir(): string {
    return this.sessionDir;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  getSessionFile(): string | undefined {
    return this.sessionFile;
  }

  getLeafId(): string | null {
    return this.leafId;
  }

  getLeafEntry(): SessionEntry | undefined {
    return this.leafId ? this.byId.get(this.leafId) : undefined;
  }

  getEntry(id: string): SessionEntry | undefined {
    return this.byId.get(id);
  }

  getChildren(parentId: string): SessionEntry[] {
    const children: SessionEntry[] = [];
    for (const entry of this.byId.values()) {
      if (entry.parentId === parentId) {
        children.push(entry);
      }
    }
    return children;
  }

  getLabel(id: string): string | undefined {
    return this.labelsById.get(id);
  }

  appendMessage(message: any): string {
    const entry: SessionMessageEntry = {
      type: "message",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      message,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  /**
   * Append a raw session entry (used for compaction, branch summaries).
   * The entry should already have id, parentId, timestamp set.
   */
  appendEntry(entry: SessionEntry): void {
    this._appendEntry(entry);
  }

  appendThinkingLevelChange(thinkingLevel: string): string {
    const entry: ThinkingLevelChangeEntry = {
      type: "thinking_level_change",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      thinkingLevel,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendModelChange(provider: string, modelId: string): string {
    const entry: ModelChangeEntry = {
      type: "model_change",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      provider,
      modelId,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendCompaction<T>(
    summary: string,
    firstKeptEntryId: string,
    tokensBefore: number,
    details?: T,
    fromHook?: boolean
  ): string {
    const entry: CompactionEntry<T> = {
      type: "compaction",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      summary,
      firstKeptEntryId,
      tokensBefore,
      details,
      fromHook,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendCustomEntry(customType: string, data?: unknown): string {
    const entry: CustomEntry = {
      type: "custom",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      customType,
      data,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendSessionInfo(name: string): string {
    const entry: SessionInfoEntry = {
      type: "session_info",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      name: name.trim(),
    };
    this._appendEntry(entry);
    return entry.id;
  }

  getSessionName(): string | undefined {
    const entries = this.getEntries();
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry.type === "session_info") {
        return (entry as SessionInfoEntry).name?.trim();
      }
    }
    return undefined;
  }

  setSessionName(name: string): void {
    this.appendSessionInfo(name);
  }

  appendCustomMessageEntry<T>(
    customType: string,
    content: string | any[],
    display: boolean,
    details?: T
  ): string {
    const entry: CustomMessageEntry<T> = {
      type: "custom_message",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      customType,
      content,
      display,
      details,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  appendLabelChange(targetId: string, label: string | undefined): string {
    if (!this.byId.has(targetId)) {
      throw new Error(`Entry ${targetId} not found`);
    }
    const entry: LabelEntry = {
      type: "label",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      targetId,
      label,
    };
    this._appendEntry(entry);
    if (label) {
      this.labelsById.set(targetId, label);
      this.labelTimestampsById.set(targetId, entry.timestamp);
    } else {
      this.labelsById.delete(targetId);
      this.labelTimestampsById.delete(targetId);
    }
    return entry.id;
  }

  private _appendEntry(entry: SessionEntry): void {
    this.fileEntries.push(entry);
    this.byId.set(entry.id, entry);
    this.leafId = entry.id;
    this._persist(entry);
  }

  private _persist(entry: SessionEntry): void {
    if (!this.persist || !this.sessionFile) return;

    // Always flush, regardless of whether any assistant message exists yet.
    // The previous "only flush once an assistant message is present" guard
    // caused total data loss: if the process crashed before the first LLM
    // response, every entry appended so far (including the first user turn)
    // was never written to disk.

    if (!this.flushed) {
      for (const e of this.fileEntries) {
        appendFileSync(this.sessionFile, `${JSON.stringify(e)}\n`);
      }
      this.flushed = true;
    } else {
      appendFileSync(this.sessionFile, `${JSON.stringify(entry)}\n`);
    }
  }

  getBranch(fromId?: string): SessionEntry[] {
    const path: SessionEntry[] = [];
    const startId = fromId ?? this.leafId;
    let current = startId ? this.byId.get(startId) : undefined;
    while (current) {
      path.unshift(current);
      current = current.parentId ? this.byId.get(current.parentId) : undefined;
    }
    return path;
  }

  buildSessionContext(): SessionContext {
    return buildSessionContext(this.getEntries(), this.leafId, this.byId);
  }

  /**
   * Find the latest compaction entry in a branch.
   */
  getLatestCompactionEntry(branch: SessionEntry[]): CompactionEntry | null {
    for (let i = branch.length - 1; i >= 0; i--) {
      if (branch[i].type === 'compaction') {
        return branch[i] as CompactionEntry;
      }
    }
    return null;
  }

  // ============================================================================
  // Session Export/Import
  // ============================================================================

  /**
   * Export the entire session (all entries) as a JSON string.
   * This includes the header, all entries, and labels.
   * The data is NOT encrypted by default; use encrypt parameter for encryption.
   */
  exportSession(encrypt: false): string;
  exportSession(encrypt: true, password: string): string;
  exportSession(encrypt: boolean = false, password?: string): string {
    const sessionData = {
      version: CURRENT_SESSION_VERSION,
      header: this.getHeader(),
      entries: this.getEntries(),
      labels: Object.fromEntries(this.labelsById),
      labelTimestamps: Object.fromEntries(this.labelTimestampsById),
    };

    const json = JSON.stringify(sessionData, null, 2);

    if (encrypt && password) {
      // Simple XOR-based encryption (use webcrypto in production)
      const encrypted = this._encrypt(json, password);
      return JSON.stringify({ v: 1, alg: 'xor', data: encrypted });
    }

    return json;
  }

  /**
   * Import a session from JSON string.
   * Can handle both plain and encrypted (with password) formats.
   * Returns a new SessionManager instance with the imported session.
   */
  static importSession(
    cwd: string,
    sessionDir: string,
    json: string,
    password?: string
  ): SessionManager {
    let wrapper: any;
    try {
      wrapper = JSON.parse(json);
    } catch {
      // Không phải một object JSON. Chỉ rẽ sang JSONL khi nội dung THỰC SỰ nhìn
      // như file phiên (ít nhất một dòng parse được, dòng đầu là header session),
      // nếu không vẫn ném 'Invalid JSON' để lỗi rõ ràng như trước.
      const looksLikeJsonl = json
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .every((line) => line.startsWith("{") && line.endsWith("}"));
      if (!looksLikeJsonl) {
        throw new Error('Invalid JSON');
      }
      return SessionManager.importFromJsonlText(cwd, sessionDir, json);
    }

    let sessionData: any;
    if (wrapper.encrypted || wrapper.v === 1) {
      if (!password) {
        throw new Error('Password required for encrypted session');
      }
      const decrypted = SessionManager._decrypt(wrapper.data, password);
      try {
        sessionData = JSON.parse(decrypted);
      } catch (e) {
        throw new Error('Failed to decrypt session: invalid password or corrupted data', { cause: e });
      }
    } else {
      sessionData = wrapper;
    }

    // Validate schema: payload không có header ⇒ lỗi rõ ràng, không phải
    // TypeError "Cannot read properties of undefined" từ vòng lặp bên dưới.
    if (!sessionData || typeof sessionData !== "object" || !sessionData.header) {
      throw new Error("Invalid session data: missing header");
    }

    const entries: FileEntry[] = [sessionData.header as SessionHeader];
    entries.push(...(sessionData.entries || []));

    // Rebuild indexes
    const byId = new Map<string, SessionEntry>();
    const labelsById = new Map<string, string>();
    const labelTimestampsById = new Map<string, string>();
    let leafId: string | null = null;

    for (const entry of entries) {
      if (entry.type === 'session') continue;
      byId.set(entry.id, entry);
      leafId = entry.id;
      if (entry.type === 'label') {
        if (entry.label) {
          labelsById.set(entry.targetId, entry.label);
          labelTimestampsById.set(entry.targetId, entry.timestamp);
        }
      }
    }

    const manager = new SessionManager(cwd, sessionDir, undefined, true);
    manager.fileEntries = entries;
    manager.byId = byId;
    manager.labelsById = labelsById;
    manager.labelTimestampsById = labelTimestampsById;
    manager.leafId = leafId;
    // Set the session ID from the imported header
    const header = entries[0] as SessionHeader;
    manager.sessionId = header.id;
    // Optionally, if we wanted a session file, we could derive from header, but not needed

    // Write to file if persist
    if (manager.persist && manager.sessionFile) {
      const content = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
      writeFileSync(manager.sessionFile, content);
    }

    return manager;
  }

  /**
   * Dựng SessionManager từ nội dung JSONL của file phiên.
   * Header là dòng đầu có type === "session"; các dòng sau là entry.
   */
  static importFromJsonlText(
    cwd: string,
    sessionDir: string,
    jsonl: string
  ): SessionManager {
    const entries = parseSessionEntries(jsonl);
    const header = entries.find((e) => e.type === 'session') as SessionHeader | undefined;
    if (!header) {
      throw new Error('Invalid session file: missing session header');
    }

    const manager = new SessionManager(cwd, sessionDir, undefined, true);
    manager.fileEntries = entries;
    manager._buildIndex();
    manager.sessionId = header.id;
    manager.flushed = true;
    // Ghi lại file để import trở thành phiên bản lưu được (không chỉ đọc).
    manager._rewriteFile();
    return manager;
  }

  /**
   * XOR-based encryption (simple). Use WebCrypto in production.
   */
  private _encrypt(text: string, password: string): string {
    const key = SessionManager._hashPassword(password);
    const result: number[] = [];
    for (let i = 0; i < text.length; i++) {
      result.push(text.charCodeAt(i) ^ key[i % key.length]);
    }
    return Buffer.from(result).toString('base64');
  }

  private static _decrypt(encrypted: string, password: string): string {
    const key = SessionManager._hashPassword(password);
    const buffer = Buffer.from(encrypted, 'base64');
    let result = '';
    for (let i = 0; i < buffer.length; i++) {
      result += String.fromCharCode(buffer[i] ^ key[i % key.length]);
    }
    return result;
  }

  private static _hashPassword(password: string): number[] {
    const key: number[] = [];
    for (let i = 0; i < password.length; i++) {
      key.push(password.charCodeAt(i));
    }
    // Vòng lặp cũ dùng `key.slice(0, min(32-len, len))` — với key RỖNG (password
    // rỗng) `min(32,0)` là 0 nên không bao giờ đẩy thêm ký tự vào: treo vô hạn.
    // Nhân bản cả mảng khóa cho tới khi đủ 32 ký tự.
    if (key.length === 0) key.push(0);
    while (key.length < 32) {
      key.push(...key.slice(0, Math.min(32 - key.length, key.length)));
    }
    return key;
  }

  getHeader(): SessionHeader | null {
    const h = this.fileEntries.find((e) => e.type === "session");
    // find trả undefined khi không có header — ép về null cho đúng kiểu đã khai.
    return (h as SessionHeader | undefined) ?? null;
  }

  getEntries(): SessionEntry[] {
    return this.fileEntries.filter((e): e is SessionEntry => e.type !== "session");
  }

  getTree(): SessionTreeNode[] {
    const entries = this.getEntries();
    const nodeMap = new Map<string, SessionTreeNode>();
    const roots: SessionTreeNode[] = [];

    for (const entry of entries) {
      const label = this.labelsById.get(entry.id);
      const labelTimestamp = this.labelTimestampsById.get(entry.id);
      nodeMap.set(entry.id, { entry, children: [], label, labelTimestamp });
    }

    for (const entry of entries) {
      const node = nodeMap.get(entry.id)!;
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
      const node = stack.pop()!;
      node.children.sort(
        (a, b) => new Date(a.entry.timestamp).getTime() - new Date(b.entry.timestamp).getTime()
      );
      stack.push(...node.children);
    }

    return roots;
  }

  branch(branchFromId: string): void {
    if (!this.byId.has(branchFromId)) {
      throw new Error(`Entry ${branchFromId} not found`);
    }
    this.leafId = branchFromId;
  }

  resetLeaf(): void {
    this.leafId = null;
  }

  branchWithSummary(
    branchFromId: string | null,
    summary: string,
    details?: unknown,
    fromHook?: boolean
  ): string {
    if (branchFromId !== null && !this.byId.has(branchFromId)) {
      throw new Error(`Entry ${branchFromId} not found`);
    }
    this.leafId = branchFromId;
    const entry: BranchSummaryEntry = {
      type: "branch_summary",
      id: generateId(this.byId),
      parentId: branchFromId,
      timestamp: new Date().toISOString(),
      fromId: branchFromId ?? "root",
      summary,
      details,
      fromHook,
    };
    this._appendEntry(entry);
    return entry.id;
  }

  // ============================================================================
  // Search & Filtering
  // ============================================================================

  /**
   * Find entries by label substring
   */
  findByLabel(label: string): SessionEntry[] {
    const result: SessionEntry[] = [];
    for (const [entryId, entryLabel] of this.labelsById) {
      if (entryLabel.includes(label)) {
        const entry = this.byId.get(entryId);
        if (entry) result.push(entry);
      }
    }
    return result;
  }

  /**
   * Find entries by type(s)
   */
  findByTypes(types: string[]): SessionEntry[] {
    return this.fileEntries.filter(e => types.includes(e.type)) as SessionEntry[];
  }

  /**
   * Search message content case-insensitively
   */
  searchMessages(query: string): SessionMessageEntry[] {
    const lowerQ = query.toLowerCase();
    return this.fileEntries.filter(e => {
      if (e.type !== "message") return false;
      const msgEntry = e as SessionMessageEntry;
      const content = JSON.stringify(msgEntry.message).toLowerCase();
      return content.includes(lowerQ);
    }) as SessionMessageEntry[];
  }

  // ============================================================================
  // Static Methods
  // ============================================================================

  static create(cwd: string, sessionDir?: string): SessionManager {
    const dir = sessionDir ?? getDefaultSessionDir(cwd, process.env.PI_AGENT_DIR || join(process.env.HOME || "", ".pi", "agent"));
    return new SessionManager(cwd, dir, undefined, true);
  }

  static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
    const entries = loadEntriesFromFile(path);
    const header = entries.find((e) => e.type === "session") as SessionHeader | undefined;
    const cwd = cwdOverride ?? header?.cwd ?? process.cwd();
    const dir = sessionDir ?? resolve(path, "..");
    return new SessionManager(cwd, dir, path, true);
  }

  static continueRecent(cwd: string, sessionDir?: string): SessionManager {
    const dir = sessionDir ?? getDefaultSessionDir(cwd, process.env.PI_AGENT_DIR || join(process.env.HOME || "", ".pi", "agent"));
    const mostRecent = findMostRecentSession(dir);
    if (mostRecent) {
      return new SessionManager(cwd, dir, mostRecent, true);
    }
    return new SessionManager(cwd, dir, undefined, true);
  }

  static inMemory(cwd: string = process.cwd()): SessionManager {
    return new SessionManager(cwd, "", undefined, false);
  }

  /**
   * List sessions in the project's session directory.
   */
  static async list(cwd: string, sessionDir?: string): Promise<SessionInfo[]> {
    const dir = sessionDir ?? getDefaultSessionDir(cwd, getAgentDir());
    if (!existsSync(dir)) return [];
    const files = readdirSync(dir).filter(f => f.endsWith('.jsonl'));
    const infos: SessionInfo[] = [];
    for (const file of files) {
      const full = join(dir, file);
      const info = await buildSessionInfo(full);
      if (info) infos.push(info);
    }
    return infos.sort((a, b) => b.modified.getTime() - a.modified.getTime());
  }

  /**
   * List all sessions across all projects under the agent's sessions directory.
   */
  static async listAll(): Promise<SessionInfo[]> {
    const sessionsRoot = join(getAgentDir(), "sessions");
    if (!existsSync(sessionsRoot)) return [];
    const projectDirs = readdirSync(sessionsRoot).filter(d => existsSync(join(sessionsRoot, d)));
    const infos: SessionInfo[] = [];
    for (const proj of projectDirs) {
      const dir = join(sessionsRoot, proj);
      const files = readdirSync(dir).filter(f => f.endsWith('.jsonl'));
      for (const file of files) {
        const full = join(dir, file);
        const info = await buildSessionInfo(full);
        if (info) infos.push(info);
      }
    }
    return infos.sort((a, b) => b.modified.getTime() - a.modified.getTime());
  }
}