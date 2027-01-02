// SPDX-License-Identifier: Apache-2.0
/**
 * Settings storage backends + load helpers
 * (tách từ settings-manager.ts — Iteration 92).
 * - FileSettingsStorage: filelocking + stale-lock recovery (giữ nguyên hành vi)
 * - InMemorySettingsStorage: cho test
 * - loadSettingsFromStorage / tryLoadSettingsFromStorage: đọc + validate + migrate
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { validateOrThrow } from "./settings-validator.js";
import type { Settings, SettingsScope } from './settings-types.js';

const LOCK_RETRY_DELAY_MS = 50;

/**
 * Lỗi hệ thống Node (fs openSync, process.kill...) luôn mang trường `code`
 * (EEXIST, ESRCH, ...). Type-guard cho `catch (err: unknown)` thay vì cast any.
 */
function hasErrorCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

// ============================================================================
// Storage Backend
// ============================================================================

export interface SettingsStorage {
  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void;
}

export class FileSettingsStorage implements SettingsStorage {
  private globalSettingsPath: string;
  private projectSettingsPath: string;

  constructor(cwd: string, agentDir: string) {
    this.globalSettingsPath = join(agentDir, "settings.json");
    this.projectSettingsPath = join(cwd, ".pi", "settings.json");
  }

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const path = scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;
    const lockPath = `${path}.lock`;
    const dir = dirname(path);

    // Phải tạo dir TRƯỚC khi tạo lock file: openSync(lockPath, "wx") fail với
    // ENOENT (không phải EEXIST) khi dir chưa tồn tại ⇒ mọi write đầu tiên
    // (agent dir / cwd/.pi chưa có) đều fail "Failed to acquire lock".
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      // Để read/write phía dưới báo lỗi thật nếu dir không tạo được.
    }

    const lockFd = this.acquireLockWithRetry(lockPath, path);

    try {
      const fileExists = existsSync(path);
      const current = fileExists ? readFileSync(path, "utf-8") : undefined;
      const next = fn(current);
      if (next !== undefined) {
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true });
        }
        writeFileSync(path, next, "utf-8");
      }
    } finally {
      closeSync(lockFd);
      if (existsSync(lockPath)) {
        try { unlinkSync(lockPath); } catch { /* Best-effort: lock file may already be gone. */ }
      }
    }
  }

  /** Thử lấy lock tối đa MAX_LOCK_RETRIES lần, delay tăng dần; throw nếu hết lần. */
  private acquireLockWithRetry(lockPath: string, settingsPath: string): number {
    for (let i = 0; i < MAX_LOCK_RETRIES; i++) {
      const lockFd = this.acquireLock(lockPath);
      if (lockFd !== undefined) return lockFd;
      // Retry after delay — sync sleep without busy-wait (blocks thread, no CPU spin)
      const delay = LOCK_RETRY_DELAY_MS * (i + 1);
      const sab = new SharedArrayBuffer(4);
      const ia = new Int32Array(sab);
      Atomics.wait(ia, 0, 0, delay);
    }
    throw new Error(`Failed to acquire lock for settings: ${settingsPath}`);
  }

  /** Mở lock file exclusive (wx) + ghi PID. EEXIST → thử recover stale lock. */
  private acquireLock(lockPath: string): number | undefined {
    try {
      const fd = openSync(lockPath, "wx");
      // Write PID
      try { writeFileSync(lockPath, `${process.pid}\n`); } catch { /* Best-effort lock marker: write failure is non-fatal. */ }
      return fd;
    } catch (err: unknown) {
      if (hasErrorCode(err, "EEXIST")) {
        return this.recoverStaleLock(lockPath);
      }
      return undefined;
    }
  }

  /**
   * Check for stale lock: lock file tồn tại nhưng không giữ PID sống thì xoá và
   * thử lại MỘT lần. Lock không có PID (crash giữa tạo file và ghi PID) không
   * bao giờ được recognixe là stale và sẽ chặn mọi write settings mãi mãi.
   * EPERM khi kill(pid,0) = lock thuộc user khác, vẫn sống — KHÔNG được lấy trộm.
   */
  private recoverStaleLock(lockPath: string): number | undefined {
    try {
      const pidStr = readFileSync(lockPath, "utf8").trim();
      const pid = parseInt(pidStr, 10);
      if (pidStr.length === 0 || isNaN(pid)) {
        unlinkSync(lockPath);
        return this.acquireLock(lockPath);
      }
      try {
        process.kill(pid, 0); // test if process exists
      } catch (killErr: unknown) {
        // Only ESRCH means "no such process".
        if (hasErrorCode(killErr, "ESRCH")) {
          unlinkSync(lockPath);
          return this.acquireLock(lockPath);
        }
      }
    } catch {
      // ignore read errors
    }
    return undefined;
  }
}

/** Số lần thử lấy lock trước khi bó tay (mỗi lần delay tăng dần). */
const MAX_LOCK_RETRIES = 5;

export class InMemorySettingsStorage implements SettingsStorage {
  private global: string | undefined;
  private project: string | undefined;

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const current = scope === "global" ? this.global : this.project;
    const next = fn(current);
    if (next !== undefined) {
      if (scope === "global") {
        this.global = next;
      } else {
        this.project = next;
      }
    }
  }
}

// ============================================================================
// Load helpers (chuyển từ private static của SettingsManager)
// ============================================================================

/** Đọc + parse + validate settings một scope; hỏng/blacklist → {} (im lặng). */
export function loadSettingsFromStorage(storage: SettingsStorage, scope: SettingsScope): Settings {
  let content: string | undefined;
  storage.withLock(scope, (current) => {
    content = current;
    return undefined;
  });

  if (!content) {
    return {};
  }
  try {
    const parsed = JSON.parse(content) as Settings;
    validateOrThrow(parsed);
    return parsed;
  } catch {
    return {};
  }
}

/** Như loadSettingsFromStorage nhưng bắt lỗi validate/thrown thành error field. */
export function tryLoadSettingsFromStorage(
  storage: SettingsStorage,
  scope: SettingsScope
): { settings: Settings; error: Error | null } {
  try {
    return { settings: loadSettingsFromStorage(storage, scope), error: null };
  } catch (error) {
    return { settings: {}, error: error as Error };
  }
}