// SPDX-License-Identifier: Apache-2.0

/**
 * Picro Agent - Main entry point.
 *
 * Flow: Parse args → Create runtime → Send initial messages → Start TTYMode
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import * as readline from "node:readline";
import { parseArgs } from "./runtime/cli-args.js";
import { processFileArguments, type ProcessedFiles } from "./cli/file-processor.js";
import { buildInitialMessage, type InitialMessageResult } from "./cli/initial-message.js";
import { listModels } from "./cli/list-models.js";
import { selectSession, type SessionsLoader } from "./cli/session-picker.js";
import { getMissingSessionCwdIssue } from "./session/session-cwd.js";
import { listSlashCommands } from "./runtime/slash-commands.js";
import { resolveCliModel } from "./session/model-resolver.js";
import { createAgentSessionServices, createAgentSessionFromServices, type SessionStartEvent } from "./session/agent-session-services.js";
import { SessionManager } from "./session/session-manager.js";
import { AgentSessionRuntime } from "./runtime/agent-session-runtime.js";
import { getAgentDir, VERSION } from "./config.js";
import { resetTimings, time, printTimings } from "./utils/timings.js";
import { isDangerousEnvKey } from "./utils/dangerous-env.js";

/**
 * Web mode (`--mode web` / `--web`): dựng backend + kênh HTTP/WS rồi mở
 * Chrome --app với TICKET MỘT LẦN nhúng trong URL (F-11 — AUDIT.md): trang
 * đổi ticket lấy token qua POST /api/auth/exchange, nên token dài hạn không
 * bao giờ xuất hiện trong URL/browser history/ps. Token KHÔNG log; nếu không
 * mở được Chrome thì in URL (ticket) để người dùng tự mở trong 60s.
 */
function resolveBoundPort(
  server: import("./modes/http/http-server.js").HttpServer,
  fallbackPort: number,
): number {
  const bound = (server as unknown as { server: { address(): { port?: number } | string | null } }).server.address();
  return typeof bound === "object" && bound ? bound.port ?? fallbackPort : fallbackPort;
}

async function startWebMode(
  runtime: import("./runtime/index.js").AgentSessionRuntimeInterface,
  controller: InteractiveController,
  requestedPort?: number,
): Promise<void> {
  const host = "127.0.0.1"; // chỉ loopback — kênh này cho phép chạy bash trên máy
  const port = requestedPort ?? 0; // 0 = cổng tự do
  const authToken = randomBytes(AUTH_TOKEN_BYTES).toString("hex");

  const server = new HttpServer({ port, host, runtime, controller, authToken, quiet: true });
  await server.start();
  const actualPort = resolveBoundPort(server, port);
  // F-11: URL mở Chrome chỉ chứa ticket one-time (TTL 60s, dùng một lần) —
  // KHÔNG chứa token. Trang web đổi ticket lấy token qua /api/auth/exchange.
  const ticket = server.createWebTicket();
  const url = `http://${host}:${actualPort}/?ticket=${ticket}`;

  logger.info(`Web UI đang chạy: ${url}`);
  openChromeWithApp(url);
}

function openChromeWithApp(url: string): void {
  try {
    const child = spawn("google-chrome", ["--app", url], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    logger.info("Không mở được Chrome tự động — hãy mở URL trên bằng tay.");
  }
}
import { handleConfigCommand } from "./package-manager-cli.js";
import { runMigrations, showDeprecationWarnings } from "./migrations.js";
import type { Model } from "./llm/index.js";
import { startInteractiveApp } from "./tui/ink/interactive-app.js";
import { getTheme } from "./tui/ink/theme/theme.js";
import { InteractiveController } from "./modes/interactive/interactive-controller.js";
import { nodePlatform } from "./modes/interactive/utils/platform.js";import { startHttpServer } from "./modes/http/index.js";
import { HttpServer, isLoopbackHost } from "./modes/http/http-server.js";
import { spawn } from "node:child_process";
import { getLogger } from './observability/logger.js';
const AUTH_TOKEN_BYTES = 32;
const DEFAULT_PORT = 3000;
const logger = getLogger('picro');

/**
 * Đăng ký nhận sự kiện phiên (chỉ dùng khi bật VERBOSE).
 *
 * Bản cũ ghi console.log('[DEBUG]...') KHÔNG điều kiện: 9 dòng log chạy ở mọi
 * lần khởi động, ghi đè lên output của Ink (TUI fullscreen) và làm nhiễu stdout
 * khi người ta pipe kết quả đi. Giờ chỉ log khi thực sự bật debug.
 */
function subscribeToSessionEvents(runtime: AgentSessionRuntime): void {
  if (!runtime || typeof runtime.subscribe !== 'function') return;
  runtime.subscribe((event: any) => {
    if (!process.env.VERBOSE) return;
     
    logger.error(`[picro] ${event.type}`);
    if (event.type === 'message_end') {
      const msgs = (runtime.messages as any[]) || [];
      const lastAssistant = [...msgs].reverse().find((m: any) => m?.role === 'assistant');
      const text = lastAssistant
        ? (Array.isArray(lastAssistant.content)
            ? lastAssistant.content.filter((c: any) => c?.type === 'text').map((c: any) => c?.text ?? '').join('\n')
            : String(lastAssistant.content ?? ''))
        : '';
      if (text) logger.error('');
    }
  });
}

function loadEnvFile(): void {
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

function printHelp(): void {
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

async function promptConfirm(message: string): Promise<boolean> {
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

async function resolveSessionPath(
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

/**
 * Format print-mode output: model line plus optional perf stats line.
 * Pure function — extractable for unit testing (EVOLUTION.md: Unit Tests for Modes).
 */
export function formatPrintResult(
  result: { model: { id: string; provider: string }; thinkingLevel?: string },
  perf?: {
    sampleCount: number;
    timeSpanMS: number;
    avgCpuUserMS: number;
    avgCpuSystemMS: number;
    avgRSSMB: number;
    avgHeapUsedMB: number;
    peakRSSMB: number;
    peakHeapUsedMB: number;
  } | null,
): string {
  const base = `${result.model.id} (${result.model.provider}) thinking=${result.thinkingLevel ?? "off"}`;
  if (!perf) return base;
  return `${base}\nperf: samples=${perf.sampleCount} spanMs=${perf.timeSpanMS} avgCpuUserMs=${Math.round(perf.avgCpuUserMS)} avgCpuSystemMs=${Math.round(perf.avgCpuSystemMS)} avgRssMb=${Math.round(perf.avgRSSMB)} avgHeapMb=${Math.round(perf.avgHeapUsedMB)} peakRssMb=${Math.round(perf.peakRSSMB)} peakHeapMb=${Math.round(perf.peakHeapUsedMB)}`;
}

async function main(): Promise<void> {
  loadEnvFile();
  resetTimings();
  time("total");

  const args = process.argv.slice(2);

  if (await handleConfigCommand(args)) {
    return;
  }

  const parsed = parseArgs(args);
  time("parseArgs");

  if (parsed.verbose) {
    process.env.VERBOSE = "true";
  }

  if (parsed.diagnostics.some((d) => d.type === "error")) {
    for (const d of parsed.diagnostics) {
      const prefix = d.type === "error" ? "Error: " : "Warning: ";
      logger.error(prefix + d.message);
    }
    process.exit(1);
  }

  if (parsed.help) {
    printHelp();
    return;
  }
  if (parsed.version) {
    logger.info(VERSION);
    return;
  }

  const cwd = process.cwd();
  const agentDir = getAgentDir();

  const { migratedAuthProviders, deprecationWarnings } = runMigrations(cwd);
  if (migratedAuthProviders.length > 0) {
    logger.info(`Migrated auth config for providers: ${migratedAuthProviders.join(", ")}`);
  }
  if (deprecationWarnings.length > 0) {
    await showDeprecationWarnings(deprecationWarnings);
  }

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
  time("createAgentSessionServices");

  if (parsed.provider) {
    services.settingsManager.setDefaultProvider(parsed.provider);
  }

  if (parsed.apiKey) {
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

  if (services.diagnostics?.length > 0) {
    for (const diag of services.diagnostics) {
      const prefix = diag.type === 'error' ? 'Error' : diag.type === 'warning' ? 'Warning' : 'Info';
      logger.error(`[${prefix}] ${diag.message}`);
    }
  }

  if (parsed.listModels) {
    const search = typeof parsed.listModels === "string" ? parsed.listModels : undefined;
    await listModels(services.modelRegistry, search);
    return;
  }

  // Determine session manager
  let sessionManager: SessionManager;
  const sessionStartEvent: SessionStartEvent = { type: "session_start", reason: "startup" };

  if (parsed.noSession) {
    sessionManager = SessionManager.inMemory(cwd);
    sessionStartEvent.reason = "new";
  } else if (parsed.fork) {
    const resolved = await resolveSessionPath(parsed.fork, cwd, services.sessionDir);
    if (resolved.type === "path" || resolved.type === "local") {
      if (resolved.path === undefined) {
        logger.error(`No session found matching '${resolved.arg}'`);
        process.exit(1);
      }
      sessionManager = SessionManager.open(resolved.path, services.sessionDir);
    } else {
      logger.error(`No session found matching '${resolved.arg}'`);
      process.exit(1);
    }
    sessionStartEvent.reason = "fork";
    sessionStartEvent.previousSessionFile = resolved.path;
  } else if (parsed.session) {
    const resolved = await resolveSessionPath(parsed.session, cwd, services.sessionDir);
    if (resolved.type === "path" || resolved.type === "local") {
      if (resolved.path === undefined) {
        logger.error(`No session found matching '${resolved.arg}'`);
        process.exit(1);
      }
      sessionManager = SessionManager.open(resolved.path, services.sessionDir);
    } else if (resolved.type === "global") {
      logger.info(`Session found in different project: ${resolved.cwd}`);
      const shouldFork = await promptConfirm(`Fork this session into current project? (y/N): `);
      if (!shouldFork) {
        process.exit(0);
      }
      if (resolved.path === undefined) {
        logger.error(`No session found matching '${resolved.arg}'`);
        process.exit(1);
      }
      sessionManager = SessionManager.open(resolved.path, services.sessionDir);
    } else {
      logger.error(`No session found matching '${resolved.arg}'`);
      process.exit(1);
    }
    sessionStartEvent.reason = "resume";
    sessionStartEvent.previousSessionFile = resolved.path;
  } else if (parsed.resume) {
    const loader: SessionsLoader = async () => await SessionManager.list(cwd, services.sessionDir);
    const selectedPath = await selectSession(loader);
    if (!selectedPath) {
      process.exit(0);
    }
    sessionManager = SessionManager.open(selectedPath, services.sessionDir);
    sessionStartEvent.reason = "resume";
    sessionStartEvent.previousSessionFile = selectedPath;
  } else if (parsed.continue) {
    sessionManager = SessionManager.continueRecent(cwd, services.sessionDir);
    sessionStartEvent.reason = "resume";
  } else {
    sessionManager = SessionManager.create(cwd, services.sessionDir);
    sessionStartEvent.reason = "new";
  }
  time("createSessionManager");

  // Resolve model through the model resolver: it understands "provider/id",
  // "provider/id:thinking" patterns and -latest aliases, and reports a clear
  // error. Calling registry.find() directly skipped all of that, so a documented
  // pattern like "openai/gpt-5.4:high" only ever produced "Model not found".
  let resolvedModel: Model | undefined;
  let resolvedThinkingLevel = parsed.thinking;
  if (parsed.model) {
    const resolved = await resolveCliModel({
      initialModel: parsed.model,
      registry: services.modelRegistry,
    });
    if (resolved.error || !resolved.model) {
      logger.error(resolved.error || `Model not found: ${parsed.model}`);
      process.exit(1);
    }
    resolvedModel = resolved.model;
    if (resolved.thinkingLevel && !parsed.thinking) {
      resolvedThinkingLevel = resolved.thinkingLevel as typeof resolvedThinkingLevel;
    }
    if (resolved.warning) {
      logger.error(`Warning: ${resolved.warning}`);
    }
  }

  // Create session
  const session = await createAgentSessionFromServices({
    services,
    sessionManager,
    sessionStartEvent,
    model: resolvedModel,
    thinkingLevel: resolvedThinkingLevel,
    noTools: parsed.noTools ? "all" : undefined,
    noBuiltinTools: parsed.noBuiltinTools,
  });
  time("createAgentSession");

  // Construct runtime
  const runtime = new AgentSessionRuntime(session.agent, session, services);

  // Subscribe to events EARLY - before sending any messages
  subscribeToSessionEvents(runtime);

  // Graceful shutdown: LUÔN dispose runtime (bản cũ chỉ dispose trong handler
  // signal, nên thoát thường — EOF, /quit, Ink unmount — không bao giờ gọi và
  // session file có thể không được flush).
  let disposed = false;
  const disposeRuntime = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    try { await runtime.dispose(); } catch { /* dispose is best-effort */ }
  };
  const shutdown = async (signal: string) => {
    logger.info(`\nReceived ${signal}, shutting down gracefully...`);
    await disposeRuntime();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGHUP', () => void shutdown('SIGHUP'));
  process.once('exit', () => { void disposeRuntime(); });
  time("createAgentSessionRuntime");

  // Check session cwd
  const missingCwdIssue = getMissingSessionCwdIssue(session.sessionManager, cwd);
  if (missingCwdIssue) {
    const ok = await promptConfirm(`Session cwd "${missingCwdIssue.sessionCwd}" not found. Use current cwd "${cwd}"? (y/N): `);
    const selectedCwd = ok ? cwd : undefined;
    if (!selectedCwd) {
      await disposeRuntime();
      process.exit(0);
    }
    if (missingCwdIssue.sessionFile !== undefined) {
      await runtime.switchSession(missingCwdIssue.sessionFile, { cwdOverride: selectedCwd });
    }
  }

  // Prepare initial message from files only (no stdin)
  let fileText = "";
  let fileImages: any[] = [];
  if (parsed.fileArgs.length > 0) {
    const fileResult: ProcessedFiles = await processFileArguments(parsed.fileArgs);
    fileText = fileResult.text;
    fileImages = fileResult.images;
  }

  const initialResult: InitialMessageResult = buildInitialMessage({
    parsed,
    fileText: fileText || undefined,
    fileImages: fileImages.length > 0 ? fileImages : undefined,
    stdinContent: undefined, // No stdin pre-read in TTY
  });

  // Chuyển controller sang nhận adapter trung tính (Bước 2d). Ở Ink entry ta
  // NỐI hành vi UI thật qua options để GIỮ NGUYÊN 100% hành vi cũ:
  //  - themeApplier: đổi theme bằng đúng dynamic import setThemeInstance/
  //    loadBuiltinTheme + requestRenderBus.publish như trước.
  //  - platform.openExternalEditor: gọi editInExternalEditor (tui/ink) như trước.
  // Các hành vi Node còn lại (exit/suspend/clipboard/env/cwd) dùng nodePlatform
  // mặc định — giống hệt trước đây.
  const controller = new InteractiveController({
    runtime,
    themeApplier: async (name) => {
      const { setThemeInstance, loadBuiltinTheme } = await import(
        "./tui/ink/theme/theme.js"
      );
      setThemeInstance(loadBuiltinTheme(name));
      const { requestRenderBus } = await import("./tui/ink/core/RenderBus.js");
      requestRenderBus.publish();
    },
    themeProvider: () => {
      try {
        return getTheme();
      } catch {
        // Theme chưa load → controller dùng DEFAULT_THEME (identity, không tô màu)
        return undefined;
      }
    },
    platform: {
      ...nodePlatform,
      openExternalEditor: async (content, opts) => {
        const { editInExternalEditor } = await import(
          "./tui/ink/core/ExternalEditor.js"
        );
        const result = await editInExternalEditor({
          command: opts.command ?? "vi",
          content,
        });
        return result.status === "complete"
          ? { ok: true, content: result.content }
          : { ok: false, message: result.message };
      },
    },
  });

  // Lưu tin nhắn ban đầu để gửi sau khi TUI khởi động (xem startInteractiveApp)
  // Không gửi trước đây: TUI chưa render, lỗi model/auth sẽ không hiển thị overlay.
  const initialMessageToSend = initialResult.initialMessage;
  const cliMessagesToSend = [...parsed.messages];

  // Chọn mode: TTY (Ink), HTTP API, Print (headless cycleModel), hoặc Web UI (--mode web / --web)
  if (parsed.mode === "print") {
    // Chế độ in (headless): cycle model đầu tiên rồi in ra stdout và thoát.
    const result = await runtime.cycleModel("forward");
    if (result) {
      const perf = runtime.getPerformanceStats?.();
      logger.info(formatPrintResult(result, perf));
    } else {
      logger.info("Không có model khả dụng để cycle.");
      process.exit(1);
    }
    await disposeRuntime();
    process.exit(0);
  }
  if (parsed.mode === "http" || parsed.mode === "rpc") {
    // `--port 0` phải giữ nguyên 0 (cổng tự do) — `|| 3000` từng biến 0 thành
    // 3000 và ghi đè cả port hợp lệ.
    const port = Number.isFinite(parsed.port) ? parsed.port : DEFAULT_PORT;
    // Mặc định bind chỉ loopback để tránh RCE qua mạng
    const host = parsed.host || "127.0.0.1";
    // Binding beyond loopback exposes the agent API (which can drive the bash
    // tool) to the network. Require an explicit opt-in flag; a warning alone
    // was easy to miss and the help text even claimed 0.0.0.0 was the default.
    if (!isLoopbackHost(host) && !parsed.allowRemote) {
      logger.error(
        `Refusing to bind to "${host}": non-loopback binds expose the agent API to the network. ` +
        `Re-run with --allow-remote if you really intend this (token still required).`,
      );
      process.exit(1);
    }
    // Sinh auth token ngẫu nhiên cho mỗi lần khởi động HTTP server
    const authToken = randomBytes(AUTH_TOKEN_BYTES).toString("hex");
    (globalThis as any).__PICRO_HTTP_AUTH_TOKEN__ = authToken;

    startHttpServer({
      port,
      host,
      runtime,
      controller,
      authToken,
    }).then((actualPort) => {
      // In cổng THỰC (với --port 0 đây là cổng OS chọn, không phải 0).
      logger.info(`HTTP API server running on ${host}:${actualPort}`);
      // Mode http/rpc: stdout là KÊNH DUY NHẤT giao token cho client của chính
      // người dùng (script ngoài) — bỏ dòng này sẽ chặt workflows đang dùng.
      // Web mode KHÔNG in token (URL chỉ chứa ticket one-time). Rủi ro còn
      // nhận: stdout pipe vào log file thì token lộ — xem AUDIT.md F-11.
      logger.info(`HTTP API auth token: ${authToken}`);
    }).catch((err) => {
      logger.error("Failed to start HTTP server:", { error: err });
      process.exit(1);
    });
  } else if (parsed.mode === "web") {
    // Web UI: backend + kênh HTTP/WS (loopback + token) + Chrome --app.
    // Backend không biết UI là ai — WebUI nói chuyện qua contract (bridge).
    await startWebMode(runtime, controller, parsed.port);
  } else {
    // Default: Ink TUI mode
    // Cung cấp danh sách lệnh slash built-in cho gợi ý trong ô nhập.
    (globalThis as { __PICRO_SLASH_COMMANDS__?: Array<{ name: string; description?: string }> }).__PICRO_SLASH_COMMANDS__ =
      listSlashCommands();

    // Xây dựng danh sách tin nhắn ban đầu: initialMessage (đã gộp stdin+file+msg đầu)
    // cộng các messages còn lại từ CLI.
    const initialMessages: string[] = [];
    if (initialMessageToSend) {
      initialMessages.push(initialMessageToSend);
    }
    for (const msg of cliMessagesToSend) {
      initialMessages.push(msg);
    }

    startInteractiveApp({
      runtime,
      controller,
      initialMessages,
    });
  }

  printTimings();
}

main().catch((err) => {
  logger.error("Fatal error:", { error: err });
  process.exit(1);
});
