// SPDX-License-Identifier: Apache-2.0

/**
 * Startup migrations for upgrading from older versions.
 * These are safe to run on every startup; they skip if already done.
 */
/* eslint-disable complexity */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "./config.js";
import { getLogger } from './observability/logger.js';
const logger = getLogger('picro');

/**
 * Migrate legacy oauth.json and settings.json apiKeys to auth.json.
 * Returns list of provider names that were migrated.
 */
export function migrateAuthToAuthJson(): string[] {
  const agentDir = getAgentDir();
  const authPath = join(agentDir, "auth.json");
  const oauthPath = join(agentDir, "oauth.json");
  const settingsPath = join(agentDir, "settings.json");

  if (existsSync(authPath)) return [];

  const migrated: Record<string, unknown> = {};
  const providers: string[] = [];

  migrateOAuthEntries(oauthPath, migrated, providers);
  const pendingSettingsKeys = migrateSettingsEntries(settingsPath, migrated, providers);

  if (Object.keys(migrated).length > 0) {
    writeAuthAtomicFile(authPath, migrated);
    // auth.json is safely on disk — now it is safe to strip apiKeys from settings.json.
    stripSettingsApiKeys(settingsPath, pendingSettingsKeys);
  }

  return providers;
}

/** Atomic write: temp file + rename, so a crash never leaves a half-written auth.json. */
function writeAuthAtomicFile(authPath: string, data: Record<string, unknown>): void {
  mkdirSync(dirname(authPath), { recursive: true });
  const tmp = `${authPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(tmp, authPath);
  } catch (err) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
}

function migrateOAuthEntries(
  oauthPath: string,
  migrated: Record<string, unknown>,
  providers: string[],
): void {
  if (!existsSync(oauthPath)) return;
  try {
    const oauth = JSON.parse(readFileSync(oauthPath, "utf-8"));
    for (const [provider, cred] of Object.entries(oauth)) {
      migrated[provider] = { type: "oauth", ...(cred as object) };
      providers.push(provider);
    }
    renameSync(oauthPath, `${oauthPath}.migrated`);
  } catch {
    // ignore errors
  }
}

function migrateSettingsEntries(
  settingsPath: string,
  migrated: Record<string, unknown>,
  providers: string[],
): Record<string, string> {
  const pendingSettingsKeys: Record<string, string> = {};
  if (!existsSync(settingsPath)) return pendingSettingsKeys;
  try {
    const content = readFileSync(settingsPath, "utf-8");
    const settings = JSON.parse(content);
    if (settings.apiKeys && typeof settings.apiKeys === "object") {
      for (const [provider, key] of Object.entries(settings.apiKeys)) {
        if (!migrated[provider] && typeof key === "string") {
          migrated[provider] = { type: "api_key", key };
          pendingSettingsKeys[provider] = key;
          providers.push(provider);
        }
      }
    }
  } catch {
    // ignore errors
  }
  return pendingSettingsKeys;
}

function stripSettingsApiKeys(settingsPath: string, pendingSettingsKeys: Record<string, string>): void {
  if (Object.keys(pendingSettingsKeys).length === 0 || !existsSync(settingsPath)) return;
  try {
    const content = readFileSync(settingsPath, "utf-8");
    const settings = JSON.parse(content);
    delete settings.apiKeys;
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } catch {
    // Leaving apiKeys in settings.json is harmless: auth.json now wins and
    // the next startup re-runs the migration.
  }
}


/**
 * Migrate sessions from ~/.pi/agent/*.jsonl to proper session directories.
 * This fixes bug where sessions were saved in agent root instead of sessions/<cwd-hash>/.
 */
export function migrateSessionsFromAgentRoot(): number {
  const agentDir = getAgentDir();

  let files: string[];
  try {
    files = readdirSync(agentDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(agentDir, f));
  } catch {
    return 0;
  }

  if (files.length === 0) return 0;

  let moved = 0;
  for (const file of files) {
    try {
      const content = readFileSync(file, "utf8");
      const firstLine = content.split("\n")[0];
      if (!firstLine?.trim()) continue;

      const header = JSON.parse(firstLine);
      if (header.type !== "session" || !header.cwd) continue;

      const cwd: string = header.cwd;
      const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
      const correctDir = join(agentDir, "sessions", safePath);

      if (!existsSync(correctDir)) {
        mkdirSync(correctDir, { recursive: true });
      }

      // basename() instead of splitting on "/": path.join() produces backslashes on
      // Windows, so the manual split kept the whole path and produced a bogus
      // destination inside the session directory.
      const fileName = basename(file);
      const newPath = join(correctDir, fileName);

      if (existsSync(newPath)) continue;

      renameSync(file, newPath);
      moved++;
    } catch {
      // skip problematic files
    }
  }

  return moved;
}

/**
 * Migrate commands/ to prompts/ if needed.
 */
export function migrateCommandsToPrompts(baseDir: string, _label: string): boolean {
  const commandsDir = join(baseDir, "commands");
  const promptsDir = join(baseDir, "prompts");

  if (existsSync(commandsDir) && !existsSync(promptsDir)) {
    try {
      renameSync(commandsDir, promptsDir);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Run all migrations.
 * Returns list of provider names that were migrated (for auth) and warnings.
 */
export function runMigrations(_cwd: string): { migratedAuthProviders: string[]; deprecationWarnings: string[] } {
  const migratedAuthProviders: string[] = [];
  const deprecationWarnings: string[] = [];

  // Auth migration
  try {
    const authMigrated = migrateAuthToAuthJson();
    if (authMigrated.length > 0) {
      migratedAuthProviders.push(...authMigrated);
    }
  } catch {
    // Migration is best-effort: failure must not block startup; result stays empty.
  }

  // Session migration
  try {
    const sessionsMoved = migrateSessionsFromAgentRoot();
    if (sessionsMoved > 0) {
      deprecationWarnings.push(`Migrated ${sessionsMoved} session(s) to proper directories.`);
    }
  } catch {
    // Migration is best-effort: failure must not block startup.
  }

  // Commands -> Prompts migration (global agent dir)
  try {
    const agentDir = getAgentDir();
    if (migrateCommandsToPrompts(agentDir, "global")) {
      deprecationWarnings.push("Migrated global commands/ to prompts/.");
    }
  } catch {
    // Migration is best-effort: failure must not block startup.
  }

  return { migratedAuthProviders, deprecationWarnings };
}

/**
 * Show deprecation warnings in interactive mode.
 */
export async function showDeprecationWarnings(warnings: string[]): Promise<void> {
  if (warnings.length === 0) return;
  for (const w of warnings) {
    logger.warn(`⚠️  ${w}`);
  }
}
