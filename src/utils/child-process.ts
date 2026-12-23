// SPDX-License-Identifier: Apache-2.0
/**
 * Child Process Utils - Wait for child process
 *
 * Học từ legacy mà KHÔNG copy code:
 * - waitForChildProcess - wait for process to exit without hanging
 */

import type { ChildProcess } from "node:child_process";

const EXIT_STDIO_GRACE_MS = 100;

type ChildProcessHandlers = {
  settled: boolean;
  exited: boolean;
  exitCode: number | null;
  postExitTimer: ReturnType<typeof setTimeout> | undefined;
  stdoutEnded: boolean;
  stderrEnded: boolean;
};

type HandlerContext = {
  state: ChildProcessHandlers;
  child: ChildProcess;
  resolve: (code: number | null) => void;
  reject: (err: Error) => void;
};

function cleanup(ctx: HandlerContext): void {
  if (ctx.state.postExitTimer) {
    clearTimeout(ctx.state.postExitTimer);
    ctx.state.postExitTimer = undefined;
  }
  ctx.child.removeListener("error", onError);
  ctx.child.removeListener("exit", onExit);
  ctx.child.removeListener("close", onClose);
  ctx.child.stdout?.removeListener("end", onStdoutEnd);
  ctx.child.stderr?.removeListener("end", onStderrEnd);
}

function finalize(ctx: HandlerContext, code: number | null): void {
  if (ctx.state.settled) return;
  ctx.state.settled = true;
  cleanup(ctx);
  ctx.child.stdout?.destroy();
  ctx.child.stderr?.destroy();
  ctx.resolve(code);
}

function maybeFinalizeAfterExit(ctx: HandlerContext): void {
  if (!ctx.state.exited || ctx.state.settled) return;
  if (ctx.state.stdoutEnded && ctx.state.stderrEnded) {
    finalize(ctx, ctx.state.exitCode);
  }
}

function onStdoutEnd(ctx: HandlerContext): void {
  ctx.state.stdoutEnded = true;
  maybeFinalizeAfterExit(ctx);
}

function onStderrEnd(ctx: HandlerContext): void {
  ctx.state.stderrEnded = true;
  maybeFinalizeAfterExit(ctx);
}

function onError(ctx: HandlerContext, err: Error): void {
  if (ctx.state.settled) return;
  ctx.state.settled = true;
  cleanup(ctx);
  ctx.reject(err);
}

function onExit(ctx: HandlerContext, code: number | null): void {
  ctx.state.exited = true;
  ctx.state.exitCode = code;
  maybeFinalizeAfterExit(ctx);
  if (!ctx.state.settled) {
    ctx.state.postExitTimer = setTimeout(() => finalize(ctx, code), EXIT_STDIO_GRACE_MS);
  }
}

function onClose(ctx: HandlerContext, code: number | null): void {
  finalize(ctx, code);
}

function createChildProcessHandlers(
  child: ChildProcess,
  resolve: (code: number | null) => void,
  reject: (err: Error) => void,
): ChildProcessHandlers {
  const state: ChildProcessHandlers = {
    settled: false,
    exited: false,
    exitCode: null,
    postExitTimer: undefined,
    stdoutEnded: child.stdout === null,
    stderrEnded: child.stderr === null,
  };

  const ctx: HandlerContext = { state, child, resolve, reject };

  child.stdout?.once("end", () => onStdoutEnd(ctx));
  child.stderr?.once("end", () => onStderrEnd(ctx));
  child.once("error", (err) => onError(ctx, err));
  child.once("exit", (code) => onExit(ctx, code));
  child.once("close", (code) => onClose(ctx, code));

  return state;
}

export function waitForChildProcess(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    createChildProcessHandlers(child, resolve, reject);
  });
}