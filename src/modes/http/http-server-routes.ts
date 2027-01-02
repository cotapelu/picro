// HTTP server — route handlers (tách từ http-server.ts, Iteration 116, phương
// án collaborator). Routes là hàm nhận `HttpRouteDeps` (services do server 주입);
// không giữ state, không access private server.
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import http from "http";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globalRetryMetrics } from "../../agent/retry-policy.js";
import { withIdempotency, type InMemoryIdempotencyStore, type IdempotencyResult } from "../../resilience/idempotency.js";
import type { InteractiveControllerLike, SessionScope, SessionSortMode, SessionNameFilter } from "../interactive/controller-bridge.js";
import { sendJson, readBody, dispatchAction } from "./http-server-actions.js";
import type { HttpAuthManager } from "./http-server-auth.js";

const STATUS_OK = 200;
const STATUS_BAD_REQUEST = 400;
const STATUS_FORBIDDEN = 403;
const STATUS_NOT_FOUND = 404;
const STATUS_CONFLICT = 409;
const STATUS_SERVER_ERROR = 500;
const STATUS_SERVICE_UNAVAILABLE = 503;
/** Header idempotency key cho /api/action (F-17). */
const IDEMPOTENCY_KEY_HEADER = "x-idempotency-key";
/** Chặn key rác/phình bộ nhớ: key dài hơn này bị từ chối (400). */
const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

/** Bối cảnh một request HTTP đang được dispatch qua các route. */
export interface HttpRequestContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: string;
  method: string;
  path: string;
}

/** Services routes cần từ server (server build một lần, đóng băng reference). */
export interface HttpRouteDeps {
  auth: HttpAuthManager;
  buildSnapshot: () => Record<string, unknown>;
  controller: InteractiveControllerLike;
  /** Chỉ /sessions cần — lấy entries. Tối thiểu, không phụ thuộc runtime type. */
  sessionManager: { getEntries?(): unknown[] };
  idempotencyStore: InMemoryIdempotencyStore;
  getEditorState: () => { text: string; cursor: number };
  setEditorState: (state: { text: string; cursor: number }) => void;
  getWebDir: () => string;
}

type RouteHandler = (ctx: HttpRequestContext, deps: HttpRouteDeps) => Promise<boolean>;

/** Dispatch request tới route đầu tiên khớp; false = 404. */
export async function dispatchRoute(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  const routes: ReadonlyArray<RouteHandler> = [
    routeHealth,
    routeAuthExchange,
    routeMetrics,
    routeStatic,
    routeApiState,
    routeApiSessions,
    routeApiSessionTree,
    routeApiPathSuggestions,
    routeApiAction,
    routeEditorState,
    routeLegacySessions,
    routePrompt,
    routeMessages,
    routeStatus,
  ];
  for (const route of routes) {
    if (await route(ctx, deps)) return true;
  }
  return false;
}

async function routeHealth(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.method !== "GET") return false;
  const { path, res } = ctx;
  if (path === "/health/live") {
    // Liveness: process đang nhận request = sống; probe không bao giờ fail.
    // Ready THẬT nằm ở /health + /health/ready (F-10 — health reflect real state).
    sendJson(res, STATUS_OK, { status: "ok", timestamp: Date.now() });
    return true;
  }
  if (path !== "/health" && path !== "/health/ready") return false;
  const checks = runHealthChecks(deps);
  const healthy = Object.values(checks).every((v) => v === "ok" || v === "n/a");
  sendJson(res, healthy ? STATUS_OK : STATUS_SERVICE_UNAVAILABLE, {
    status: healthy ? "ok" : "error",
    timestamp: Date.now(),
    checks,
  });
  return true;
}

/**
 * F-10 (AUDIT.md): readiness thật của core object graph — controller +
 * sessionManager phản hồi. "n/a" = dependency không thuộc deployment này
 * (vd test wiring tối giản); chỉ "error:" làm readiness fail.
 */
function runHealthChecks(deps: HttpRouteDeps): Record<string, string> {
  const checks: Record<string, string> = {};
  try {
    deps.controller.getStatus();
    checks["controller"] = "ok";
  } catch (error) {
    checks["controller"] = `error: ${error instanceof Error ? error.message : String(error)}`;
  }
  try {
    if (deps.sessionManager === undefined) {
      checks["session"] = "n/a";
    } else {
      deps.sessionManager.getEntries?.();
      checks["session"] = "ok";
    }
  } catch (error) {
    checks["session"] = `error: ${error instanceof Error ? error.message : String(error)}`;
  }
  return checks;
}

/**
 * Đổi ticket one-time lấy token cho Web UI (F-11 — AUDIT.md): URL mở
 * Chrome chỉ chứa ticket; token dài hạn không bao giờ đi qua URL.
 */
async function routeAuthExchange(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/api/auth/exchange" || ctx.method !== "POST") return false;
  const { req, res } = ctx;
  try {
    const body = JSON.parse(await readBody(req)) as { ticket?: unknown };
    if (!deps.auth.consumeWebTicket(body.ticket)) {
      sendJson(res, STATUS_FORBIDDEN, { error: "Invalid, expired, or already-used ticket" });
      return true;
    }
    sendJson(res, STATUS_OK, { token: deps.auth.getAccessToken() });
  } catch (err: any) {
    // JSON hỏng là lỗi client (400), không phải lỗi server (500).
    const isBadRequest = err?.statusCode === STATUS_BAD_REQUEST || err instanceof SyntaxError;
    sendJson(res, isBadRequest ? STATUS_BAD_REQUEST : STATUS_SERVER_ERROR, {
      error: err.message || "Ticket exchange failed",
    });
  }
  return true;
}

/** Prometheus metrics (text format) — auth required (system info). */
async function routeMetrics(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/metrics" || ctx.method !== "GET") return false;
  const { req, res } = ctx;
  if (!deps.auth.checkAuth(req)) {
    deps.auth.sendUnauthorized(res);
    return true;
  }
  res.writeHead(STATUS_OK, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
  res.end(globalRetryMetrics.toTextFormat());
  return true;
}

/** Static Web UI bundle (dist/web) — chỉ file tĩnh, không traverse được. */
async function routeStatic(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.method !== "GET") return false;
  return serveStatic(ctx.path, ctx.res, deps.getWebDir());
}

/** Snapshot toàn bộ state (Web pre-fetch). */
async function routeApiState(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/api/state" || ctx.method !== "GET") return false;
  sendJson(ctx.res, STATUS_OK, { state: deps.buildSnapshot() });
  return true;
}

/** Danh sách phiên theo phạm vi (backend lọc cwd). */
async function routeApiSessions(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/api/sessions" || ctx.method !== "GET") return false;
  const { res, url } = ctx;
  try {
    const scopeParam = new URL(url, "http://localhost").searchParams.get("scope");
    const scope: SessionScope = scopeParam === "all" ? "all" : "current";
    const sessions = deps.controller.getSessions ? await deps.controller.getSessions(scope) : [];
    sendJson(res, STATUS_OK, { sessions });
  } catch (err: any) {
    sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to list sessions" });
  }
  return true;
}

/** Cây phiên đã xử lý sẵn (build tree, flatten, filter, sort). */
async function routeApiSessionTree(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/api/session-tree" || ctx.method !== "GET") return false;
  const { res, url } = ctx;
  try {
    const params = new URL(url, "http://localhost").searchParams;
    const scope: SessionScope = params.get("scope") === "all" ? "all" : "current";
    const query = params.get("query") ?? "";
    const sortMode = (params.get("sortMode") as SessionSortMode) ?? "threaded";
    const nameFilter = (params.get("nameFilter") as SessionNameFilter) ?? "all";
    const tree = deps.controller.getSessionTree
      ? await deps.controller.getSessionTree(scope, query, sortMode, nameFilter)
      : { roots: [], flatNodes: [] };
    sendJson(res, STATUS_OK, tree);
  } catch (err: any) {
    sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get session tree" });
  }
  return true;
}

/** Gợi ý đường dẫn cho autocomplete. */
async function routeApiPathSuggestions(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/api/path-suggestions" || ctx.method !== "GET") return false;
  const { res, url } = ctx;
  try {
    const params = new URL(url, "http://localhost").searchParams;
    const prefix = params.get("prefix") ?? "";
    const suggestions = deps.controller.getPathSuggestions ? await deps.controller.getPathSuggestions(prefix) : [];
    sendJson(res, STATUS_OK, suggestions);
  } catch (err: any) {
    sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get path suggestions" });
  }
  return true;
}

/**
 * Điều khiển: một endpoint cho mọi hành động ghi của contract.
 * F-17 (AUDIT.md): hỗ trợ idempotency key — client retry cùng key nhận lại
 * kết quả cũ thay vì double-execute mutation. Không key = hành vi cũ
 * (backward compatible); action THẤT BẠI không bị cache (retry được).
 */
async function routeApiAction(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/api/action" || ctx.method !== "POST") return false;
  const { req, res } = ctx;
  try {
    const idemKey = readIdempotencyKey(req);
    const body = JSON.parse(await readBody(req));
    const outcome: IdempotencyResult<unknown> = idemKey
      ? await withIdempotency(
          () => dispatchAction(deps.controller, body),
          { store: deps.idempotencyStore },
          idemKey,
        )
      : { executed: true, result: await dispatchAction(deps.controller, body) };
    if (outcome.error) throw outcome.error;
    sendJson(res, STATUS_OK, {
      ok: true,
      result: outcome.result ?? null,
      idempotentReplay: !outcome.executed,
    });
  } catch (err: any) {
    // JSON hỏng / key invalid là lỗi client (400); key trùng đang chạy là
    // 409 (request đầu chưa xong); còn lại 500.
    const isConflict = typeof err?.message === "string" && err.message.includes("already in progress");
    const isBadRequest = err?.statusCode === STATUS_BAD_REQUEST || err instanceof SyntaxError;
    const status = isConflict ? STATUS_CONFLICT : isBadRequest ? STATUS_BAD_REQUEST : STATUS_SERVER_ERROR;
    sendJson(res, status, { ok: false, error: err.message || "Action failed" });
  }
  return true;
}

/** Web UI đẩy trạng thái ô nhập lên backend (Rào cản 3). */
async function routeEditorState(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/api/editor-state" || ctx.method !== "POST") return false;
  const { req, res } = ctx;
  try {
    const body = JSON.parse(await readBody(req)) ?? {};
    deps.setEditorState({
      text: typeof body.text === "string" ? body.text : "",
      // Validate range: cursor phải là số nguyên không âm (X.md §14 —
      // validate type/range của mọi external input).
      cursor: Number.isInteger(body.cursor) && body.cursor >= 0 ? body.cursor : 0,
    });
    sendJson(res, STATUS_OK, { ok: true });
  } catch (err: any) {
    sendJson(res, STATUS_BAD_REQUEST, { error: err.message || "Invalid editor state" });
  }
  return true;
}

/** List sessions (entries của session manager) — endpoint cũ. */
async function routeLegacySessions(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/sessions" || ctx.method !== "GET") return false;
  const { res } = ctx;
  try {
    const sessionMgr = deps.sessionManager ?? {};
    const entries = sessionMgr.getEntries?.() || [];
    sendJson(res, STATUS_OK, { sessions: entries });
  } catch {
    sendJson(res, STATUS_SERVER_ERROR, { error: "Failed to list sessions" });
  }
  return true;
}

/** Send message — endpoint cũ. */
async function routePrompt(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/prompt" || ctx.method !== "POST") return false;
  const { req, res } = ctx;
  try {
    const body = await readBody(req);
    const data = JSON.parse(body);
    const text = data.text || data.message || "";

    if (!text) {
      sendJson(res, STATUS_BAD_REQUEST, { error: "Missing text/message field" });
      return true;
    }

    await deps.controller.sendMessage(text);
    sendJson(res, STATUS_OK, { status: "ok", message: "Message sent" });
  } catch (err: any) {
    sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to send message" });
  }
  return true;
}

/** Get messages — endpoint cũ. */
async function routeMessages(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/messages" || ctx.method !== "GET") return false;
  try {
    const messages = deps.controller.getMessages();
    sendJson(ctx.res, STATUS_OK, { messages });
  } catch (err: any) {
    sendJson(ctx.res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get messages" });
  }
  return true;
}

/** Get status — endpoint cũ. */
async function routeStatus(ctx: HttpRequestContext, deps: HttpRouteDeps): Promise<boolean> {
  if (ctx.path !== "/status" || ctx.method !== "GET") return false;
  try {
    const status = deps.controller.getStatus();
    sendJson(ctx.res, STATUS_OK, { status });
  } catch (err: any) {
    sendJson(ctx.res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get status" });
  }
  return true;
}

/** Entry point dispatch một request (server gọi sau khi qua auth-exempt gate). */
export async function handleHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: HttpRouteDeps,
): Promise<void> {
  const url = req.url || "/";
  const method = req.method || "GET";
  const path = url.split("?")[0] ?? "";
  const ctx: HttpRequestContext = { req, res, url, method, path };

  if (await dispatchRoute(ctx, deps)) return;

  // 404
  sendJson(res, STATUS_NOT_FOUND, { error: "Not found" });
}

/**
 * Serve bundle Web UI từ dist/web. Chỉ cho phép đúng 2 file của bundle
 * (index.html, app.js) — không directory traversal, không serve src/.
 */
export function serveStatic(path: string, res: http.ServerResponse, webDir: string): boolean {
  const STATIC: Record<string, string> = {
    "/": "index.html",
    "/index.html": "index.html",
    "/app.js": "app.js",
  };
  const file = STATIC[path];
  if (!file) return false;
  const full = resolve(webDir, file);
  const base = resolve(webDir);
  if (!full.startsWith(base)) return false;
  if (!existsSync(full)) {
    res.writeHead(STATUS_NOT_FOUND, { "Content-Type": "text/plain" });
    res.end("Web bundle not found — chạy: npm run build:web");
    return true;
  }
  const contentType = file.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript";
  res.writeHead(STATUS_OK, { "Content-Type": contentType });
  res.end(readFileSync(full));
  return true;
}

/**
 * Idempotency key từ header (F-17). undefined = không có key (hành vi cũ).
 * Key rỗng → coi như không có; key quá dài / sai kiểu → 400 (client biết
 * key invalid thay vì im lặng mất dedup).
 */
export function readIdempotencyKey(req: http.IncomingMessage): string | undefined {
  const raw = req.headers[IDEMPOTENCY_KEY_HEADER];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw Object.assign(new Error("Invalid idempotency key header"), { statusCode: 400 });
  }
  const key = raw.trim();
  if (key.length === 0) return undefined;
  if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw Object.assign(
      new Error(`Idempotency key too long (max ${IDEMPOTENCY_KEY_MAX_LENGTH} characters)`),
      { statusCode: 400 },
    );
  }
  return key;
}