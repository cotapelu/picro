// terminal-utils — tiện ích terminal cấp thấp (tách từ Terminal.ts).
// Chứa: interface Terminal, hằng số, hàm parse/normalize chuỗi terminal,
// hàm kiểm tra Apple Terminal, hàm xử lý kích thước màn hình.
// Không chứa class ProcessTerminal — class đó ở terminal-base.ts / Terminal.ts.
// eslint-disable no-undef -- Node.js globals (process, etc.)

import { type ProgramStatus } from "./ProgramStatus.js";
import { type TerminalColors } from "./TerminalColors.js";

export const TERMINAL_PROGRESS_KEEPALIVE_MS = 1000;
export const TERMINAL_PROGRESS_ACTIVE_SEQUENCE = "\x1b]9;4;3\x07";
export const TERMINAL_PROGRESS_CLEAR_SEQUENCE = "\x1b]9;4;0\x07";
export const NATIVE_SHIFT_ENTER_SEQUENCE = "\x1b[13;2u";
export const DESIRED_KITTY_KEYBOARD_PROTOCOL_FLAGS = 7;
export const KEYBOARD_PROTOCOL_RESPONSE_FRAGMENT_TIMEOUT_MS = 150;
export const KITTY_KEYBOARD_PROTOCOL_QUERY = `\x1b[>${DESIRED_KITTY_KEYBOARD_PROTOCOL_FLAGS}u\x1b[?u`;
export const DEVICE_ATTRIBUTES_QUERY = "\x1b[c";

export const DRAIN_MAX_MS = 1000;
export const IDLE_TIMEOUT_MS = 50;
export const DEFAULT_COLUMNS = 80;
export const DEFAULT_ROWS = 24;
export const LOOP_LIMIT = 16;

export type KeyboardProtocolNegotiationSequence =
  | { type: "kitty-flags"; flags: number }
  | { type: "device-attributes" };

export function parseKeyboardProtocolNegotiationSequence(
  sequence: string,
): KeyboardProtocolNegotiationSequence | undefined {
  const kittyFlags = sequence.match(/^\x1b\[\?(\d+)u$/);
  if (kittyFlags) {
    const flagsRaw = kittyFlags[1];
    if (flagsRaw === undefined) return undefined;
    return { type: "kitty-flags", flags: Number.parseInt(flagsRaw, 10) };
  }
  if (/^\x1b\[\?[\d;]*c$/.test(sequence)) {
    return { type: "device-attributes" };
  }
  // eslint-disable-next-line no-undefined
  return undefined;
}

export function isKeyboardProtocolNegotiationSequencePrefix(sequence: string): boolean {
  return sequence === "\x1b[" || /^\x1b\[\?[\d;]*$/.test(sequence);
}

export function isAppleTerminalSession(): boolean {
  return process.platform === "darwin" && process.env["TERM_PROGRAM"] === "Apple_Terminal";
}

/**
 * Refresh terminal dimensions on POSIX platforms by sending SIGWINCH to this process.
 * Best-effort: some environments (restricted seccomp or LSM policies) return EACCES
 * for `kill(2)`; in that case the dimensions refresh is skipped rather than crashing.
 */
export function refreshTerminalDimensions(): void {
  if (process.platform === "win32" || process.pid <= 0) return;
  try {
    process.kill(process.pid, "SIGWINCH");
  } catch {
    // Signal delivery not permitted in this environment; ignore.
  }
}

// Some Apple Terminal setups send ESC+CR (Alt+Enter) for Shift+Enter (#11559).
export function isNativeShiftEnterCandidate(data: string): boolean {
  return data === "\r" || data === "\x1b\r";
}

export function normalizeNativeShiftEnterInput(
  data: string,
  shouldDetectNativeShiftEnter: boolean,
  isShiftPressed: boolean,
): string {
  if (shouldDetectNativeShiftEnter && isNativeShiftEnterCandidate(data) && isShiftPressed) {
    return NATIVE_SHIFT_ENTER_SEQUENCE;
  }
  return data;
}

export function normalizeAppleTerminalInput(data: string, isAppleTerminal: boolean, isShiftPressed: boolean): string {
  return normalizeNativeShiftEnterInput(data, isAppleTerminal, isShiftPressed);
}

/**
 * Minimal terminal interface for TUI
 */
export interface Terminal {
  // Start the terminal with input and resize handlers
  start(onInput: (data: string) => void, onResize: () => void): void;

  // Stop the terminal and restore state
  stop(): void;

  /**
   * Synchronously restore terminal modes from a process `exit` handler when stop() did not run.
   * Writes `before`, then this terminal's own mode resets, then `after`.
   */
  restoreOnExit?(before: string, after: string): void;

  /**
   * Drain stdin before exiting to prevent Kitty key release events from
   * leaking to the parent shell over slow SSH connections.
   * @param maxMs - Maximum time to drain (default: 1000ms)
   * @param idleMs - Exit early if no input arrives within this time (default: 50ms)
   */
  drainInput(maxMs?: number, idleMs?: number): Promise<void>;

  // Write output to terminal
  write(data: string): void;

  // Get terminal dimensions
  get columns(): number;
  get rows(): number;

  // Whether Kitty keyboard protocol is active
  get kittyProtocolActive(): boolean;

  // Whether modifyOtherKeys fallback is active
  get modifyOtherKeysActive(): boolean;

  // Cursor positioning (relative to current position)
  moveBy(lines: number): void; // Move cursor up (negative) or down (positive) by N lines

  // Cursor visibility
  hideCursor(): void; // Hide the cursor
  showCursor(): void; // Show the cursor

  // Clear operations
  clearLine(): void; // Clear current line
  clearFromCursor(): void; // Clear from cursor to end of screen
  clearScreen(): void; // Clear entire screen and move cursor to (0,0)

  // Title operations
  setTitle(title: string): void; // Set terminal window title

  // Progress indicator (OSC 9;4)
  setProgress(active: boolean): void;

  /**
   * Report what the program is doing (OSC 7501). Sent only to terminals that support it; the latest
   * status is re-sent when support is confirmed or the terminal restarts.
   */
  setProgramStatus(status: ProgramStatus): void;

  // Terminal color query
  queryTerminalColors(options: { timeoutMs: number; onLateReply?: (colors: TerminalColors) => void }): Promise<TerminalColors>;
  setTerminalColorSchemeNotifications(enabled: boolean): void;
  onTerminalColorSchemeChange(listener: (scheme: 'dark' | 'light') => void): () => void;
}

export const DEFAULT_ESCAPE_TIMEOUT_MS = 10;
export const DEFAULT_SSH_ESCAPE_TIMEOUT_MS = 100;

/**
 * Resolve how long to wait for the rest of an escape sequence before
 * dispatching a lone ESC as the Escape key. Legacy Alt+key input is ESC plus
 * another byte, so high-latency transports need a longer reassembly window.
 */
export function resolveEscapeTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env['PI_TUI_ESC_TIMEOUT']);
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  if (env['SSH_CONNECTION'] || env['SSH_TTY']) {
    return DEFAULT_SSH_ESCAPE_TIMEOUT_MS;
  }
  return DEFAULT_ESCAPE_TIMEOUT_MS;
}
