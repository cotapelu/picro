// SPDX-License-Identifier: Apache-2.0
/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, @typescript-eslint/no-explicit-any, typescript/strict-boolean-expressions */
/**
 * Session Manager - Quản lý conversation sessions
 *
 * Học từ legacy mà KHÔNG copy code:
 * - Session entries với id/parentId cho tree structure
 * - JSONL file format
 * - Branching support
 * - Labels và bookmarks
 *
 * Pure helpers & I/O utilities extracted to session-manager-helpers.ts.
 * This file contains only type definitions and the SessionManager class.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir } from "../config.js";
import {
  CURRENT_SESSION_VERSION,
  createSessionId,
  generateId,
  migrateToCurrentVersion,
  parseSessionEntries,
  loadEntriesFromFile,
  readSessionVersionOnDisk,
  findMostRecentSession,
  getDefaultSessionDir,
  buildSessionInfo,
  buildSessionContext,
} from "./session-manager-helpers.js";
export * from "./session-manager-helpers.js";

// ============================================================================
// Types (re-exported for consumers)
// ============================================================================

import type {
  SessionEntry,
  SessionHeader,
  SessionInfo,
  SessionContext,
  FileEntry,
  SessionEntryBase,
  SessionMessageEntry,
  ThinkingLevelChangeEntry,
  ModelChangeEntry,
  CompactionEntry,
  BranchSummaryEntry,
  CustomEntry,
  CustomMessageEntry,
  LabelEntry,
  UsageEntry,
  SessionInfoEntry,
  ContextEditEntry,
  SessionTreeNode,
} from "./session-manager-types.js";

export type {
  SessionHeader,
  FileEntry,
  SessionInfo,
  SessionContext,
  SessionEntry,
  SessionEntryBase,
  SessionMessageEntry,
  ThinkingLevelChangeEntry,
  ModelChangeEntry,
  CompactionEntry,
  BranchSummaryEntry,
  CustomEntry,
  CustomMessageEntry,
  LabelEntry,
  UsageEntry,
  SessionInfoEntry,
  ContextEditEntry,
  SessionTreeNode,
};

// ============================================================================
// SessionManager Class
// ============================================================================

/** Độ dài mục tiêu của mảng khóa XOR (băm mật khẩu). */
const KEY_TARGET_LENGTH = 32;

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

      const header = this.fileEntries.find((e) => e.type === "session");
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
        const le = entry;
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
    this._writeFileAtomic(this.sessionFile, content);
  }

  /**
   * Atomic full-file write: write a temp file in the same directory, then
   * rename(2) over the target. A plain writeFileSync truncates first — a crash
   * (or a second process rewriting the same session file) mid-write destroyed
   * the whole session. rename is atomic on POSIX and Windows.
   */
  private _writeFileAtomic(file: string, content: string): void {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, content);
      renameSync(tmp, file);
    } catch (err) {
      try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* best effort */ }
      throw err;
    }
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

  /**
   * Xóa vĩnh viễn file session hiện tại (GDPR /delete). Sau khi xóa, reset về
   * session in-memory mới trong cùng sessionDir. Nếu session không có file
   * (in-memory) thì ném lỗi.
   */
  deleteSession(): boolean {
    if (!this.persist || !this.sessionFile) {
      throw new Error("Cannot delete an in-memory session (no file on disk)");
    }
    const file = this.sessionFile;
    try {
      unlinkSync(file);
    } catch (err) {
      throw new Error(
        `Failed to delete session file "${file}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // Reset về session mới trong cùng sessionDir (không ghi file ngay — sẽ ghi
    // khi có entry đầu tiên qua _persist).
    this.newSession();
    return true;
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
        return entry.name?.trim();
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
    const wrapper = SessionManager.parseSessionJson(json);
    if (wrapper === null) {
      return SessionManager.importFromJsonlText(cwd, sessionDir, json);
    }
    const sessionData = SessionManager.decryptSessionData(wrapper, password);
    const entries = SessionManager.validateAndBuildEntries(sessionData);
    const { byId, labelsById, labelTimestampsById, leafId } =
      SessionManager.rebuildIndexes(entries);

    const manager = new SessionManager(cwd, sessionDir, undefined, true);
    manager.fileEntries = entries;
    manager.byId = byId;
    manager.labelsById = labelsById;
    manager.labelTimestampsById = labelTimestampsById;
    manager.leafId = leafId;
    const header = entries[0] as SessionHeader;
    manager.sessionId = header.id;

    // Write to file if persist
    if (manager.persist && manager.sessionFile) {
      const content = entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
      manager._writeFileAtomic(manager.sessionFile, content);
    }

    return manager;
  }

  /**
   * Parse JSON string. Trả về null nếu nội dung là JSONL (để importSession
   * gọi importFromJsonlText). Ném lỗi nếu không phải JSON và không phải JSONL.
   */
  private static parseSessionJson(
    json: string
  ): Record<string, unknown> | null {
    let wrapper: unknown;
    try {
      wrapper = JSON.parse(json);
    } catch {
      const looksLikeJsonl = json
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .every((line) => line.startsWith("{") && line.endsWith("}"));
      if (!looksLikeJsonl) {
        throw new Error("Invalid JSON");
      }
      return null;
    }
    if (
      typeof wrapper !== "object" ||
      wrapper === null ||
      Array.isArray(wrapper)
    ) {
      throw new Error("Invalid JSON");
    }
    return wrapper as Record<string, unknown>;
  }

  /**
   * Giải mã nếu session được mã hóa, ngược lại trả về wrapper nguyên bản.
   */
  private static decryptSessionData(
    wrapper: Record<string, unknown>,
    password?: string
  ): Record<string, unknown> {
    if (!(wrapper.encrypted || wrapper.v === 1)) {
      return wrapper;
    }
    if (!password) {
      throw new Error("Password required for encrypted session");
    }
    const decrypted = SessionManager._decrypt(wrapper.data as string, password);
    try {
      const parsed = JSON.parse(decrypted);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new Error("Failed to decrypt session: invalid password or corrupted data");
      }
      return parsed as Record<string, unknown>;
    } catch (e) {
      throw new Error(
        "Failed to decrypt session: invalid password or corrupted data",
        { cause: e }
      );
    }
  }

  /**
   * Validate schema và build mảng entries. Header là bắt buộc.
   */
  private static validateAndBuildEntries(
    sessionData: Record<string, unknown>
  ): FileEntry[] {
    if (
      !sessionData ||
      typeof sessionData !== "object" ||
      !sessionData.header
    ) {
      throw new Error("Invalid session data: missing header");
    }
    const entries: FileEntry[] = [
      sessionData.header as SessionHeader,
    ];
    entries.push(...((sessionData.entries as FileEntry[]) || []));
    return entries;
  }

  /**
   * Xây dựng indexes (byId, labelsById, labelTimestampsById, leafId) từ entries.
   */
  private static rebuildIndexes(entries: FileEntry[]): {
    byId: Map<string, SessionEntry>;
    labelsById: Map<string, string>;
    labelTimestampsById: Map<string, string>;
    leafId: string | null;
  } {
    const byId = new Map<string, SessionEntry>();
    const labelsById = new Map<string, string>();
    const labelTimestampsById = new Map<string, string>();
    let leafId: string | null = null;

    for (const entry of entries) {
      if (entry.type === "session") continue;
      byId.set(entry.id, entry);
      leafId = entry.id;
      if (entry.type === "label" && entry.label) {
        labelsById.set(entry.targetId, entry.label);
        labelTimestampsById.set(entry.targetId, entry.timestamp);
      }
    }

    return { byId, labelsById, labelTimestampsById, leafId };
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
    const header = entries.find((e) => e.type === 'session');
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
    // Nhân bản cả mảng khóa cho tới khi đủ KEY_TARGET_LENGTH ký tự.
    if (key.length === 0) key.push(0);
    while (key.length < KEY_TARGET_LENGTH) {
      key.push(...key.slice(0, Math.min(KEY_TARGET_LENGTH - key.length, key.length)));
    }
    return key;
  }

  getHeader(): SessionHeader | null {
    const h = this.fileEntries.find((e) => e.type === "session");
    return h ?? null;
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
      const msgEntry = e;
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
    const header = entries.find((e) => e.type === "session");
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
