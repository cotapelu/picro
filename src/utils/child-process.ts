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

  const cleanup = () => {
    if (state.postExitTimer) {
      clearTimeout(state.postExitTimer);
      state.postExitTimer = undefined;
    }
    child.removeListener("error", onError);
    child.removeListener("exit", onExit);
    child.removeListener("close", onClose);
    child.stdout?.removeListener("end", onStdoutEnd);
    child.stderr?.removeListener("end", onStderrEnd);
  };

  const finalize = (code: number | null) => {
    if (state.settled) return;
    state.settled = true;
    cleanup();
    child.stdout?.destroy();
    child.stderr?.destroy();
    resolve(code);
  };

  const maybeFinalizeAfterExit = () => {
    if (!state.exited || state.settled) return;
    if (state.stdoutEnded && state.stderrEnded) {
      finalize(state.exitCode);
    }
  };

  const onStdoutEnd = () => {
    state.stdoutEnded = true;
    maybeFinalizeAfterExit();
  };

  const onStderrEnd = () => {
    state.stderrEnded = true;
    maybeFinalizeAfterExit();
  };

  const onError = (err: Error) => {
    if (state.settled) return;
    state.settled = true;
    cleanup();
    reject(err);
  };

  const onExit = (code: number | null) => {
    state.exited = true;
    state.exitCode = code;
    maybeFinalizeAfterExit();
    if (!state.settled) {
      state.postExitTimer = setTimeout(() => finalize(code), EXIT_STDIO_GRACE_MS);
    }
  };

  const onClose = (code: number | null) => {
    finalize(code);
  };

  child.stdout?.once("end", onStdoutEnd);
  child.stderr?.once("end", onStderrEnd);
  child.once("error", onError);
  child.once("exit", onExit);
  child.once("close", onClose);

  return state;
}

export function waitForChildProcess(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    createChildProcessHandlers(child, resolve, reject);
  });
}