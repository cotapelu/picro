// SPDX-License-Identifier: Apache-2.0
/**
 * bash-pid-tracker.ts — theo dõi PID của detached bash children + sweep.
 *
 * Extract từ bash-tool.ts (iteration 134 — file vượt max-lines 500 sau khi
 * thêm sweep F-30). Unit gắn kết: set PID + track/untrack/count + probe
 * signal-0 + sweep. Bodies verbatim từ bash-tool.ts iter 133.
 *
 * F-30 (AUDIT.md): set trước đây tăng vô hạn — một detached child giữ pipe
 * stdio mở (ví dụ daemon `setsid` do lệnh bash spawn ra) không bao giờ fire
 * `close` nên `releaseBashProcess` không chạy và pid nằm lại mãi mãi.
 * `sweepTrackedPids()` (gọi mỗi lần spawn) probe từng pid và evict những pid
 * đã chết — set chỉ chứa các con thật sự còn sống.
 * track/untrack/sweep/count/isTracked export cho test + observability.
 */

const trackedPids = new Set<number>();

export function trackDetachedChildPid(pid: number): void {
  trackedPids.add(pid);
}

export function untrackDetachedChildPid(pid: number): void {
  trackedPids.delete(pid);
}

export function getTrackedPidCount(): number {
  return trackedPids.size;
}

export function isPidTracked(pid: number): boolean {
  return trackedPids.has(pid);
}

/** Signal-0 probe (không gửi tín hiệu): true = còn sống; EPERM (sống nhưng không phải con ta) cũng giữ — bảo thủ, không bao giờ đuổi pid sống. */
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as Record<string, unknown>)["code"])
      : undefined;
    return code !== "ESRCH";
  }
}

/** Evict các pid đã chết (ESRCH) khỏi trackedPids. Trả về số pid đã evict. */
export function sweepTrackedPids(): number {
  let removed = 0;
  for (const pid of trackedPids) {
    if (!isPidAlive(pid)) {
      trackedPids.delete(pid);
      removed += 1;
    }
  }
  return removed;
}