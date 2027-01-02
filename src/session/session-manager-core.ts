// SPDX-License-Identifier: Apache-2.0
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */
/**
 * SessionManagerBase — state + hành vi instance; public API là `SessionManager`
 * (subclass — session-manager.ts). Tách base-class để giữ mỗi file < max-lines.
 */
import { appendFileSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CURRENT_SESSION_VERSION,
  createSessionId,
  migrateToCurrentVersion,
  loadEntriesFromFile,
  resolveSessionRewriteEntries,
  readSessionVersionOnDisk,
  buildSessionContext,
} from "./session-manager-helpers.js";
// F-06 (AUDIT.md): lock cross-process per session file (append + rewrite).
import { withSessionFileLock } from "./session-manager-lock.js";
// G-03 (GDPR accountability): audit trail erasure session (best-effort).
import { appendDeletionAuditEntry } from "./session-deletion-audit.js";
import {
  findByLabel as searchFindByLabel,
  findByTypes as searchFindByTypes,
  searchMessages as searchSearchMessages,
} from "./session-manager-search.js";
import {
  buildTree as branchBuildTree,
  walkBranch as branchWalkBranch,
  findLatestCompactionEntry as branchFindLatestCompactionEntry,
  createBranchSummaryEntry as branchCreateBranchSummaryEntry,
} from "./session-manager-branch.js";
import {
  buildMessageEntry as appendBuildMessageEntry,
  buildThinkingLevelChangeEntry as appendBuildThinkingLevelChangeEntry,
  buildModelChangeEntry as appendBuildModelChangeEntry,
  buildCompactionEntry as appendBuildCompactionEntry,
  buildCustomEntry as appendBuildCustomEntry,
  buildSessionInfoEntry as appendBuildSessionInfoEntry,
  buildCustomMessageEntry as appendBuildCustomMessageEntry,
  buildLabelEntry as appendBuildLabelEntry,
} from "./session-manager-append.js";
import { rewriteJsonlFile as ioRewriteJsonlFile } from "./session-manager-io.js";
import { buildSessionExport } from "./session-manager-transfer.js";
import type {
  SessionEntry,
  SessionHeader,
  SessionContext,
  FileEntry,
  CompactionEntry,
  SessionMessageEntry,
  SessionTreeNode,
} from "./session-manager-types.js";

export class SessionManagerBase {
  protected sessionId: string = "";
  protected sessionFile: string | undefined;
  protected sessionDir: string;
  protected cwd: string;
  protected persist: boolean;
  protected flushed: boolean = false;
  protected fileEntries: FileEntry[] = [];
  protected byId: Map<string, SessionEntry> = new Map();
  protected labelsById: Map<string, string> = new Map();
  protected labelTimestampsById: Map<string, string> = new Map();
  protected leafId: string | null = null;

  protected constructor(cwd: string, sessionDir: string, sessionFile: string | undefined, persist: boolean) {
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

      // parseSessionEntries đã migrate in-memory ⇒ so version TRÊN ĐĨA (nếu không
      // file đĩa giữ version cũ, entry append sau có parentId trỏ id không tồn tại → đứt chain khi reload).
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

  protected _buildIndex(): void {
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

  protected _rewriteFile(): void {
    if (!this.persist || !this.sessionFile) return;
    const file = this.sessionFile;
    // F-06: lock + merge disk∩memory (legacy/missing → memory nguyên văn — resolveSessionRewriteEntries).
    withSessionFileLock(file, () => {
      ioRewriteJsonlFile(file, resolveSessionRewriteEntries(file, this.fileEntries));
    });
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

  /** Xóa vĩnh viễn file session hiện tại (GDPR /delete) + reset về session in-memory mới cùng
   * sessionDir; ném lỗi nếu session không có file (in-memory). */
  deleteSession(): boolean {
    if (!this.persist || !this.sessionFile) {
      throw new Error("Cannot delete an in-memory session (no file on disk)");
    }
    const file = this.sessionFile;
    const deletedSessionId = this.sessionId; // capture trước newSession reset (G-03 audit)
    try {
      unlinkSync(file);
    } catch (err) {
      throw new Error(
        `Failed to delete session file "${file}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    try {
      this.newSession();
    } catch (err) {
      // G-04 (GDPR): unlink thành công nhưng reset fail ⇒ manager giữ state cũ;
      // append kế tiếp tái tạo file với id cũ (zombie). Caller không tái sử dụng.
      throw new Error(
        `Session file "${file}" was deleted but resetting the manager failed — do not reuse this manager (append would recreate the file). ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    // G-01 (GDPR): verify erasure — file tái xuất hiện sau unlink (race) → lỗi, không báo "đã xóa" giả.
    if (existsSync(file)) {
      throw new Error(
        `Session file "${file}" was recreated right after deletion — erasure incomplete (concurrent write?)`,
      );
    }
    // G-03 (GDPR accountability): audit trail erasure thành công — best-effort, metadata-only.
    appendDeletionAuditEntry(deletedSessionId, file);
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
    this._appendEntry(
      appendBuildMessageEntry(this.byId, this.leafId, message)
    );
    return this.leafId ?? "";
  }

  /**
   * Append a raw session entry (used for compaction, branch summaries).
   * The entry should already have id, parentId, timestamp set.
   */
  appendEntry(entry: SessionEntry): void {
    this._appendEntry(entry);
  }

  appendThinkingLevelChange(thinkingLevel: string): string {
    this._appendEntry(
      appendBuildThinkingLevelChangeEntry(this.byId, this.leafId, thinkingLevel)
    );
    return this.leafId ?? "";
  }

  appendModelChange(provider: string, modelId: string): string {
    this._appendEntry(
      appendBuildModelChangeEntry(this.byId, this.leafId, provider, modelId)
    );
    return this.leafId ?? "";
  }

  appendCompaction<T>(
    summary: string,
    firstKeptEntryId: string,
    tokensBefore: number,
    details?: T,
    fromHook?: boolean
  ): string {
    this._appendEntry(
      appendBuildCompactionEntry(
        this.byId,
        this.leafId,
        summary,
        firstKeptEntryId,
        tokensBefore,
        details,
        fromHook
      )
    );
    return this.leafId ?? "";
  }

  appendCustomEntry(customType: string, data?: unknown): string {
    this._appendEntry(
      appendBuildCustomEntry(this.byId, this.leafId, customType, data)
    );
    return this.leafId ?? "";
  }

  appendSessionInfo(name: string): string {
    this._appendEntry(
      appendBuildSessionInfoEntry(this.byId, this.leafId, name)
    );
    return this.leafId ?? "";
  }

  getSessionName(): string | undefined {
    const entries = this.getEntries();
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry === undefined) continue;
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
    this._appendEntry(
      appendBuildCustomMessageEntry(
        this.byId,
        this.leafId,
        customType,
        content,
        display,
        details
      )
    );
    return this.leafId ?? "";
  }

  appendLabelChange(targetId: string, label: string | undefined): string {
    const entry = appendBuildLabelEntry(
      this.byId,
      this.leafId,
      targetId,
      label
    );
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
    const file = this.sessionFile;
    // flushed=false → lần ghi đầu append toàn bộ history (chống mất user turn khi crash);
    // F-06: lock quanh append — tuần tự hóa + chống append rơi vào inode cũ (rename).
    withSessionFileLock(file, () => {
      if (!this.flushed) {
        for (const e of this.fileEntries) {
          appendFileSync(file, `${JSON.stringify(e)}\n`);
        }
        this.flushed = true;
      } else {
        appendFileSync(file, `${JSON.stringify(entry)}\n`);
      }
    });
  }

  getBranch(fromId?: string): SessionEntry[] {
    return branchWalkBranch(fromId ?? null, this.byId, this.leafId);
  }

  buildSessionContext(): SessionContext {
    return buildSessionContext(this.getEntries(), this.leafId, this.byId);
  }

  getLatestCompactionEntry(branch: SessionEntry[]): CompactionEntry | null {
    return branchFindLatestCompactionEntry(branch);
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
    return buildSessionExport(
      this.getHeader(),
      this.getEntries(),
      this.labelsById,
      this.labelTimestampsById,
      encrypt,
      password,
    );
  }

  getHeader(): SessionHeader | null {
    const h = this.fileEntries.find((e) => e.type === "session");
    return h ?? null;
  }

  getEntries(): SessionEntry[] {
    return this.fileEntries.filter((e): e is SessionEntry => e.type !== "session");
  }

  getTree(): SessionTreeNode[] {
    return branchBuildTree(
      this.getEntries(),
      this.labelsById,
      this.labelTimestampsById
    );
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
    const entry = branchCreateBranchSummaryEntry(
      branchFromId,
      this.byId,
      summary,
      details,
      fromHook
    );
    this._appendEntry(entry);
    return entry.id;
  }

  // ============================================================================
  // Search & Filtering
  // ============================================================================
  /**
   * Find entries whose label contains the given substring (case-sensitive).
   */
  findByLabel(label: string): SessionEntry[] {
    return searchFindByLabel(this.labelsById, this.byId, label);
  }

  /**
   * Find entries whose type is in the given list.
   */
  findByTypes(types: string[]): SessionEntry[] {
    return searchFindByTypes(this.fileEntries, types);
  }

  /**
   * Search message content case-insensitively.
   */
  searchMessages(query: string): SessionMessageEntry[] {
    return searchSearchMessages(this.fileEntries, query);
  }

}
