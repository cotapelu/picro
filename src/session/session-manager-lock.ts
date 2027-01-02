// SPDX-License-Identifier: Apache-2.0
/**
 * session-manager-lock.ts — lock cross-process per session file (F-06, AUDIT.md).
 *
 * Hai tiến trình picro ghi cùng một session file: appendFileSync không lock có
 * thể xen kẽ các write lớn (entry tool output > 4KB) và append có thể rơi vào
 * inode cũ vừa bị một full rewrite khác (temp+rename) thay thế. Lock tuần tự
 * hóa mọi write tới file (append + rewrite) — pattern theo trust-manager.ts
 * (proper-lockfile đã là dependency repo; F-06 ghi "lock cross-process chưa
 * wire").
 *
 * Stale lock: proper-lockfile stale detection (default 10s) tự phá lock do
 * tiến trình bị SIGKILL bỏ lại — không cần xử lý tay.
 */
import lockfile from "proper-lockfile";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const LOCK_MAX_ATTEMPTS = 10;
const LOCK_RETRY_DELAY_MS = 20;

/** Sync sleep không busy-wait (Atomics.wait — pattern F-13, cùng trust-manager). */
function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

function isELocked(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as Record<string, unknown>)["code"])
    : undefined;
  return code === "ELOCKED";
}

function acquireSessionLock(file: string): () => void {
  let lastError: unknown;
  for (let attempt = 1; attempt <= LOCK_MAX_ATTEMPTS; attempt++) {
    try {
      return lockfile.lockSync(file, { realpath: false });
    } catch (error) {
      if (!isELocked(error)) throw error;
      lastError = error;
      sleepSync(LOCK_RETRY_DELAY_MS);
    }
  }
  throw new Error(
    `Failed to acquire session file lock for "${file}" after ${LOCK_MAX_ATTEMPTS} attempts`,
    { cause: lastError },
  );
}

/**
 * Chạy `fn` trong lúc giữ lock trên `file` (lockfile `<file>.lock`). Retry
 * trên ELOCKED (10 × 20ms); lỗi khác throw ngay. Hết retry → throw lỗi rõ
 * (fail loudly — nhất quán với error model fs của appendFileSync/
 * atomicWriteJsonl; không degrade im lặng data integrity).
 */
export function withSessionFileLock<T>(file: string, fn: () => T): T {
  mkdirSync(dirname(file), { recursive: true });
  const release = acquireSessionLock(file);
  try {
    return fn();
  } finally {
    release();
  }
}