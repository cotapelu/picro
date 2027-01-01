// SPDX-License-Identifier: Apache-2.0
/**
 * Clipboard cho AgentSessionRuntime (tách từ agent-session-runtime.ts —
 * Iteration 93, max-lines-per-function). Hành vi giữ nguyên F-20.
 */
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

/** Timeout lệnh clipboard native (ms) — cùng giá trị với utils/clipboard.ts. */
const CLIPBOARD_EXEC_TIMEOUT_MS = 2000;

/**
 * Thử clipboardy; thất bại → fallback lệnh native (clip / pbcopy / xclip).
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  // Dynamic import to avoid adding dependency if not used
  try {
    const clipboardy = await import("clipboardy");
    await clipboardy.default.write(text);
    return;
  } catch {
    // Fallback to native commands — F-20 (AUDIT.md): nội dung đi qua STDIN,
    // KHÔNG nội suy vào chuỗi lệnh. Bản cũ `echo ${JSON.stringify(text)} | clip`
    // cho phép injection: JSON.stringify không escape $(...) / backtick, nên
    // text chứa chúng sẽ thực thi lệnh khi shell chạy.
  }
  await copyTextToClipboardNative(text);
}

/** Fallback native: win32 clip; CI chỉ log; Unix pbcopy → xclip. */
async function copyTextToClipboardNative(text: string): Promise<void> {
  const isWin = process.platform === "win32";
  if (isWin) {
    const { execSync } = await import("node:child_process");
    execSync("clip", { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: CLIPBOARD_EXEC_TIMEOUT_MS });
    return;
  }

  const { execSync } = await import("node:child_process");
  if (process.env["CI"]) {
    // In CI, clipboard may not work; just log
    logger.info(`[clipboard] ${text}`);
    return;
  }
  try {
    execSync("pbcopy", { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: CLIPBOARD_EXEC_TIMEOUT_MS });
  } catch {
    try {
      execSync("xclip -selection clipboard", { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: CLIPBOARD_EXEC_TIMEOUT_MS });
    } catch {
      logger.warn("Clipboard not available");
    }
  }
}