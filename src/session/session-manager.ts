// SPDX-License-Identifier: Apache-2.0
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */
/**
 * Session Manager - Quản lý conversation sessions (facade).
 *
 * Hành vi instance nằm trong `SessionManagerBase` (session-manager-core.ts);
 * class này giữ static API (factory + import/export) và re-export type để
 * consumer không cần đổi import. Public contract không đổi.
 */
import {
  migrateToCurrentVersion,
  parseSessionEntries,
} from "./session-manager-helpers.js";
export * from "./session-manager-helpers.js";
import {
  parseSessionJson,
  decryptSessionData,
  validateAndBuildEntries,
  rebuildIndexes,
} from "./session-manager-transfer.js";
import { rewriteJsonlFile as ioRewriteJsonlFile } from "./session-manager-io.js";
import {
  sessionManagerCreate as factoryCreate,
  sessionManagerOpen as factoryOpen,
  sessionManagerContinueRecent as factoryContinueRecent,
  sessionManagerInMemory as factoryInMemory,
  sessionManagerList as factoryList,
  sessionManagerListAll as factoryListAll,
} from "./session-manager-factory.js";
import { SessionManagerBase } from "./session-manager-core.js";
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

export class SessionManager extends SessionManagerBase {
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
    const wrapper = parseSessionJson(json);
    if (wrapper === null) {
      return SessionManager.importFromJsonlText(cwd, sessionDir, json);
    }
    const sessionData = decryptSessionData(wrapper, password);
    const entries = validateAndBuildEntries(sessionData);
    migrateToCurrentVersion(entries);
    const { byId, labelsById, labelTimestampsById, leafId } =
      rebuildIndexes(entries);

    const manager = new SessionManager(cwd, sessionDir, undefined, true);
    manager.fileEntries = entries;
    manager.byId = byId;
    manager.labelsById = labelsById;
    manager.labelTimestampsById = labelTimestampsById;
    manager.leafId = leafId;
    const header = entries[0] as SessionHeader;
    manager.sessionId = header.id;

    if (manager.persist && manager.sessionFile) {
      ioRewriteJsonlFile(manager.sessionFile, entries);
    }

    return manager;
  }

    // Export cũ (v3 hoặc thấp hơn) có thể chứa role cũ (vd "bashExecution");
    // migrate TRƯỚC khi build index để dữ liệu import luôn ở format hiện tại.
    // Write to file if persist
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
    manager._rewriteFile();
    return manager;
  }

  // ============================================================================
  // Internal factory for creating instances (private constructor).
  public static createInstance(
    cwd: string,
    dir: string,
    sessionFile: string | undefined,
    persist: boolean
  ): SessionManager {
    return new SessionManager(cwd, dir, sessionFile, persist);
  }


  // Static Methods (delegate to factory helpers)
  // ============================================================================
  static create(cwd: string, sessionDir?: string): SessionManager {
    return factoryCreate(cwd, sessionDir);
  }

  static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
    return factoryOpen(path, sessionDir, cwdOverride);
  }

  static continueRecent(cwd: string, sessionDir?: string): SessionManager {
    return factoryContinueRecent(cwd, sessionDir);
  }

  static inMemory(cwd: string = process.cwd()): SessionManager {
    return factoryInMemory(cwd);
  }

  static async list(cwd: string, sessionDir?: string): Promise<SessionInfo[]> {
    return factoryList(cwd, sessionDir);
  }

  static async listAll(): Promise<SessionInfo[]> {
    return factoryListAll();
  }
}
