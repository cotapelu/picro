// SPDX-License-Identifier: Apache-2.0
/**
 * Bash Tool - Execute bash commands
 *
 * This tool allows the agent to execute shell commands.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { spawn, type ChildProcess } from "child_process";
import * as fs from "node:fs";
import { existsSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { tmpdir } from "os";
import { join } from "path";
import { truncateHead } from '../utils/truncate.js';
import { filterDangerousEnv } from '../utils/dangerous-env.js';
import type { ToolDefinition, ToolHandler, ToolContext } from '../agent/index.js';
// F-30: pid tracking → bash-pid-tracker.ts (iter 134); re-export giữ import surface cũ.
import { trackDetachedChildPid, untrackDetachedChildPid, sweepTrackedPids } from "./bash-pid-tracker.js";
export { trackDetachedChildPid, untrackDetachedChildPid, sweepTrackedPids, getTrackedPidCount, isPidTracked } from "./bash-pid-tracker.js";

const RANDOM_STRING_RADIX = 36;
const RANDOM_ID_START = 2;
const RANDOM_ID_END = 10;
const SIGNAL_EXIT_BASE = 128;
/** Extra bytes retained past the display limit so multi-byte boundaries stay intact. */
const OUTPUT_SLACK_BYTES = 4096;

/**
 * Generate a unique temp file path for bash output.
 */

/**
 * Default timeout in seconds
 */
const DEFAULT_TIMEOUT = 60;
const MS_PER_SECOND = 1000;

/**
 * Timeout bounds in seconds. The LLM controls `timeout`, so it must be clamped:
 * `timeout: 0`/NaN/negative used to disable the timeout entirely (`timeout > 0`
 * guard) and an absurd value could pin a process for days.
 */
const MIN_TIMEOUT_SECONDS = 1;
const MAX_TIMEOUT_SECONDS = 600;

/** Grace sau kill trước force-resolve — F-new (AUDIT.md): daemon setsid giữ pipe
 * mở chặn `close` (fire khi process thoát VÀ stdio streams đóng) → timeout không
 * ràng buộc được chờ; hết grace → resolve bằng dữ liệu đã có. */
const POST_KILL_GRACE_MS = 2000;

/**
 * Maximum output size in bytes
 */
const MAX_OUTPUT_BYTES = 100 * 1024; // 100KB

/**
 * Bash tool input type
 */
export interface BashToolInput {
  command: string;
  timeout?: number;
}

/**
 * Get shell configuration
 */
function getShellConfig(): { shell: string; args: string[] } {
  const isWindows = process.platform === "win32";
  return {
    shell: isWindows ? "cmd.exe" : "/bin/bash",
    args: isWindows ? ["/c"] : ["-c"],
  };
}

/**
 * Get shell environment — F-08 (AUDIT.md): lọc env nguy hiểm (NODE_OPTIONS,
 * LD_*, DYLD_*, BASH_ENV, SHELLOPTS/PS4...) trước khi trao cho tiến trình con.
 * Không lọc các biến cần thiết (PATH, HOME...) — bash tool vẫn chạy bình thường.
 */
function getShellEnv(): NodeJS.ProcessEnv {
  return filterDangerousEnv({ ...process.env });
}

/**
 * Kill process tree
 */
function killProcessTree(pid: number): void {
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", pid.toString(), "/T", "/F"], { shell: true });
    } else {
      // Kill process group
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        // If process group doesn't work, try direct kill
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Process may have already exited
        }
      }
    }
  } catch {
    // Ignore errors
  }
}

/**
 * Sanitize binary output — replace non-UTF8 / control sequences with placeholders.
 * Ported from the legacy bash-executor.ts so binary output (control chars, NUL,
 * ANSI escapes) never leaks raw into the LLM context.
 */
function sanitizeOutput(data: Buffer): string {
  try {
    const text = data.toString('utf8');
    if (text.includes('\x00') || (text.includes('\x1b[?') && text.length > 100)) {

      return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '?');
    }
    return text;
  } catch {
    return `[Binary output: ${data.length} bytes]`;
  }
}

/**
 * Format size for display
 */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * Truncate output to max size
 */

/**
 * Bash tool options
 */
export interface BashToolOptions {
  /** Working directory */
  cwd?: string;
  
  /** Maximum bytes to capture */
  maxBytes?: number;
}

/** Structured result of a bash run (public shape unchanged). */
export interface BashRunResult {
  output: string;
  exitCode: number | null;
  truncated: boolean;
  aborted: boolean;
  details: any;
}

/**
 * Mutable state of one bash run: accumulated output, byte counters, abort/timeout
 * flags, timeout handle and temp-file path. Passed through the helper functions
 * below so `executeBash` stays a thin orchestrator.
 */
interface BashRunContext {
  maxBytes: number;
  output: string;
  retainedBytes: number;
  totalBytes: number;
  aborted: boolean;
  timedOut: boolean;
  timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  graceTimeoutHandle: ReturnType<typeof setTimeout> | undefined;
  tempFilePath: string | undefined;
}

function createBashRunContext(maxBytes: number): BashRunContext {
  return {
    maxBytes,
    output: "",
    retainedBytes: 0,
    totalBytes: 0,
    aborted: false,
    timedOut: false,
    timeoutHandle: undefined,
    graceTimeoutHandle: undefined,
    tempFilePath: undefined,
  };
}

/** Clamp the LLM-supplied timeout into [MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS]. */
function resolveBashTimeout(rawTimeout: number | undefined): number {
  return typeof rawTimeout === "number" && Number.isFinite(rawTimeout)
    ? Math.min(Math.max(rawTimeout, MIN_TIMEOUT_SECONDS), MAX_TIMEOUT_SECONDS)
    : DEFAULT_TIMEOUT;
}

// Full-output backup to a temp file — mirrors legacy bash-executor.ts so
// users can still retrieve the complete result (e.g. exit status at the end
// of a long command) even when the in-memory output is truncated to head.
function ensureTempFile(ctx: BashRunContext): string | undefined {
  if (ctx.tempFilePath) return ctx.tempFilePath;
  const id = Math.random().toString(RANDOM_STRING_RADIX).slice(RANDOM_ID_START, RANDOM_ID_END);
  ctx.tempFilePath = join(tmpdir(), `pi-bash-${id}-${Date.now()}.log`);
  return ctx.tempFilePath;
}

// Bounded accumulation: only the head of the stream is kept in memory,
// because the final result is truncated from the head anyway. Without this
// cap a command like `yes` (or any huge output) grew the string until the
// process ran out of memory, even though maxBytes was only 100KB.
function appendOutputChunk(ctx: BashRunContext, data: Buffer): void {
  const text = sanitizeOutput(data);
  ctx.totalBytes += data.length;
  if (ctx.tempFilePath) {
    fs.writeFileSync(ctx.tempFilePath, Buffer.from(text, 'utf8'), { flag: 'a' });
    return;
  }
  if (ctx.retainedBytes < ctx.maxBytes + OUTPUT_SLACK_BYTES) {
    ctx.output += text;
    ctx.retainedBytes += data.length;
    return;
  }
  // Output just exceeded the head cap — create the temp file now and
  // backfill everything retained so far.
  const path = ensureTempFile(ctx);
  if (path !== undefined) {
    fs.writeFileSync(path, Buffer.from(ctx.output, 'utf8'), { flag: 'a' });
  }
}

/** Arm grace timer một lần — idempotent (timeout + abort cùng kill không arm hai lần). */
function armPostKillGrace(ctx: BashRunContext, forceResolve: () => void): void {
  if (ctx.graceTimeoutHandle) return;
  ctx.graceTimeoutHandle = setTimeout(forceResolve, POST_KILL_GRACE_MS);
}

function startBashTimeout(ctx: BashRunContext, timeoutSeconds: number, child: ChildProcess, forceResolve: () => void): void {
  if (timeoutSeconds <= 0) return;
  ctx.timeoutHandle = setTimeout(() => {
    ctx.timedOut = true;
    if (child.pid) {
      killProcessTree(child.pid);
    }
    armPostKillGrace(ctx, forceResolve);
  }, timeoutSeconds * MS_PER_SECOND);
}

function wireBashAbort(signal: AbortSignal | undefined, ctx: BashRunContext, child: ChildProcess, forceResolve: () => void): void {
  if (!signal) return;
  const onAbort = (): void => {
    ctx.aborted = true;
    if (child.pid) {
      killProcessTree(child.pid);
    }
    armPostKillGrace(ctx, forceResolve);
  };
  if (signal.aborted) {
    onAbort();
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
  }
}

/** Spawn the detached shell process and track its PID for cleanup. */
function spawnBashProcess(shell: string, args: string[], command: string, cwd: string): ChildProcess {
  sweepTrackedPids(); // F-30: evict pid chết khỏi set trước khi thêm pid mới
  const child = spawn(shell, [...args, command], {
    cwd,
    detached: true,
    env: getShellEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (child.pid) {
    trackDetachedChildPid(child.pid);
  }
  return child;
}

/** Clear the timeout + grace handles and untrack the PID (close/error paths). */
function releaseBashProcess(child: ChildProcess, ctx: BashRunContext): void {
  if (ctx.timeoutHandle) {
    clearTimeout(ctx.timeoutHandle);
  }
  if (ctx.graceTimeoutHandle) {
    clearTimeout(ctx.graceTimeoutHandle);
  }
  if (child.pid) {
    untrackDetachedChildPid(child.pid);
  }
}

/** Build the resolved payload: truncate head, resolve exit code (128+signum convention). */
function buildBashResult(ctx: BashRunContext, code: number | null, signal: NodeJS.Signals | null): BashRunResult {
  const truncateResult = truncateHead(ctx.output, { maxBytes: ctx.maxBytes });

  // A signal-killed shell reports a null exit code. Without the 128+signum
  // convention an aborted/timed-out command looked like a success with no
  // exit code at all, so the agent could not tell it had been killed.
  const resolvedExitCode = code ?? (signal ? SIGNAL_EXIT_BASE + (osConstants.signals[signal] ?? 0) : 1);

  return {
    output: truncateResult.content,
    exitCode: resolvedExitCode,
    truncated: truncateResult.truncated,
    aborted: ctx.aborted,
    details: {
      timedOut: ctx.timedOut,
      aborted: ctx.aborted,
      fullOutputLength: ctx.totalBytes,
      truncatedBytes: truncateResult.outputBytes,
      truncatedLines: truncateResult.outputLines,
      fullOutputPath: truncateResult.truncated && ctx.tempFilePath && fs.existsSync(ctx.tempFilePath) ? ctx.tempFilePath : undefined,
    },
  };
}

/**
 * Execute bash command.
 * Exported so AgentSession.executeBash (`!cmd` in the TUI) can run REAL bash
 * with structured results instead of the dead agent.executeBash delegation
 * that always returned {output:'', exitCode:1}.
 */
export async function executeBash(
  command: string,
  cwd: string,
  options: {
    timeout?: number;
    maxBytes?: number;
    signal?: AbortSignal;
  } = {}
): Promise<BashRunResult> {
  const { shell, args } = getShellConfig();
  if (!existsSync(cwd)) {
    throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
  }
  return runBashChild({
    shell,
    args,
    command,
    cwd,
    maxBytes: options.maxBytes ?? MAX_OUTPUT_BYTES,
    timeoutSeconds: resolveBashTimeout(options.timeout),
    signal: options.signal,
  });
}

/** Config đã resolve cho một lần chạy bash (extract để executeBash giữ ≤50 dòng — iter 134). */
interface BashRunConfig {
  shell: string;
  args: string[];
  command: string;
  cwd: string;
  maxBytes: number;
  timeoutSeconds: number;
  signal?: AbortSignal;
}

/** Promise body của một lần chạy bash: spawn + streams + timeout/abort + grace force-resolve. */
function runBashChild(config: BashRunConfig): Promise<BashRunResult> {
  const { shell, args, command, cwd, maxBytes, timeoutSeconds, signal } = config;
  return new Promise((resolve, reject) => {
    const ctx = createBashRunContext(maxBytes);
    let settled = false;
    /** F-new (AUDIT.md): force-resolve khi hết grace mà `close` chưa tới — shell
     * đã nhận SIGTERM nên báo 128+signum; PID giữ trong set cho sweep evict. */
    const forceResolve = (): void => {
      if (settled) return;
      settled = true;
      resolve(buildBashResult(ctx, null, "SIGTERM"));
    };
    const child = spawnBashProcess(shell, args, command, cwd);
    startBashTimeout(ctx, timeoutSeconds, child, forceResolve);

    // Collect stdout + stderr
    child.stdout?.on("data", (data: Buffer) => appendOutputChunk(ctx, data));
    child.stderr?.on("data", (data: Buffer) => appendOutputChunk(ctx, data));

    child.on("close", (code, closeSignal) => {
      releaseBashProcess(child, ctx);
      if (settled) return;
      settled = true;
      resolve(buildBashResult(ctx, code, closeSignal));
    });

    child.on("error", (error) => {
      releaseBashProcess(child, ctx);
      if (settled) return;
      settled = true;
      reject(error);
    });

    // Handle abort signal
    wireBashAbort(signal, ctx, child, forceResolve);
  });
}

/**
 * Create bash tool handler
 */
export function createBashHandler(cwd: string, options?: BashToolOptions): ToolHandler {
  const actualCwd = options?.cwd || cwd || process.cwd();
  const maxBytes = options?.maxBytes ?? MAX_OUTPUT_BYTES;
  
  return async (args: Record<string, unknown>, context?: ToolContext) => {
    const command = args['command'] as string;
    const timeout = args['timeout'] as number | undefined;
    
    if (!command || typeof command !== "string") {
      throw new Error("command is required");
    }
    
    try {
      const result = await executeBash(command, actualCwd, {
        timeout,
        maxBytes,
        signal: context?.signal,
      });
      
      const sizeInfo = formatSize(Buffer.byteLength(result.output, "utf-8"));
      
      let output = result.output.trim() || "(empty output)";
      
      if (result.truncated) {
        output += `\n\n[Output truncated, ${sizeInfo}]`;
      }
      
      if (result.details.timedOut) {
        output += "\n\n[Command timed out]";
      }
      
      if (result.aborted) {
        output += "\n\n[Command cancelled]";
      }
      
      if (result.exitCode !== null && result.exitCode !== 0) {
        output += `\n\n[Exit code: ${result.exitCode}]`;
      }
      
      return output;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return `Error: ${message}`;
    }
  };
}

/**
 * Create a bash tool definition.
 */
export function createBashToolDefinition(cwd: string, options?: BashToolOptions): ToolDefinition {
  return {
    name: "bash",
    description: "Execute shell commands. Use for git, npm, tests, file operations, and system tasks.",
    promptSnippet: "Run a shell command. Example: bash({ command: 'ls -la' })",
    promptGuides: [
      "Always provide the full command as a string",
      "Use absolute paths or relative paths from cwd",
      "Set timeout for long-running commands (max 60s)",
      "Check exit code from output",
    ],
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Bash command to execute",
        },
        timeout: {
          type: "number",
          description: "Timeout in seconds (optional, default: 60)",
        },
      },
      required: ["command"],
    },
    handler: createBashHandler(cwd, options),
  };
}

/**
 * Create a bash tool instance.
 */
export function createBashTool(cwd: string, options?: BashToolOptions) {
  const definition = createBashToolDefinition(cwd, options);
  
  return {
    ...definition,
    execute: definition.handler,
  };
}

/**
 * Check if result is a bash tool result
 */
export function isBashToolResult(result: unknown): boolean {
  // This is a simple check - could be enhanced
  return typeof result === "string" && result.length > 0;
}
