// terminal-base — ProcessTerminalBase class (tách từ Terminal.ts).
// Chứa toàn bộ state + method chính của ProcessTerminal.
// ProcessTerminal (trong Terminal.ts) extends class này.
// eslint-disable no-undef,no-undefined -- Node.js globals (process, setInterval, etc.)

import * as fs from "node:fs";
import { StdinBuffer } from "./StdinBuffer.js";
import { setKittyProtocolActive } from "./Keys.js";
import { isNativeModifierPressed } from "./NativeModifiers.js";
import { getNativePlatformHelper } from "./NativePlatform.js";
import {
  isProgramStatusReply,
  PROGRAM_STATUS_QUERY,
  formatProgramStatus,
  type ProgramStatus,
} from "./ProgramStatus.js";
import { type TerminalColors } from "./TerminalColors.js";
import {
  DRAIN_MAX_MS,
  IDLE_TIMEOUT_MS,
  DEFAULT_COLUMNS,
  DEFAULT_ROWS,
  KEYBOARD_PROTOCOL_RESPONSE_FRAGMENT_TIMEOUT_MS,
  KITTY_KEYBOARD_PROTOCOL_QUERY,
  DEVICE_ATTRIBUTES_QUERY,
  LOOP_LIMIT,
  TERMINAL_PROGRESS_CLEAR_SEQUENCE,
  isAppleTerminalSession,
  isNativeShiftEnterCandidate,
  normalizeNativeShiftEnterInput,
  resolveEscapeTimeoutMs,
  isKeyboardProtocolNegotiationSequencePrefix,
  parseKeyboardProtocolNegotiationSequence,
  type KeyboardProtocolNegotiationSequence,
} from "./terminal-utils.js";

export class ProcessTerminalBase {
  private wasRaw = false;
  private inputHandler?: (data: string) => void;
  private resizeHandler?: () => void;
  private _kittyProtocolActive = false;
  private _modifyOtherKeysActive = false;
  private keyboardProtocolPushed = false;
  /** DA1 replies owed to keyboard protocol queries. Later DA1 replies answer other queries and are forwarded. */
  private pendingKeyboardProtocolDeviceAttributes = 0;
  private keyboardProtocolNegotiationBuffer = "";
  private keyboardProtocolBufferFlushTimer?: ReturnType<typeof setTimeout>;
  private stdinBuffer?: StdinBuffer;
  private stdinDataHandler?: (data: string) => void;
  protected progressInterval?: ReturnType<typeof setInterval>;
  /** Latest program status, kept across stop() so start() can report it again. */
  protected programStatus?: ProgramStatus;
  /** Whether the terminal confirmed OSC 7501 support since the last start(), or `PI_PROGRAM_STATUS=1`. */
  protected programStatusSupported = false;
  /** The support query was sent and its DA1 sentinel has not arrived yet. */
  private programStatusQueryPending = false;
  private writeLogPath: string;

  // Terminal color query
  protected colorSchemeListeners: Set<(scheme: 'dark' | 'light') => void> = new Set();
  protected colorSchemeNotificationsEnabled = false;
  private colorQueryResolve?: (colors: TerminalColors) => void;
  private colorQueryTimeout?: ReturnType<typeof setTimeout>;
  protected terminalColors: TerminalColors = {};
  protected renderCallback?: () => void;

  constructor(logPath = process.env["PI_TUI_WRITE_LOG"] ?? "") {
    this.writeLogPath = logPath;
  }

  get kittyProtocolActive(): boolean {
    return this._kittyProtocolActive;
  }

  get modifyOtherKeysActive(): boolean {
    return this._modifyOtherKeysActive;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    if (this.stdinDataHandler) {
      this.inputHandler = onInput;
      this.resizeHandler = onResize;
      return;
    }

    this.inputHandler = onInput;
    this.resizeHandler = onResize;

    // Save previous state and enable raw mode
    this.wasRaw = process.stdin.isRaw || false;
    if (process.stdin.setRawMode) {
      process.stdin.setRawMode(true);
    }
    process.stdin.setEncoding("utf8");
    process.stdin.resume();

    // Enable bracketed paste mode - terminal will wrap pastes in \x1b[200~ ... \x1b[201~
    process.stdout.write("\x1b[?2004h");

    // Set up resize handler immediately
    process.stdout.on("resize", this.resizeHandler);

    // Refresh terminal dimensions - they may be stale after suspend/resume.
    // (SIGWINCH is lost while process is stopped). Unix only, best-effort.
    if (process.platform !== "win32" && process.pid > 0) {
      try {
        process.kill(process.pid, "SIGWINCH");
      } catch {
        // Signal delivery not permitted in this environment; ignore.
      }
    }

    // On Windows, enable ENABLE_VIRTUAL_TERMINAL_INPUT so the console sends
    // VT escape sequences (e.g. \x1b[Z for Shift+Tab) instead of raw console
    // events that lose modifier information. Must run AFTER setRawMode(true)
    // since that resets console mode flags.
    this.enableWindowsVTInput();

    // Query Kitty keyboard protocol and fall back to modifyOtherKeys when DA confirms no Kitty response.
    this.queryAndEnableKittyProtocol();
  }

  stop(): void {
    this.clearProgressIntervalAndStatus();
    this.disableKeyboardAndKittyProtocol();
    this.cleanupStdinAndHandlers();
    this.restoreRawMode();
  }

  async drainInput(maxMs = DRAIN_MAX_MS, idleMs = IDLE_TIMEOUT_MS): Promise<void> {
    const shouldDisableKittyProtocol = this.keyboardProtocolPushed || this._kittyProtocolActive;
    this.clearKeyboardProtocolNegotiationBuffer();

    // Disable Kitty keyboard protocol first so any late key releases
    // do not generate new Kitty escape sequences.
    if (shouldDisableKittyProtocol) {
      process.stdout.write("\x1b[<u");
      this.keyboardProtocolPushed = false;
      this._kittyProtocolActive = false;
      setKittyProtocolActive(false);
    }
    this.disableModifyOtherKeys();

    const previousHandler = this.inputHandler;
    this.inputHandler = undefined;

    let lastDataTime = Date.now();
    const onData = () => {
      lastDataTime = Date.now();
    };

    process.stdin.on("data", onData);
    const endTime = Date.now() + maxMs;

    try {
      while (true) {
        const now = Date.now();
        const timeLeft = endTime - now;
        if (timeLeft <= 0) break;
        if (now - lastDataTime >= idleMs) break;
        await new Promise((resolve) => setTimeout(resolve, Math.min(idleMs, timeLeft)));
      }
    } finally {
      process.stdin.removeListener("data", onData);
      this.inputHandler = previousHandler;
    }
  }

  restoreOnExit(before: string, after: string): void {
    let sequence = before;
    if (this.progressInterval) sequence += TERMINAL_PROGRESS_CLEAR_SEQUENCE;
    sequence += "\x1b[?2004l";
    if (this.keyboardProtocolPushed || this._kittyProtocolActive) sequence += "\x1b[<u";
    if (this._modifyOtherKeysActive) sequence += "\x1b[>4;0m";
    sequence += after;
    try {
      // process.stdout.write() may be asynchronous (e.g. Windows TTYs) and would not flush during exit.
      const fd = typeof process.stdout.fd === "number" ? process.stdout.fd : 1;
      fs.writeSync(fd, sequence);
    } catch {
      // The terminal may already be gone.
    }
  }

  write(data: string): void {
    process.stdout.write(data);
    if (this.writeLogPath) {
      try {
        fs.appendFileSync(this.writeLogPath, data, { encoding: "utf8" });
      } catch {
        // Ignore logging errors
      }
    }
  }

  get columns(): number {
    return process.stdout.columns || Number(process.env["COLUMNS"]) || DEFAULT_COLUMNS;
  }

  get rows(): number {
    return process.stdout.rows || Number(process.env["LINES"]) || DEFAULT_ROWS;
  }

  // ---- Private helpers ------------------------------------------------------

  private setupStdinBuffer(): void {
    this.stdinBuffer = new StdinBuffer({ escapeTimeout: resolveEscapeTimeoutMs() });

    // Forward individual sequences to the input handler
    this.stdinBuffer.on("data", (sequence) => {
      if (isProgramStatusReply(sequence)) {
        if (this.programStatusQueryPending) {
          this.programStatusQueryPending = false;
          this.programStatusSupported = true;
          this.writeProgramStatus();
        }
        return;
      }
      const negotiation = this.readKeyboardProtocolNegotiationSequence(sequence);
      if (negotiation === "pending") {
        this.scheduleKeyboardProtocolNegotiationBufferFlush();
        return; // Wait briefly for the rest of a split Kitty response.
      }
      if (negotiation && this.handleKeyboardProtocolNegotiationSequence(negotiation.parsed)) {
        return;
      }

      this.forwardInputSequence(negotiation?.sequence ?? sequence);
    });

    // Re-wrap paste content with bracketed paste markers for existing editor handling
    this.stdinBuffer.on("paste", (content) => {
      if (this.inputHandler) {
        this.inputHandler(`\x1b[200~${content}\x1b[201~`);
      }
    });

    // Handler that pipes stdin data through the buffer
    this.stdinDataHandler = (data: string) => {
      if (this.stdinBuffer !== undefined) {
        this.stdinBuffer.process(data);
      }
    };
  }

  private queryAndEnableKittyProtocol(): void {
    this.setupStdinBuffer();
    if (this.stdinDataHandler !== undefined) {
      process.stdin.on("data", this.stdinDataHandler);
    }
    this.keyboardProtocolPushed = true;
    this.pendingKeyboardProtocolDeviceAttributes += 1;
    this.clearKeyboardProtocolNegotiationBuffer();
    const programStatusOverride = process.env["PI_PROGRAM_STATUS"];
    this.programStatusSupported = programStatusOverride === "1";
    this.programStatusQueryPending = programStatusOverride !== "1" && programStatusOverride !== "0";
    const programStatusQuery = this.programStatusQueryPending ? PROGRAM_STATUS_QUERY : "";
    process.stdout.write(`${KITTY_KEYBOARD_PROTOCOL_QUERY}${programStatusQuery}${DEVICE_ATTRIBUTES_QUERY}`);
    this.writeProgramStatus();
  }

  private handleKeyboardProtocolNegotiationSequence(
    negotiationSequence: KeyboardProtocolNegotiationSequence,
  ): boolean {
    this.clearKeyboardProtocolNegotiationBuffer();
    if (negotiationSequence.type === "device-attributes") {
      if (this.pendingKeyboardProtocolDeviceAttributes === 0) return false;
      this.pendingKeyboardProtocolDeviceAttributes -= 1;
      // The last owed DA answers the latest query, which got no program status reply first. Earlier DA
      // replies belong to queries from before a restart.
      if (this.pendingKeyboardProtocolDeviceAttributes === 0) this.programStatusQueryPending = false;
    }
    if (negotiationSequence.type === "kitty-flags") {
      if (negotiationSequence.flags !== 0) {
        this.disableModifyOtherKeys();
        if (!this._kittyProtocolActive) {
          this._kittyProtocolActive = true;
          setKittyProtocolActive(true);
        }
      } else {
        this.enableModifyOtherKeys();
      }
      return true;
    }

    if (!this._kittyProtocolActive) {
      this.enableModifyOtherKeys();
    }
    return true;
  }

  /** Returns the parsed negotiation reply with its full (possibly reassembled) sequence. */
  private readKeyboardProtocolNegotiationSequence(
    sequence: string,
  ): { parsed: KeyboardProtocolNegotiationSequence; sequence: string } | "pending" | undefined {
    if (this.keyboardProtocolNegotiationBuffer) {
      const bufferedSequence = this.keyboardProtocolNegotiationBuffer + sequence;
      const negotiationSequence = parseKeyboardProtocolNegotiationSequence(bufferedSequence);
      if (negotiationSequence) {
        this.clearKeyboardProtocolNegotiationBuffer();
        return { parsed: negotiationSequence, sequence: bufferedSequence };
      }
      if (isKeyboardProtocolNegotiationSequencePrefix(bufferedSequence)) {
        this.setKeyboardProtocolNegotiationBuffer(bufferedSequence);
        return "pending";
      }
      this.flushKeyboardProtocolNegotiationBufferAsInput();
    }

    const negotiationSequence = parseKeyboardProtocolNegotiationSequence(sequence);
    if (negotiationSequence) return { parsed: negotiationSequence, sequence };
    if (isKeyboardProtocolNegotiationSequencePrefix(sequence)) {
      this.setKeyboardProtocolNegotiationBuffer(sequence);
      return "pending";
    }
    return undefined;
  }

  private setKeyboardProtocolNegotiationBuffer(sequence: string): void {
    this.clearKeyboardProtocolNegotiationBufferFlushTimer();
    this.keyboardProtocolNegotiationBuffer = sequence;
  }

  private clearKeyboardProtocolNegotiationBuffer(): void {
    this.clearKeyboardProtocolNegotiationBufferFlushTimer();
    this.keyboardProtocolNegotiationBuffer = "";
  }

  private flushKeyboardProtocolNegotiationBufferAsInput(): void {
    if (!this.keyboardProtocolNegotiationBuffer) return;
    const sequence = this.keyboardProtocolNegotiationBuffer;
    this.clearKeyboardProtocolNegotiationBuffer();
    this.forwardInputSequence(sequence);
  }

  private scheduleKeyboardProtocolNegotiationBufferFlush(): void {
    if (!this.keyboardProtocolNegotiationBuffer || this.keyboardProtocolBufferFlushTimer) return;
    this.keyboardProtocolBufferFlushTimer = setTimeout(() => {
      this.keyboardProtocolBufferFlushTimer = undefined;
      this.flushKeyboardProtocolNegotiationBufferAsInput();
    }, KEYBOARD_PROTOCOL_RESPONSE_FRAGMENT_TIMEOUT_MS);
  }

  private clearKeyboardProtocolNegotiationBufferFlushTimer(): void {
    if (!this.keyboardProtocolBufferFlushTimer) return;
    clearTimeout(this.keyboardProtocolBufferFlushTimer);
    this.keyboardProtocolBufferFlushTimer = undefined;
  }

  private forwardInputSequence(sequence: string): void {
    if (!this.inputHandler) return;
    const shouldDetectNativeShiftEnter =
      isNativeShiftEnterCandidate(sequence) && (isAppleTerminalSession() || process.platform === "win32");
    const input = normalizeNativeShiftEnterInput(
      sequence,
      shouldDetectNativeShiftEnter,
      shouldDetectNativeShiftEnter && isNativeModifierPressed("shift"),
    );
    this.inputHandler(input);
  }

  private enableModifyOtherKeys(): void {
    if (this._kittyProtocolActive || this._modifyOtherKeysActive) return;
    process.stdout.write("\x1b[>4;2m");
    this._modifyOtherKeysActive = true;
  }

  private disableModifyOtherKeys(): void {
    if (!this._modifyOtherKeysActive) return;
    process.stdout.write("\x1b[>4;0m");
    this._modifyOtherKeysActive = false;
  }

  private enableWindowsVTInput(): void {
    if (process.platform !== "win32") return;
    try {
      const helper = getNativePlatformHelper?.();
      helper?.enableVirtualTerminalInput?.();
    } catch {
      // Native helper not available — Shift+Tab won't be distinguishable from Tab.
    }
  }

  private clearProgressIntervalAndStatus(): void {
    if (this.clearProgressInterval()) {
      process.stdout.write(TERMINAL_PROGRESS_CLEAR_SEQUENCE);
    }
    if (this.programStatusSupported && this.programStatus) {
      process.stdout.write(formatProgramStatus({ state: "clear" }));
    }
    this.programStatusSupported = false;
    this.programStatusQueryPending = false;
  }

  private disableKeyboardAndKittyProtocol(): void {
    // Disable bracketed paste mode
    process.stdout.write("\x1b[?2004l");

    const shouldDisableKittyProtocol = this.keyboardProtocolPushed || this._kittyProtocolActive;
    this.clearKeyboardProtocolNegotiationBuffer();

    if (shouldDisableKittyProtocol) {
      process.stdout.write("\x1b[<u");
      this.keyboardProtocolPushed = false;
      this._kittyProtocolActive = false;
      setKittyProtocolActive(false);
    }
    this.disableModifyOtherKeys();
  }

  private cleanupStdinAndHandlers(): void {
    // Clean up StdinBuffer
    if (this.stdinBuffer) {
      this.stdinBuffer.destroy();
      this.stdinBuffer = undefined;
    }

    // Remove event handlers
    if (this.stdinDataHandler) {
      process.stdin.removeListener("data", this.stdinDataHandler);
      this.stdinDataHandler = undefined;
    }
    this.inputHandler = undefined;
    if (this.resizeHandler) {
      process.stdout.removeListener("resize", this.resizeHandler);
      this.resizeHandler = undefined;
    }

    // Pause stdin to prevent any buffered input (e.g., Ctrl+D) from being
    // re-interpreted after raw mode is disabled. This fixes a race condition
    // where Ctrl+D could close the parent shell over SSH.
    process.stdin.pause();
  }

  private restoreRawMode(): void {
    // Restore raw mode state
    if (process.stdin.setRawMode) {
      process.stdin.setRawMode(this.wasRaw);
    }
  }

  private writeProgramStatus(): void {
    if (this.programStatusSupported && this.programStatus) {
      process.stdout.write(formatProgramStatus(this.programStatus));
    }
  }

  protected clearProgressInterval(): boolean {
    if (!this.progressInterval) return false;
    clearInterval(this.progressInterval);
    this.progressInterval = undefined;
    return true;
  }

  queryTerminalColors(options: { timeoutMs: number; onLateReply?: (colors: TerminalColors) => void }): Promise<TerminalColors> {
    return new Promise((_resolve, _reject) => {
      this.colorQueryResolve = _resolve;

      // Clear any existing timeout
      if (this.colorQueryTimeout) {
        clearTimeout(this.colorQueryTimeout);
      }

      // Set timeout
      this.colorQueryTimeout = setTimeout(() => {
        this.colorQueryTimeout = undefined;
        if (this.colorQueryResolve) {
          this.colorQueryResolve(this.terminalColors);
          this.colorQueryResolve = undefined;
        }
      }, options.timeoutMs);

      // Query foreground (OSC 10), background (OSC 11), and palette (OSC 4;0-15)
      process.stdout.write("\x1b]10;?\x07\x1b]11;?\x07");
      for (let i = 0; i < LOOP_LIMIT; i++) {
        process.stdout.write(`\x1b]4;${i};?\x07`);
      }

      // Also query color scheme (CSI ? 997)
      process.stdout.write("\x1b[?997n");

      // If onLateReply is provided, also set up a longer timeout for late replies
      if (options.onLateReply) {
        const onLateReply = options.onLateReply;
        setTimeout(() => {
          if (this.colorQueryResolve) {
            onLateReply(this.terminalColors);
          }
        }, options.timeoutMs * 5);
      }
    });
  }
}
