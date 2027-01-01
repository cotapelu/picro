// SPDX-License-Identifier: Apache-2.0
/**
 * Main entry — startup phases (tách từ main.ts, Iteration 99):
 * env/help/migrations/services/session-resolution/model-resolution.
 * Mỗi phase ≤10 statements (max-statements override cho main.ts) + ≤50 dòng.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as readline from "node:readline";
import { parseArgs, type Args } from "./runtime/cli-args.js";
import { handleConfigCommand } from "./package-manager-cli.js";
import { listModels } from "./cli/list-models.js";
import { selectSession, type SessionsLoader } from "./cli/session-picker.js";
import { resolveCliModel } from "./session/model-resolver.js";
import {
  createAgentSessionServices,
  type AgentSessionServices,
  type SessionStartEvent,
} from "./session/agent-session-services.js";
import { SessionManager } from "./session/session-manager.js";
import { getAgentDir, VERSION } from "./config.js";
import { runMigrations, showDeprecationWarnings } from "./migrations.js";
import { time } from "./utils/timings.js";
import { isDangerousEnvKey } from "./utils/dangerous-env.js";
import type { Model } from "./llm/index.js";
import { getLogger } from './observability/logger.js';
const logger = getLogger('picro');

/** Context CLI đã qua hết startup phases — runApp (main.ts) tiêu thụ. */
export interface CliContext {
  parsed: Args;
  cwd: string;
  services: AgentSessionServices;
  sessionManager: SessionManager;
  sessionStartEvent: SessionStartEvent;
  resolvedModel: Model | undefined;
  resolvedThinkingLevel: Args["thinking"];
}

/**
 * Chạy hết các phase startup (env đã load từ main): config command → parse
 * args → diagnostics/help/version → migrations → services → session + model.
 * Trả null khi chương trình đã thoát sớm (config/help/version/listModels).
 */
export async function buildCliContext(): Promise<CliContext | null> {
  const args = process.argv.slice(2);
  if (await handleConfigCommand(args)) return null;
  const parsed = parseArgs(args);
  time("parseArgs");
  if (parsed.verbose) process.env["VERBOSE"] = "true";
  if (handleEarlyCliOutput(parsed)) return null;
  const cwd = process.cwd();
  const services = await createServicesPhase(parsed, cwd, getAgentDir());
  time("createAgentSessionServices");
  return resolveSessionAndModel(parsed, cwd, services);
}

function printArgDiagnostics(parsed: Args): void {
  for (const d of parsed.diagnostics) {
    const prefix = d.type === "error" ? "Error: " : "Warning: ";
    logger.error(prefix + d.message);
  }
}

/** Diagnostics lỗi / --help / --version trước khi dựng services; true = đã thoát in info. */
function handleEarlyCliOutput(parsed: Args): boolean {
  if (parsed.diagnostics.some((d) => d.type === "error")) {
    printArgDiagnostics(parsed);
    process.exit(1);
  }
  if (parsed.help) {
    printHelp();
    return true;
  }
  if (parsed.version) {
    logger.info(VERSION);
    return true;
  }
  return false;
}

/** Migrations + log auth providers đã migrate + deprecation warnings. */
async function runMigrationsPhase(cwd: string): Promise<void> {
  const { migratedAuthProviders, deprecationWarnings } = runMigrations(cwd);
  if (migratedAuthProviders.length > 0) {
    logger.info(`Migrated auth config for providers: ${migratedAuthProviders.join(", ")}`);
  }
  if (deprecationWarnings.length > 0) {
    await showDeprecationWarnings(deprecationWarnings);
  }
}

/** Dựng cwd-bound services theo cờ CLI + áp provider/apiKey + in diagnostics. */
async function createServicesPhase(
  parsed: Args,
  cwd: string,
  agentDir: string,
): Promise<AgentSessionServices> {
  await runMigrationsPhase(cwd);
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    resourceLoaderOptions: {
      noExtensions: parsed.noExtensions,
      noSkills: parsed.noSkills,
      noPromptTemplates: parsed.noPromptTemplates,
      noThemes: parsed.noThemes,
      noContextFiles: parsed.noContextFiles,
    },
  });
  applyProviderAndApiKey(parsed, services);
  printServicesDiagnostics(services);
  return services;
}

/** --provider / --api-key: set default provider + lưu API key (F-03 guidance). */
function applyProviderAndApiKey(parsed: Args, services: AgentSessionServices): void {
  if (parsed.provider) {
    services.settingsManager.setDefaultProvider(parsed.provider);
  }
  if (!parsed.apiKey) return;
  const provider = parsed.provider || services.settingsManager.getDefaultProvider();
  if (!provider) {
    logger.error('No provider specified for API key. Use --provider <name> or set defaultProvider in settings.');
    process.exit(1);
  }
  services.authStorage.setApiKey(provider, parsed.apiKey);
  if (!services.settingsManager.getDefaultProvider()) {
    services.settingsManager.setDefaultProvider(provider);
  }
}

function printServicesDiagnostics(services: AgentSessionServices): void {
  if (!services.diagnostics?.length) return;
  for (const diag of services.diagnostics) {
    const prefix = diag.type === 'error' ? 'Error' : diag.type === 'warning' ? 'Warning' : 'Info';
    logger.error(`[${prefix}] ${diag.message}`);
  }
}

/** --list-models [search]. */
async function runListModelsCli(services: AgentSessionServices, parsed: Args): Promise<void> {
  const search = typeof parsed.listModels === "string" ? parsed.listModels : undefined;
  await listModels(services.modelRegistry, search);
}

/** Resolve session (cờ CLI) + model → CliContext; null nếu --list-models. */
async function resolveSessionAndModel(
  parsed: Args,
  cwd: string,
  services: AgentSessionServices,
): Promise<CliContext | null> {
  if (parsed.listModels) {
    await runListModelsCli(services, parsed);
    return null;
  }
  const { sessionManager, sessionStartEvent } = await createSessionManagerForCli(parsed, cwd, services.sessionDir);
  time("createSessionManager");
  const { model, thinkingLevel } = await resolveModelPhase(parsed, services);
  return {
    parsed, cwd, services, sessionManager, sessionStartEvent,
    resolvedModel: model, resolvedThinkingLevel: thinkingLevel,
  };
}

/** Chọn SessionManager theo cờ CLI (noSession/fork/session/resume/continue/create). */
async function createSessionManagerForCli(
  parsed: Args,
  cwd: string,
  sessionDir: string,
): Promise<{ sessionManager: SessionManager; sessionStartEvent: SessionStartEvent }> {
  if (parsed.noSession) {
    return { sessionManager: SessionManager.inMemory(cwd), sessionStartEvent: newSessionStartEvent("new") };
  }
  if (parsed.fork) return resolveForkedSession(parsed.fork, cwd, sessionDir);
  if (parsed.session) return resolveExplicitSession(parsed.session, cwd, sessionDir);
  if (parsed.resume) return resumeSelectedSession(cwd, sessionDir);
  if (parsed.continue) {
    return { sessionManager: SessionManager.continueRecent(cwd, sessionDir), sessionStartEvent: newSessionStartEvent("resume") };
  }
  return { sessionManager: SessionManager.create(cwd, sessionDir), sessionStartEvent: newSessionStartEvent("new") };
}

function newSessionStartEvent(reason: SessionStartEvent["reason"]): SessionStartEvent {
  return { type: "session_start", reason };
}

/** Mở session file + gắn previousSessionFile vào start event. */
function openSessionWithEvent(
  sessionFile: string,
  sessionDir: string | undefined,
  reason: SessionStartEvent["reason"],
): { sessionManager: SessionManager; sessionStartEvent: SessionStartEvent } {
  const sessionStartEvent = newSessionStartEvent(reason);
  sessionStartEvent.previousSessionFile = sessionFile;
  return { sessionManager: SessionManager.open(sessionFile, sessionDir), sessionStartEvent };
}

function requireDefinedSessionPath(resolved: { path?: string; arg: string }): string {
  if (resolved.path === undefined) {
    logger.error(`No session found matching '${resolved.arg}'`);
    process.exit(1);
  }
  return resolved.path;
}

/** --fork <arg>: chỉ nhận path/local; global/not_found → exit (hành vi cũ). */
async function resolveForkedSession(
  forkArg: string,
  cwd: string,
  sessionDir: string | undefined,
): Promise<{ sessionManager: SessionManager; sessionStartEvent: SessionStartEvent }> {
  const resolved = await resolveSessionPath(forkArg, cwd, sessionDir);
  if (resolved.type !== "path" && resolved.type !== "local") {
    logger.error(`No session found matching '${resolved.arg}'`);
    process.exit(1);
  }
  return openSessionWithEvent(requireDefinedSessionPath(resolved), sessionDir, "fork");
}

/** --session <arg>: path/local mở thẳng; global hỏi fork; not_found → exit. */
async function resolveExplicitSession(
  sessionArg: string,
  cwd: string,
  sessionDir: string | undefined,
): Promise<{ sessionManager: SessionManager; sessionStartEvent: SessionStartEvent }> {
  const resolved = await resolveSessionPath(sessionArg, cwd, sessionDir);
  if (resolved.type === "path" || resolved.type === "local") {
    return openSessionWithEvent(requireDefinedSessionPath(resolved), sessionDir, "resume");
  }
  if (resolved.type === "global") {
    const sessionFile = await confirmGlobalSessionFork(resolved);
    return openSessionWithEvent(sessionFile, sessionDir, "resume");
  }
  logger.error(`No session found matching '${resolved.arg}'`);
  process.exit(1);
}

async function confirmGlobalSessionFork(
  resolved: { cwd?: string; path?: string; arg: string },
): Promise<string> {
  logger.info(`Session found in different project: ${resolved.cwd}`);
  const shouldFork = await promptConfirm(`Fork this session into current project? (y/N): `);
  if (!shouldFork) {
    process.exit(0);
  }
  return requireDefinedSessionPath(resolved);
}

/** --resume: interactive picker. */
async function resumeSelectedSession(
  cwd: string,
  sessionDir: string | undefined,
): Promise<{ sessionManager: SessionManager; sessionStartEvent: SessionStartEvent }> {
  const loader: SessionsLoader = async () => await SessionManager.list(cwd, sessionDir);
  const selectedPath = await selectSession(loader);
  if (!selectedPath) {
    process.exit(0);
  }
  return openSessionWithEvent(selectedPath, sessionDir, "resume");
}

/**
 * Resolve model qua model resolver: hiểu "provider/id", "provider/id:thinking"
 * và alias -latest, báo lỗi rõ ràng. Gọi registry.find() trực tiếp sẽ bỏ mất
 * tất cả, nên pattern được document như "openai/gpt-5.4:high" chỉ nhận
 * "Model not found".
 */
async function resolveModelPhase(
  parsed: Args,
  services: AgentSessionServices,
): Promise<{ model: Model | undefined; thinkingLevel: Args["thinking"] }> {
  if (!parsed.model) {
    return { model: undefined, thinkingLevel: parsed.thinking };
  }
  const resolved = await resolveCliModelWithExit(parsed.model, services.modelRegistry);
  return {
    model: resolved.model,
    thinkingLevel: applyResolvedThinking(parsed.thinking, resolved.thinkingLevel as Args["thinking"]),
  };
}

async function resolveCliModelWithExit(
  modelPattern: string,
  registry: AgentSessionServices["modelRegistry"],
) {
  const resolved = await resolveCliModel({ initialModel: modelPattern, registry });
  if (resolved.error || !resolved.model) {
    logger.error(resolved.error || `Model not found: ${modelPattern}`);
    process.exit(1);
  }
  if (resolved.warning) {
    logger.error(`Warning: ${resolved.warning}`);
  }
  return resolved;
}

function applyResolvedThinking(
  current: Args["thinking"],
  resolvedLevel: Args["thinking"] | undefined,
): Args["thinking"] {
  return resolvedLevel && !current ? resolvedLevel : current;
}

/** Nạp .env từ cwd (bỏ qua key đã có sẵn từ môi trường + key nguy hiểm F-18). */
export function loadEnvFile(): void {
  const envPath = join(process.cwd(), ".env");
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf-8");
  const warnedKeys = new Set<string>();
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) {
      applyEnvLine(trimmed, warnedKeys);
    }
  }
}

function handleDangerousEnvKey(key: string, warnedKeys: Set<string>): boolean {
  if (!isDangerousEnvKey(key)) return false;
  if (!warnedKeys.has(key)) {
    warnedKeys.add(key);
    logger.warn(`[security] .env: bỏ qua key nguy hiểm "${key}" (vector code injection)`);
  }
  return true;
}

function applyEnvLine(line: string, warnedKeys: Set<string>): void {
  const [key, ...valueParts] = line.split("=");
  if (!key || valueParts.length === 0) return;
  // Không ghi đè env var đã có sẵn từ bên ngoài (đối tượng ưu tiên cao hơn)
  if (process.env[key] !== undefined) return;
  // F-18: từ chối key nguy hiểm — NODE_OPTIONS/LD_*/BASH_ENV... cho phép
  // code injection vào mọi tiến trình con (kể cả bash tool). Warn 1 lần/key.
  if (handleDangerousEnvKey(key, warnedKeys)) return;
  const value = valueParts.join("=").trim();
  const cleaned = value.replace(/^["']|["']$/g, "");
  process.env[key] = cleaned;
}

export function printHelp(): void {
  logger.info(`picro - AI coding assistant

Usage:
  picro [options] [@files...] [messages...]

Options:
  --provider <name>              Provider name (default: google)
  --model <pattern>              Model pattern or ID
  --api-key <key>                API key (defaults to env vars)
  --system-prompt <text>         System prompt
  --append-system-prompt <text>  Append to system prompt
  --continue, -c                 Continue previous session
  --resume, -r                   Select a session to resume
  --session <path|id>            Use specific session file or partial UUID
  --fork <path|id>               Fork specific session into a new session
  --session-dir <dir>            Directory for session storage
  --no-session                   Don't save session (ephemeral)
  --models <patterns>            Comma-separated model patterns for cycling
  --no-tools, -nt                Disable all tools
  --no-builtin-tools, -nbt       Disable built-in tools
  --tools, -t <tools>            Comma-separated allowlist of tool names
  --thinking <level>             Set thinking level: off, minimal, low, medium, high, xhigh
  --extension, -e <path>         Load an extension file
  --no-extensions, -ne           Disable extension discovery
  --skill <path>                 Load a skill file or directory
  --no-skills, -ns               Disable skills discovery
  --prompt-template <path>       Load a prompt template file or directory
  --no-prompt-templates, -np     Disable prompt template discovery
  --theme <path>                 Load a theme file or directory
  --no-themes                    Disable theme discovery
  --no-context-files, -nc        Disable AGENTS.md and CLAUDE.md discovery
  --export <file>                Export session file to HTML (not yet implemented)
  --list-models [search]         List available models (with optional search)
  --verbose                      Force verbose startup
  --offline                      Disable startup network operations
  --help, -h                     Show this help
  --version, -v                  Show version number

Environment Variables:
  ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, etc.

Built-in Tool Names:
  read, bash, edit, write, grep, find, ls
`);
}

export async function promptConfirm(message: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ans = await new Promise<string>((resolve) => {
    rl.question(message, (ans: string) => {
      rl.close();
      resolve(ans.toLowerCase());
    });
  });
  return ans === "y" || ans === "yes";
}

async function findGlobalSessionMatch(arg: string): Promise<{ path: string; cwd: string } | undefined> {
  const all = await SessionManager.listAll();
  return all.find((s) => s.id.startsWith(arg));
}

export async function resolveSessionPath(
  arg: string,
  cwd: string,
  sessionDir?: string
): Promise<{ type: "path" | "local" | "global" | "not_found"; path?: string; cwd?: string; arg: string }> {
  if (arg.includes("/") || arg.includes("\\") || arg.endsWith(".jsonl")) {
    return { type: "path", path: resolve(arg), arg };
  }
  const local = await SessionManager.list(cwd, sessionDir);
  const localMatch = local.find((s) => s.id.startsWith(arg));
  if (localMatch) {
    return { type: "local", path: localMatch.path, arg };
  }
  const globalMatch = await findGlobalSessionMatch(arg);
  if (globalMatch) {
    return { type: "global", path: globalMatch.path, cwd: globalMatch.cwd, arg };
  }
  return { type: "not_found", arg };
}