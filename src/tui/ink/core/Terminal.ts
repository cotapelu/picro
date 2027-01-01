// Terminal - tương tác terminal thật qua process.stdin/stdout
// Class ProcessTerminal extends ProcessTerminalBase (terminal-base.ts).
// Utility functions + interface Terminal ở terminal-utils.ts.
// eslint-disable no-undef,no-undefined -- Node.js globals (process, setInterval, etc.)

import { ProcessTerminalBase } from "./terminal-base.js";
import {
  DEFAULT_ESCAPE_TIMEOUT_MS,
  DEFAULT_SSH_ESCAPE_TIMEOUT_MS,
  DRAIN_MAX_MS,
  IDLE_TIMEOUT_MS,
  DEFAULT_COLUMNS,
  DEFAULT_ROWS,
  LOOP_LIMIT,
  TERMINAL_PROGRESS_KEEPALIVE_MS,
  TERMINAL_PROGRESS_ACTIVE_SEQUENCE,
  TERMINAL_PROGRESS_CLEAR_SEQUENCE,
  // re-export utility functions
  parseKeyboardProtocolNegotiationSequence,
  isKeyboardProtocolNegotiationSequencePrefix,
  isAppleTerminalSession,
  refreshTerminalDimensions,
  isNativeShiftEnterCandidate,
  normalizeNativeShiftEnterInput,
  normalizeAppleTerminalInput,
  resolveEscapeTimeoutMs,
  type KeyboardProtocolNegotiationSequence,
} from "./terminal-utils.js";
import { formatProgramStatus, type ProgramStatus } from "./ProgramStatus.js";

// Re-export for backward compatibility
export type { Terminal } from "./terminal-utils.js";
export {
  DEFAULT_ESCAPE_TIMEOUT_MS,
  DEFAULT_SSH_ESCAPE_TIMEOUT_MS,
  DRAIN_MAX_MS,
  IDLE_TIMEOUT_MS,
  DEFAULT_COLUMNS,
  DEFAULT_ROWS,
  LOOP_LIMIT,
  parseKeyboardProtocolNegotiationSequence,
  isKeyboardProtocolNegotiationSequencePrefix,
  isAppleTerminalSession,
  refreshTerminalDimensions,
  isNativeShiftEnterCandidate,
  normalizeNativeShiftEnterInput,
  normalizeAppleTerminalInput,
  resolveEscapeTimeoutMs,
  type KeyboardProtocolNegotiationSequence,
};

/**
 * Real terminal using process.stdin/stdout
 */
export class ProcessTerminal extends ProcessTerminalBase {
  // UI methods (thin overrides, state lives in ProcessTerminalBase)

  moveBy(lines: number): void {
    if (lines > 0) {
      // Move down
      process.stdout.write(`\x1b[${lines}B`);
    } else if (lines < 0) {
      // Move up
      process.stdout.write(`\x1b[${-lines}A`);
    }
    // lines === 0: no movement
  }

  hideCursor(): void {
    process.stdout.write("\x1b[?25l");
  }

  showCursor(): void {
    process.stdout.write("\x1b[?25h");
  }

  clearLine(): void {
    process.stdout.write("\x1b[K");
  }

  clearFromCursor(): void {
    process.stdout.write("\x1b[J");
  }

  clearScreen(): void {
    process.stdout.write("\x1b[2J\x1b[H"); // Clear screen and move to home (1,1)
  }

  setTitle(title: string): void {
    // OSC 0;title BEL - set terminal window title. A BEL or ESC in the title would end the sequence early and
    // send the rest to the terminal as escape sequences (session names come from session files).
    process.stdout.write(`\x1b]0;${title.replace(/[\r\n\t]/g, " ")}\x07`);
  }

  // Progress / program-status methods (moved here to keep terminal-base.ts under 500 lines)

  setProgress(active: boolean): void {
    if (active) {
      // OSC 9;4;3 - indeterminate progress
      process.stdout.write(TERMINAL_PROGRESS_ACTIVE_SEQUENCE);
      if (!this.progressInterval) {
        this.progressInterval = setInterval(() => {
          process.stdout.write(TERMINAL_PROGRESS_ACTIVE_SEQUENCE);
        }, TERMINAL_PROGRESS_KEEPALIVE_MS);
      }
    } else {
      this.clearProgressInterval();
      // OSC 9;4;0 - clear progress
      process.stdout.write(TERMINAL_PROGRESS_CLEAR_SEQUENCE);
    }
  }

  setProgramStatus(status: ProgramStatus): void {
    // eslint-disable-next-line no-undefined
    this.programStatus = status.state === "clear" ? undefined : status;
    if (this.programStatusSupported) process.stdout.write(formatProgramStatus(status));
  }

  setTerminalColorSchemeNotifications(enabled: boolean): void {
    this.colorSchemeNotificationsEnabled = enabled;
    if (enabled) {
      process.stdout.write("\x1b[?997h");
    } else {
      process.stdout.write("\x1b[?997l");
    }
  }

  onTerminalColorSchemeChange(listener: (scheme: 'dark' | 'light') => void): () => void {
    this.colorSchemeListeners.add(listener);
    return () => {
      this.colorSchemeListeners.delete(listener);
    };
  }

  invalidate(): void {
    // Force re-query of terminal colors
    this.terminalColors = {};
    void this.queryTerminalColors({ timeoutMs: 100 });
  }

  requestRender(): void {
    this.renderCallback?.();
  }

  setRenderCallback(callback: () => void): void {
    this.renderCallback = callback;
  }
}
