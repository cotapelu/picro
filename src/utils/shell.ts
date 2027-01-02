// SPDX-License-Identifier: Apache-2.0
/**
 * Shell utilities for cross-platform command execution
 */
/* eslint-disable complexity */
import { spawn, spawnSync } from 'child_process';
import { existsSync } from 'fs';
/**
 * Shell configuration
 */
export interface ShellConfig {
  shell: string;
  args: string[];
}
/**
 * Find bash executable on PATH (cross-platform)
 */
function findBashOnPath(): string | null {
  if (process.platform === 'win32') {
    try {
      const result = spawnSync('where', ['bash.exe'], { encoding: 'utf-8', timeout: 5000 });
      if (result.status === 0 && result.stdout) {
        const firstMatch = result.stdout.trim().split(/\r?\n/)[0];
        if (firstMatch !== undefined && firstMatch !== null && firstMatch !== "" && existsSync(firstMatch)) {
          return firstMatch;
        }
      }
    } catch {
      // spawnSync failure: fall through to `return null` below.
    }
    return null;
  }
  // Unix: Use 'which' and trust its output
  try {
    const result = spawnSync('which', ['bash'], { encoding: 'utf-8', timeout: 5000 });
    if (result.status === 0 && result.stdout) {
      const firstMatch = result.stdout.trim().split(/\r?\n/)[0];
      if (firstMatch !== undefined && firstMatch !== null && firstMatch !== "") {
        return firstMatch;
      }
    }
  } catch {
    // spawnSync failure: fall through to `return null` below.
  }
  return null;
}
/**
 * Resolve shell configuration based on platform and optional custom shell path.
 */
export function getShellConfig(customShellPath?: string): ShellConfig {
  // 1. Check user-specified shell path
  if (customShellPath !== undefined && customShellPath !== "") {
    if (existsSync(customShellPath)) {
      return { shell: customShellPath, args: ['-c'] };
    }
    throw new Error(`Custom shell path not found: ${customShellPath}`);
  }
  if (process.platform === 'win32') {
    // 2. Try Git Bash in known locations
    const paths: string[] = [];
    const programFiles = process.env["ProgramFiles"];
    if (programFiles !== undefined && programFiles !== "") {
      paths.push(`${programFiles}\\Git\\bin\\bash.exe`);
    }
    const programFilesX86 = process.env['ProgramFiles(x86)'];
    if (programFilesX86 !== undefined && programFilesX86 !== "") {
      paths.push(`${programFilesX86}\\Git\\bin\\bash.exe`);
    }
    for (const path of paths) {
      if (existsSync(path)) {
        return { shell: path, args: ['-c'] };
      }
    }
    // 3. Fallback: search bash.exe on PATH
    const bashOnPath = findBashOnPath();
    if (bashOnPath !== undefined && bashOnPath !== null && bashOnPath !== "") {
      return { shell: bashOnPath, args: ['-c'] };
    }
    throw new Error(
      `No bash shell found. Install Git for Windows or add bash to PATH.`
    );
  }
  // Unix: try /bin/bash, then bash on PATH, then fallback to sh
  if (existsSync('/bin/bash')) {
    return { shell: '/bin/bash', args: ['-c'] };
  }
  const bashOnPath2 = findBashOnPath();
  if (bashOnPath2 !== undefined && bashOnPath2 !== null && bashOnPath2 !== "") {
    return { shell: bashOnPath2, args: ['-c'] };
  }
  return { shell: 'sh', args: ['-c'] };
}
/**
 * Get shell environment with updated PATH
 */
export function getShellEnv(): NodeJS.ProcessEnv {
  // For now, just return current env
  // Could add bin directory to PATH if needed
  return { ...process.env };
}
/**
 * Sanitize binary output for display/storage.
 * Removes characters that could crash string-width or cause display issues.
 */
/** Mã ký tự điều khiển liên quan tới hiển thị terminal. */
const CHAR_TAB = 0x09;
const CHAR_LF = 0x0a;
const CHAR_CR = 0x0d;
const CHAR_US = 0x1f;
const CHAR_DEL = 0x7f;
const C1_START = 0x80;
const C1_END = 0x9f;
/** Dải ký tự định dạng Unicode (interlinear annotation). */
const UNICODE_FORMAT_START = 0xfff9;
const UNICODE_FORMAT_END = 0xfffb;

export function sanitizeBinaryOutput(str: string): string {
  return Array.from(str)
    .filter((char) => {
      const code = char.codePointAt(0);
      if (code === undefined) return false;
      // Allow tab, newline, carriage return
      if (code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR) return true;
      // Filter out control characters (0x00-0x1F, except allowed)
      if (code <= CHAR_US) return false;
      // DEL (0x7F) and the C1 control range (0x80-0x9F) are control characters
      // too: they reach the terminal as 7-bit equivalents and can move the
      // cursor or clear the line mid-output.
      if (code === CHAR_DEL || (code >= C1_START && code <= C1_END)) return false;
      // Filter out Unicode format characters
      if (code >= UNICODE_FORMAT_START && code <= UNICODE_FORMAT_END) return false;
      return true;
    })
    .join('');
}
/**
 * Detached child processes must be tracked so they can be killed on shutdown.
 */
const trackedDetachedChildPids = new Set<number>();
export function trackDetachedChildPid(pid: number): void {
  trackedDetachedChildPids.add(pid);
}
export function untrackDetachedChildPid(pid: number): void {
  trackedDetachedChildPids.delete(pid);
}
/**
 * Kill a process and all its children (cross-platform)
 */
export function killProcessTree(pid: number): void {
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/F', '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        detached: true,
      });
    } catch {
      // Ignore errors
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process might already be dead
      }
    }
  }
}
export function killTrackedDetachedChildren(): void {
  for (const pid of trackedDetachedChildPids) {
    killProcessTree(pid);
  }
  trackedDetachedChildPids.clear();
}
