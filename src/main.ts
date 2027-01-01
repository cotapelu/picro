// SPDX-License-Identifier: Apache-2.0

/**
 * Picro Agent - Main entry point.
 *
 * Flow: Parse args → Create runtime → Send initial messages → Start TTYMode
 *
 * Iteration 99: startup phases (env/migrations/services/session/model) tách
 * sang main-startup.ts (max-statements override 10 cho file này). main.ts giữ
 * orchestration + runtime wiring + mode dispatch (print/http/rpc/web/tty).
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { parseArgs } from "./runtime/cli-args.js";
import { processFileArguments, type ProcessedFiles } from "./cli/file-processor.js";
import { buildInitialMessage, type InitialMessageResult } from "./cli/initial-message.js";
import { getMissingSessionCwdIssue } from "./session/session-cwd.js";
import { listSlashCommands } from "./runtime/slash-commands.js";
import { createAgentSessionFromServices } from "./session/agent-session-services.js";
import type { AgentSession } from "./session/agent-session.js";
import { AgentSessionRuntime } from "./runtime/agent-session-runtime.js";
import { resetTimings, time, printTimings } from "./utils/timings.js";
import { startInteractiveApp } from "./tui/ink/interactive-app.js";
import { getTheme } from "./tui/ink/theme/theme.js";
import { InteractiveController } from "./modes/interactive/interactive-controller.js";
import { nodePlatform } from "./modes/interactive/utils/platform.js";
import { startHttpServer } from "./modes/http/index.js";
import { HttpServer, isLoopbackHost } from "./modes/http/http-server.js";
import { getLogger } from './observability/logger.js';
import {
  buildCliContext,
  loadEnvFile,
  promptConfirm,
  type CliContext,
} from "./main-startup.js";
const AUTH_TOKEN_BYTES = 32;
const DEFAULT_PORT = 3000;
const logger = getLogger('picro');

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
    if (!process.env["VERBOSE"]) return;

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
  const ctx = await buildCliContext();
  if (!ctx) {
    return;
  }
  await runCliApp(ctx);
  printTimings();
}

/** Dựng session + runtime + shutdown handlers rồi dispatch theo mode CLI. */
async function runCliApp(ctx: CliContext): Promise<void> {
  const session = await createSessionForCli(ctx);
  time("createAgentSession");
  const runtime = new AgentSessionRuntime(session.agent, session, ctx.services);
  // Subscribe to events EARLY - before sending any messages
  subscribeToSessionEvents(runtime);
  // Graceful shutdown: LUÔN dispose runtime (bản cũ chỉ dispose trong handler
  // signal, nên thoát thường — EOF, /quit, Ink unmount — không bao giờ gọi và
  // session file có thể không được flush).
  const disposeRuntime = registerShutdownHandlers(runtime);
  time("createAgentSessionRuntime");
  await resolveSessionCwdIssue(session, runtime, ctx.cwd, disposeRuntime);
  const initialResult = await buildCliInitialMessage(ctx.parsed);
  await dispatchCliMode(ctx, runtime, createCliController(runtime), initialResult, disposeRuntime);
}

function createSessionForCli(ctx: CliContext): Promise<AgentSession> {
  // Create session
  return createAgentSessionFromServices({
    services: ctx.services,
    sessionManager: ctx.sessionManager,
    sessionStartEvent: ctx.sessionStartEvent,
    model: ctx.resolvedModel,
    thinkingLevel: ctx.resolvedThinkingLevel,
    noTools: ctx.parsed.noTools ? "all" : undefined,
    noBuiltinTools: ctx.parsed.noBuiltinTools,
  });
}

/**
 * Đăng ký SIGINT/SIGTERM/SIGHUP/exit → dispose runtime; trả handle dispose
 * (idempotent) cho các phase cần dừng sớm (print mode, cwd mismatch).
 */
function registerShutdownHandlers(runtime: AgentSessionRuntime): () => Promise<void> {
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
  return disposeRuntime;
}

/** Hỏi xác nhận khi session cwd không tồn tại; từ chối → dispose + exit 0. */
async function resolveSessionCwdIssue(
  session: AgentSession,
  runtime: AgentSessionRuntime,
  cwd: string,
  disposeRuntime: () => Promise<void>,
): Promise<void> {
  // Check session cwd
  const missingCwdIssue = getMissingSessionCwdIssue(session.sessionManager, cwd);
  if (!missingCwdIssue) return;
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

/** Xử lý @files → text/images rồi build initial message (không đọc stdin ở TTY). */
async function buildCliInitialMessage(parsed: ReturnType<typeof parseArgs>): Promise<InitialMessageResult> {
  // Prepare initial message from files only (no stdin)
  let fileText = "";
  let fileImages: any[] = [];
  if (parsed.fileArgs.length > 0) {
    const fileResult: ProcessedFiles = await processFileArguments(parsed.fileArgs);
    fileText = fileResult.text;
    fileImages = fileResult.images;
  }
  return buildInitialMessage({
    parsed,
    fileText: fileText || undefined,
    fileImages: fileImages.length > 0 ? fileImages : undefined,
    stdinContent: undefined, // No stdin pre-read in TTY
  });
}

/**
 * Chuyển controller sang nhận adapter trung tính (Bước 2d). Ở Ink entry ta
 * NỐI hành vi UI thật qua options để GIỮ NGUYÊN 100% hành vi cũ:
 *  - themeApplier: đổi theme bằng đúng dynamic import setThemeInstance/
 *    loadBuiltinTheme + requestRenderBus.publish như trước.
 *  - platform.openExternalEditor: gọi editInExternalEditor (tui/ink) như trước.
 * Các hành vi Node còn lại (exit/suspend/clipboard/env/cwd) dùng nodePlatform
 * mặc định — giống hệt trước đây.
 */
function createCliController(runtime: AgentSessionRuntime): InteractiveController {
  return new InteractiveController({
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
}

/** Chọn mode: TTY (Ink), HTTP API, Print (headless cycleModel), hoặc Web UI. */
async function dispatchCliMode(
  ctx: CliContext,
  runtime: AgentSessionRuntime,
  controller: InteractiveController,
  initialResult: InitialMessageResult,
  disposeRuntime: () => Promise<void>,
): Promise<void> {
  if (ctx.parsed.mode === "print") {
    await runPrintMode(runtime, disposeRuntime);
    return;
  }
  if (ctx.parsed.mode === "http" || ctx.parsed.mode === "rpc") {
    runHttpMode(ctx.parsed, runtime, controller);
    return;
  }
  if (ctx.parsed.mode === "web") {
    // Web UI: backend + kênh HTTP/WS (loopback + token) + Chrome --app.
    // Backend không biết UI là ai — WebUI nói chuyện qua contract (bridge).
    await startWebMode(runtime, controller, ctx.parsed.port);
    return;
  }
  runTtyMode(ctx, runtime, controller, initialResult);
}

/** Chế độ in (headless): cycle model đầu tiên rồi in ra stdout và thoát. */
async function runPrintMode(
  runtime: AgentSessionRuntime,
  disposeRuntime: () => Promise<void>,
): Promise<void> {
  const result = await runtime.cycleModel("forward");
  if (!result) {
    logger.info("Không có model khả dụng để cycle.");
    process.exit(1);
  }
  logger.info(formatPrintResult(result, runtime.getPerformanceStats?.()));
  await disposeRuntime();
  process.exit(0);
}

function runHttpMode(
  parsed: ReturnType<typeof parseArgs>,
  runtime: AgentSessionRuntime,
  controller: InteractiveController,
): void {
  const { port, host } = resolveHttpBindOptions(parsed);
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
    logHttpServerStarted(host, actualPort, authToken);
  }).catch((err) => {
    logger.error("Failed to start HTTP server:", { error: err });
    process.exit(1);
  });
}

function resolveHttpBindOptions(parsed: ReturnType<typeof parseArgs>): { port: number; host: string } {
  // `--port 0` phải giữ nguyên 0 (cổng tự do) — `|| 3000` từng biến 0 thành
  // 3000 và ghi đè cả port hợp lệ.
  const port = typeof parsed.port === "number" && Number.isFinite(parsed.port) ? parsed.port : DEFAULT_PORT;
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
  return { port, host };
}

function logHttpServerStarted(host: string, actualPort: number, authToken: string): void {
  // In cổng THỰC (với --port 0 đây là cổng OS chọn, không phải 0).
  logger.info(`HTTP API server running on ${host}:${actualPort}`);
  // Mode http/rpc: stdout là KÊNH DUY NHẤT giao token cho client của chính
  // người dùng (script ngoài) — bỏ dòng này sẽ chặt workflows đang dùng.
  // Web mode KHÔNG in token (URL chỉ chứa ticket one-time). Rủi ro còn
  // nhận: stdout pipe vào log file thì token lộ — xem AUDIT.md F-11.
  logger.info(`HTTP API auth token: ${authToken}`);
}

/** Default: Ink TUI mode. Lưu tin nhắn ban đầu gửi sau khi TUI khởi động. */
function runTtyMode(
  ctx: CliContext,
  runtime: AgentSessionRuntime,
  controller: InteractiveController,
  initialResult: InitialMessageResult,
): void {
  // Cung cấp danh sách lệnh slash built-in cho gợi ý trong ô nhập.
  (globalThis as { __PICRO_SLASH_COMMANDS__?: Array<{ name: string; description?: string }> }).__PICRO_SLASH_COMMANDS__ =
    listSlashCommands();

  // Xây dựng danh sách tin nhắn ban đầu: initialMessage (đã gộp stdin+file+msg đầu)
  // cộng các messages còn lại từ CLI. Không gửi trước đây: TUI chưa render,
  // lỗi model/auth sẽ không hiển thị overlay.
  startInteractiveApp({
    runtime,
    controller,
    initialMessages: buildCliInitialMessages(ctx.parsed, initialResult),
  });
}

function buildCliInitialMessages(
  parsed: ReturnType<typeof parseArgs>,
  initialResult: InitialMessageResult,
): string[] {
  const initialMessages: string[] = [];
  if (initialResult.initialMessage) {
    initialMessages.push(initialResult.initialMessage);
  }
  for (const msg of parsed.messages) {
    initialMessages.push(msg);
  }
  return initialMessages;
}

main().catch((err) => {
  logger.error("Fatal error:", { error: err });
  process.exit(1);
});