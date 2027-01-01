// SPDX-License-Identifier: Apache-2.0
/**
 * Pure static factory methods for SessionManager.
 * Extracted from session-manager.ts to reduce God Object size.
 * All functions create and return a new SessionManager instance
 * without mutating any existing instance state.
 */

import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { SessionManager } from "./session-manager.js";
import { getAgentDir } from "../config.js";
import {
  findMostRecentSession,
  getDefaultSessionDir,
  loadEntriesFromFile,
  buildSessionInfo,
} from "./session-manager-helpers.js";
import type { SessionInfo } from "./session-manager-types.js";

/**
 * Create a new persisted session in the default session directory.
 */
export function sessionManagerCreate(
  cwd: string,
  sessionDir?: string
): SessionManager {
  const dir =
    sessionDir ??
    getDefaultSessionDir(
      cwd,
      process.env["PI_AGENT_DIR"] ||
        join(process.env["HOME"] || "", ".pi", "agent")
    );
  return SessionManager.createInstance(cwd, dir, undefined, true);
}

/**
 * Open an existing session file.
 */
export function sessionManagerOpen(
  path: string,
  sessionDir?: string,
  cwdOverride?: string
): SessionManager {
  const entries = loadEntriesFromFile(path);
  const header = entries.find((e) => e.type === "session");
  const cwd = cwdOverride ?? header?.cwd ?? process.cwd();
  const dir = sessionDir ?? resolve(path, "..");
  return SessionManager.createInstance(cwd, dir, path, true);
}

/**
 * Continue the most recent session in the default directory,
 * or create a new one if none exists.
 */
export function sessionManagerContinueRecent(
  cwd: string,
  sessionDir?: string
): SessionManager {
  const dir =
    sessionDir ??
    getDefaultSessionDir(
      cwd,
      process.env["PI_AGENT_DIR"] ||
        join(process.env["HOME"] || "", ".pi", "agent")
    );
  const mostRecent = findMostRecentSession(dir);
  if (mostRecent) {
    return SessionManager.createInstance(cwd, dir, mostRecent, true);
  }
  return SessionManager.createInstance(cwd, dir, undefined, true);
}

/**
 * Create an in-memory (non-persisted) session.
 */
export function sessionManagerInMemory(cwd: string = process.cwd()): SessionManager {
  return SessionManager.createInstance(cwd, "", undefined, false);
}

/**
 * List sessions in the project's session directory, newest first.
 */
export async function sessionManagerList(
  cwd: string,
  sessionDir?: string
): Promise<SessionInfo[]> {
  const dir = sessionDir ?? getDefaultSessionDir(cwd, getAgentDir());
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  const infos: SessionInfo[] = [];
  for (const file of files) {
    const full = join(dir, file);
    const info = await buildSessionInfo(full);
    if (info) infos.push(info);
  }
  return infos.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/**
 * List all sessions across all projects under the agent's sessions directory.
 */
export async function sessionManagerListAll(): Promise<SessionInfo[]> {
  const sessionsRoot = join(getAgentDir(), "sessions");
  if (!existsSync(sessionsRoot)) return [];
  const projectDirs = readdirSync(sessionsRoot).filter((d) =>
    existsSync(join(sessionsRoot, d))
  );
  const infos: SessionInfo[] = [];
  for (const proj of projectDirs) {
    const dir = join(sessionsRoot, proj);
    const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    for (const file of files) {
      const full = join(dir, file);
      const info = await buildSessionInfo(full);
      if (info) infos.push(info);
    }
  }
  return infos.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}
