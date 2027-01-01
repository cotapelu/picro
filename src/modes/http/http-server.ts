// HTTP API Mode - port ý tưởng từ pi-mono

// Chạy như server REST/WebSocket, cho phép gọi agent từ bên ngoài.
// Đây là KÊNH VẬN CHUYỂN chính thức cho Web UI (picro --web): Web gọi contract
// `InteractiveControllerLike` qua HTTP/WS; controller (backend) không biết UI là ai.
// Viết lại bằng TypeScript, không copy code.
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */
import http from "http";
import { WebSocketServer, WebSocket } from "ws";
import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { InteractiveController } from "../interactive/interactive-controller.js";
import type { InteractiveControllerLike, SessionScope, SessionSortMode, SessionNameFilter } from "../interactive/controller-bridge.js";
import { globalRetryMetrics } from "../../agent/retry-policy.js";
import { InMemoryIdempotencyStore, withIdempotency, type IdempotencyResult } from "../../resilience/idempotency.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getLogger } from '../../observability/logger.js';
const STATUS_OK = 200;
const STATUS_BAD_REQUEST = 400;
const STATUS_UNAUTHORIZED = 401;
const STATUS_FORBIDDEN = 403;
const STATUS_NOT_FOUND = 404;
const STATUS_CONFLICT = 409;
const STATUS_SERVER_ERROR = 500;
const WS_TERMINATE = 1001;
const WS_POLICY_VIOLATION = 1008;
const logger = getLogger('picro');

// Named constants replacing magic numbers
const KILOBYTE = 1024;
const AUTH_TOKEN_BYTES = 32;
/** Ticket one-time cho URL Web UI (F-11): 32 byte ngẫu nhiên, hex. */
const WEB_TICKET_BYTES = 32;
/** Ticket chỉ sống ngắn như vậy và chỉ dùng được MỘT lần. */
const WEB_TICKET_TTL_MS = 60_000;
/** Header idempotency key cho /api/action (F-17). */
const IDEMPOTENCY_KEY_HEADER = "x-idempotency-key";
/** WS client có WS_AUTH_TIMEOUT_MS ms để gửi first-message auth, ngược lại close. */
const WS_AUTH_TIMEOUT_MS = 5000;
/** Chặn key rác/phình bộ nhớ: key dài hơn này bị từ chối (400). */
const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

interface HttpServerOptions {
  port?: number;
  host?: string;
  runtime: AgentSessionRuntimeInterface;
  controller: InteractiveController;
  authToken?: string;
  /** true = không in token ra console (Web mode in URL với token một lần). */
  quiet?: boolean;
}

/** Bối cảnh một request HTTP đang được dispatch qua các route. */
interface HttpRequestContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: string;
  method: string;
  path: string;
}

/** Hard cap on request bodies: unbounded accumulation let any client OOM the agent process. */
const MAX_BODY_BYTES = 10 * KILOBYTE * KILOBYTE; // 10MB

/** Method của request, mặc định GET khi thiếu. */
function reqMethod(req: http.IncomingMessage): string {
  return req.method || "GET";
}

export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return true;
  const h = host.replace(/^[["']+|["'\]]+$/g, "");
  return h === "localhost" || h === "::1" || h.startsWith("127.");
}

export class HttpServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private options: HttpServerOptions;
  private clients: Set<WebSocket> = new Set();
  /** WS clients chưa auth (chờ first-message `auth`). */
  private unauthClients: Map<WebSocket, NodeJS.Timeout> = new Map();
  private authToken: string;
  /**
   * Trạng thái ô nhập Web UI gửi lên (Rào cản 3): backend hooks
   * (getEditorText/getEditorCursor) đọc từ cache này vì không đọc được DOM.
   */
  private editorState: { text: string; cursor: number } = { text: "", cursor: 0 };
  /** Ticket one-time → token (F-11): ticket → thời điểm hết hạn (ms epoch). */
  private webTickets = new Map<string, number>();
  /**
   * Idempotency store cho /api/action (F-17 — AUDIT.md): in-memory, TTL 24h,
   * cleanup interval unref. Key một lần dùng cho nhiều payload khác nhau là
   * lỗi contract của CLIENT — server dedup theo key như chuẩn idempotency.
   */
  private readonly idempotencyStore = new InMemoryIdempotencyStore();
  /** Thư mục bundle Web UI (dist/web) — tính từ vị trí file đã build. */
  private readonly webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "web");

  constructor(options: HttpServerOptions) {
    this.options = options;
    // Sinh auth token ngẫu nhiên nếu không được cung cấp — LUÔN sinh và LUÔN enforce.
    this.authToken = options.authToken ?? randomBytes(AUTH_TOKEN_BYTES).toString("hex");
  }

  /**
   * So sánh token chống timing attack — CẤM dùng === trực tiếp với secret
   * (X.md §14: không giả định hệ thống an toàn). So độ dài trước vì
   * timingSafeEqual throw nếu hai buffer khác độ dài.
   */
  private safeTokenEqual(provided: string | null | undefined): boolean {
    if (typeof provided !== "string") return false;
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(this.authToken, "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  /** Kiểm tra auth token từ header Authorization hoặc query param ?token= */
  private checkAuth(req: http.IncomingMessage): boolean {
    // Header: Authorization: Bearer <token>
    const authHeader = req.headers["authorization"];
    if (authHeader && typeof authHeader === "string") {
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (match && this.safeTokenEqual(match[1])) return true;
    }

    // Query param: ?token=<token>
    try {
      const url = new URL(req.url || "", `http://${req.headers.host || "localhost"}`);
      if (this.safeTokenEqual(url.searchParams.get("token"))) return true;
    } catch {
      // Bỏ qua lỗi parse URL
    }

    return false;
  }

  /** Gửi phản hồi 401 Unauthorized */
  private sendUnauthorized(res: http.ServerResponse): void {
    res.writeHead(STATUS_UNAUTHORIZED, {
      "Content-Type": "application/json",
      "WWW-Authenticate": 'Bearer realm="picro"',
    });
    res.end(JSON.stringify({ error: "Unauthorized: missing or invalid auth token" }));
  }

  /** Token để nhúng vào URL khi mở Chrome --app (không log). */
  getAuthToken(): string {
    return this.authToken;
  }

  /**
   * Ticket one-time cho Web UI (F-11 — AUDIT.md): URL mở Chrome chứa ticket
   * ngắn hạn thay vì token dài hạn; trang web đổi ticket qua
   * POST /api/auth/exchange. Sweep ticket hết hạn mỗi lần tạo (store chỉ lớn
   * bằng số lần khởi động web mode — không unbounded).
   */
  createWebTicket(): string {
    const now = Date.now();
    for (const [ticket, expiresAt] of this.webTickets) {
      if (expiresAt <= now) this.webTickets.delete(ticket);
    }
    const ticket = randomBytes(WEB_TICKET_BYTES).toString("hex");
    this.webTickets.set(ticket, now + WEB_TICKET_TTL_MS);
    return ticket;
  }

  /**
   * Idempotency key từ header (F-17). undefined = không có key (hành vi cũ).
   * Key rỗng → coi như không có; key quá dài / sai kiểu → 400 (client biết
   * key invalid thay vì im lặng mất dedup).
   */
  private readIdempotencyKey(req: http.IncomingMessage): string | undefined {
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

  /** True chỉ khi ticket còn hạn CHƯA dùng — consume one-time ngay khi kiểm tra. */
  private consumeWebTicket(ticket: unknown): boolean {
    if (typeof ticket !== "string" || ticket.length === 0) return false;
    const expiresAt = this.webTickets.get(ticket);
    if (expiresAt === undefined) return false;
    this.webTickets.delete(ticket);
    return expiresAt > Date.now();
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.routeRequestAuth(req, res));
      this.setupWebSocketServer(this.server);

      // Ba trạng thái này là CALLBACK SLOT (view gán controller.onX = cb):
      // server gán broadcaster cho mọi WS client, chain với callback cũ.
      this.attachStateBroadcasters();

      this.server.listen(this.options.port, this.options.host, () => {
        const addr = this.server?.address();
        const port = typeof addr === "object" && addr ? addr.port : this.options.port;
        this.logStartupInfo(port);
        resolve(undefined);
      });

      this.server.on("error", (err: Error) => {
        reject(err);
      });
    });
  }

  /**
   *Boundary auth ở tầng server: route exempt thì đi thẳng vào handler, còn lại
   * phải có token hợp lệ. Health check exempt theo path đã tách query (probe
   * kiểu /health?verbose=1 không bị 401 oan); bundle tĩnh exempt vì browser
   * không kèm token khi tải file (ranh giới bảo mật là API, không phải file
   * tĩnh trên server loopback); /api/auth/exchange exempt vì bản thân ticket
   * là credential one-time ngắn hạn (F-11 — xem consumeWebTicket).
   */
  private routeRequestAuth(req: http.IncomingMessage, res: http.ServerResponse): void {
    const path = (req.url || "/").split("?")[0];
    const exempt = this.isAuthExemptRoute(req, path);
    if (!exempt && !this.checkAuth(req)) {
      this.sendUnauthorized(res);
      return;
    }
    void this.handleHttpRequest(req, res);
  }

  /** Route không cần token auth ở tầng server (xem routeRequestAuth). */
  private isAuthExemptRoute(req: http.IncomingMessage, path: string): boolean {
    if (path === "/health" && reqMethod(req) === "GET") return true;
    if (req.method === "GET" && (path === "/" || path === "/index.html" || path === "/app.js")) return true;
    if (path === "/api/auth/exchange" && req.method === "POST") return true;
    return false;
  }

  /** Dựng WebSocketServer gắn vào HTTP server + handler kết nối chưa auth. */
  private setupWebSocketServer(server: http.Server): void {
    // Cap WS frame size like HTTP bodies: the ws default (100MiB) let a
    // single huge frame spike memory past the HTTP MAX_BODY_BYTES bound.
    this.wss = new WebSocketServer({ server, maxPayload: MAX_BODY_BYTES });
    this.wss.on("connection", (ws: WebSocket, _req: http.IncomingMessage) => {
      this.handleUnauthWsConnection(ws);
    });
  }

  /**
   * WS handshake KHÔNG auth qua ?token= (token trong URL handshake rơi vào
   * browser history / proxy log / access log — vi phạm F-11). Client kết
   * nối chưa auth, server chờ first-message `auth` (xử lý trong
   * handleWebSocketMessage). Nếu không auth trong WsAuthTimeoutMS thì close.
   * registerWebClient chỉ được gọi sau khi auth thành công, nên KHÔNG gắn
   * lại handler message ở đó để tránh trùng lặp.
   */
  private handleUnauthWsConnection(ws: WebSocket): void {
    const timer = setTimeout(() => {
      if (!this.clients.has(ws)) {
        try { ws.close(WS_POLICY_VIOLATION, "Unauthorized: no auth message"); } catch { }
      }
    }, WS_AUTH_TIMEOUT_MS);
    this.unauthClients.set(ws, timer);
    // Mỗi client mới kết nối chưa auth: gắn handler xử lý first-message `auth`
    // (trong handleWebSocketMessage).
    ws.on("message", (data: string) => {
      void this.handleWebSocketMessage(ws, data);
    });
    // Không gọi registerWebClient ngay — chỉ đăng ký sau khi auth thành công.
  }

  /** Log thông tin khởi động + cảnh báo bảo mật nếu bind ngoài loopback. */
  private logStartupInfo(port: number | undefined): void {
    const bindHost = this.options.host || "0.0.0.0";
    logger.info(`Picro HTTP API server listening on ${bindHost}:${port}`);
    if (!this.options.quiet) {
      logger.info(`Auth token: ${this.authToken}`);
    }
    // Cảnh báo nếu bind ra ngoài loopback
    if (!isLoopbackHost(bindHost)) {
      logger.warn(
        `[security] HTTP API is bound to ${bindHost} (not loopback). ` +
        `Requests still require the auth token, but the token — and any ?token= URLs — ` +
        `can leak over the network (browser history, proxies, logs), and a leaked token ` +
        `allows driving the agent (including its bash tool) on this machine. ` +
        `Bind to 127.0.0.1 or put it behind an authenticating reverse proxy.`
      );
    }
  }

  /**
   * Chain broadcaster vào callback slot của controller (không ghi đè — Ink
   * hoặc test có thể đã gán): mỗi lần backend đổi queue/toolsExpanded/thinking
   * thì broadcast cho mọi Web client.
   */
  private attachStateBroadcasters(): void {
    const c = this.options.controller;
    const chain = <T>(slot: keyof InteractiveController, next: (v: T) => void) => {
      const prev = (c as any)[slot] as ((v: T) => void) | undefined;
      (c as any)[slot] = (v: T) => {
        try {
          prev?.(v);
        } catch {
          // best-effort
        }
        next(v);
      };
    };
    chain<{ steering: string[]; followUp: string[] }>("onQueueChange", (queue) =>
      this.broadcast({ type: "queue", queue }),
    );
    chain<boolean>("onToolsExpandedChange", (expanded) =>
      this.broadcast({ type: "toolsExpanded", expanded }),
    );
    chain<boolean>("onThinkingBlockChange", (hidden) =>
      this.broadcast({ type: "thinkingHidden", hidden }),
    );
  }

  stop(): void {
    // Hủy tất cả timer chờ auth của WS client chưa auth.
    this.unauthClients.forEach((timer, ws) => {
      clearTimeout(timer);
      try { ws.close(WS_TERMINATE, "Server stopping"); } catch { }
    });
    this.unauthClients.clear();

    if (this.wss) {
      this.wss.close();
    }
    this.clients.forEach((client) => client.close());
    this.clients.clear();
    if (this.server) {
      this.server.close();
    }
    this.idempotencyStore.destroy();
  }

  // ---------------------------------------------------------------------------
  // WebSocket: forward sự kiện contract + nhận lệnh UI
  // ---------------------------------------------------------------------------

  /**
   * Đăng ký một client Web: subscribe MỌI sự kiện contract của controller và
   * forward xuống client; đồng thời cài hooks editor để backend "gọi ngược"
   * view qua WS command (Rào cản 3). Ngắt toàn bộ khi client đóng.
   */
  private registerWebClient(ws: WebSocket): void {
    this.clients.add(ws);
    const c = this.options.controller as InteractiveControllerLike;
    const send = (obj: unknown): void => {
      if (ws.readyState === 1) ws.send(JSON.stringify(obj));
    };
    const unsubs: Array<() => void> = [];
    const on = (fn: (() => (() => void) | void) | undefined): void => {
      const unsub = typeof fn === "function" ? fn() : undefined;
      if (typeof unsub === "function") unsubs.push(unsub);
    };

    // Snapshot ban đầu (Rào cản 1: Web pre-fetch rồi getX() đọc cache).
    send({ type: "state", state: this.buildSnapshot() });

    // Gửi KÈM transcript mỗi lần messages đổi: bridge chỉ cập nhật transcript từ
    // snapshot 'state' — nếu không, Web UI treo transcript CŨ mãi (tin nhắn mới
    // không bao giờ hiện trong DOM dù 'messages' vẫn tới).
    on(() => c.onMessage((messages) => send({ type: "messages", messages, transcript: c.getTranscript() })));
    on(() => c.subscribeEvents((event) => send({ type: "event", event })));
    on(() => c.onStatusChange((status) => send({ type: "status", status })));
    on(() => c.onToast((toast, removed) => send({ type: "toast", toast, removed: !!removed })));
    on(() => c.onIndicator((indicator) => send({ type: "indicator", indicator })));
    on(() => c.onOverlayRequest((overlay) => send({ type: "overlay", overlay })));
    on(() => c.onOverlayClose(() => send({ type: "overlay", overlay: { kind: "none" } })));
    on(() => c.onFooterDataChange?.((footer) => send({ type: "footer", footer })));

    // Hooks editor: backend đọc state Web gửi lên; lệnh ghi/clear/xóa đi xuống client.
    this.setupEditorCallbacks(c, send);

    ws.on("close", () => {
      this.handleWebSocketClose(ws, unsubs);
    });
    // `ws.on("message")` đã được gắn trong handler `connection` (khi client
    // chưa auth) — KHÔNG gắn lại ở đây để tránh xử lý trùng tin nhắn.
  }

  /** Cài các callback editor cho Web client. */
  private setupEditorCallbacks(c: InteractiveControllerLike, send: (obj: unknown) => void): void {
    c.onEditorCallbacks?.({
      clear: () => send({ type: "cmd", cmd: "editor.clear" }),
      read: () => this.editorState.text,
      setText: (text: string) => {
        this.editorState.text = text;
        send({ type: "cmd", cmd: "editor.setText", text });
      },
      insert: (text: string) => send({ type: "cmd", cmd: "editor.insert", text }),
      cursor: () => this.editorState.cursor,
    });
  }

  /** Xử lý sự kiện đóng WebSocket của client. */
  private handleWebSocketClose(ws: WebSocket, unsubs: Array<() => void>): void {
    unsubs.forEach((fn) => {
      try {
        fn();
      } catch {
        // best-effort unsubscribe
      }
    });
    this.clients.delete(ws);
    this.unauthClients.delete(ws);
  }

  /** Snapshot đồng bộ toàn bộ state contract cho Web pre-fetch (Rào cản 1). */
  buildSnapshot(): Record<string, unknown> {
    const c = this.options.controller as InteractiveControllerLike;
    return {
      messages: c.getMessages(),
      status: c.getStatus(),
      toasts: c.getToasts(),
      transcript: c.getTranscript(),
      queue: c.getQueue?.() ?? { steering: [], followUp: [] },
      history: c.getHistory(),
      footer: c.getFooterData?.() ?? { extensions: [], custom: {} },
      toolsExpanded: c.getToolsExpanded?.() ?? false,
      thinkingHidden: c.getThinkingBlockHidden?.() ?? false,
      promptTemplates: c.getPromptTemplates?.() ?? [],
      extensionCommands: c.getExtensionCommands?.() ?? [],
      skillCommands: c.getSkillCommands?.() ?? [],
      // Rào cản 2: transformer là function — chỉ gửi metadata.
      transformers: c.getMarkdownTransformerMetadata?.() ?? [{ type: "mermaid" }],
      editorState: this.editorState,
      authProviders: c.getAuthProviders?.() ?? [],
    };
  }

  /** Gửi phản hồi JSON — gom 20+ chỗ writeHead+end trùng lặp. */
  private sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  }

  /** Dispatch request tới route đầu tiên khớp; false = 404. */
  private async dispatchRoute(ctx: HttpRequestContext): Promise<boolean> {
    const routes: ReadonlyArray<(ctx: HttpRequestContext) => Promise<boolean>> = [
      this.routeHealth,
      this.routeAuthExchange,
      this.routeMetrics,
      this.routeStatic,
      this.routeApiState,
      this.routeApiSessions,
      this.routeApiSessionTree,
      this.routeApiPathSuggestions,
      this.routeApiAction,
      this.routeEditorState,
      this.routeLegacySessions,
      this.routePrompt,
      this.routeMessages,
      this.routeStatus,
    ];
    for (const route of routes) {
      if (await route.call(this, ctx)) return true;
    }
    return false;
  }

  private async routeHealth(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/health" || ctx.method !== "GET") return false;
    this.sendJson(ctx.res, STATUS_OK, { status: "ok", timestamp: Date.now() });
    return true;
  }

  /**
   * Đổi ticket one-time lấy token cho Web UI (F-11 — AUDIT.md): URL mở
   * Chrome chỉ chứa ticket; token dài hạn không bao giờ đi qua URL.
   */
  private async routeAuthExchange(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/api/auth/exchange" || ctx.method !== "POST") return false;
    const { req, res } = ctx;
    try {
      const body = JSON.parse(await this.readBody(req)) as { ticket?: unknown };
      if (!this.consumeWebTicket(body.ticket)) {
        this.sendJson(res, STATUS_FORBIDDEN, { error: "Invalid, expired, or already-used ticket" });
        return true;
      }
      this.sendJson(res, STATUS_OK, { token: this.authToken });
    } catch (err: any) {
      // JSON hỏng là lỗi client (400), không phải lỗi server (500).
      const isBadRequest = err?.statusCode === STATUS_BAD_REQUEST || err instanceof SyntaxError;
      this.sendJson(res, isBadRequest ? STATUS_BAD_REQUEST : STATUS_SERVER_ERROR, {
        error: err.message || "Ticket exchange failed",
      });
    }
    return true;
  }

  /** Prometheus metrics (text format) — auth required (system info). */
  private async routeMetrics(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/metrics" || ctx.method !== "GET") return false;
    const { req, res } = ctx;
    if (!this.checkAuth(req)) {
      this.sendUnauthorized(res);
      return true;
    }
    res.writeHead(STATUS_OK, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
    res.end(globalRetryMetrics.toTextFormat());
    return true;
  }

  /** Static Web UI bundle (dist/web) — chỉ file tĩnh, không traverse được. */
  private async routeStatic(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.method !== "GET") return false;
    return this.serveStatic(ctx.path, ctx.res);
  }

  /** Snapshot toàn bộ state (Web pre-fetch). */
  private async routeApiState(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/api/state" || ctx.method !== "GET") return false;
    this.sendJson(ctx.res, STATUS_OK, { state: this.buildSnapshot() });
    return true;
  }

  /** Danh sách phiên theo phạm vi (backend lọc cwd). */
  private async routeApiSessions(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/api/sessions" || ctx.method !== "GET") return false;
    const { res, url } = ctx;
    try {
      const scopeParam = new URL(url, "http://localhost").searchParams.get("scope");
      const scope: SessionScope = scopeParam === "all" ? "all" : "current";
      const c = this.options.controller as InteractiveControllerLike;
      const sessions = c.getSessions ? await c.getSessions(scope) : [];
      this.sendJson(res, STATUS_OK, { sessions });
    } catch (err: any) {
      this.sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to list sessions" });
    }
    return true;
  }

  /** Cây phiên đã xử lý sẵn (build tree, flatten, filter, sort). */
  private async routeApiSessionTree(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/api/session-tree" || ctx.method !== "GET") return false;
    const { res, url } = ctx;
    try {
      const params = new URL(url, "http://localhost").searchParams;
      const scope: SessionScope = params.get("scope") === "all" ? "all" : "current";
      const query = params.get("query") ?? "";
      const sortMode = (params.get("sortMode") as SessionSortMode) ?? "threaded";
      const nameFilter = (params.get("nameFilter") as SessionNameFilter) ?? "all";
      const c = this.options.controller as InteractiveControllerLike;
      const tree = c.getSessionTree
        ? await c.getSessionTree(scope, query, sortMode, nameFilter)
        : { roots: [], flatNodes: [] };
      this.sendJson(res, STATUS_OK, tree);
    } catch (err: any) {
      this.sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get session tree" });
    }
    return true;
  }

  /** Gợi ý đường dẫn cho autocomplete. */
  private async routeApiPathSuggestions(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/api/path-suggestions" || ctx.method !== "GET") return false;
    const { res, url } = ctx;
    try {
      const params = new URL(url, "http://localhost").searchParams;
      const prefix = params.get("prefix") ?? "";
      const c = this.options.controller as InteractiveControllerLike;
      const suggestions = c.getPathSuggestions ? await c.getPathSuggestions(prefix) : [];
      this.sendJson(res, STATUS_OK, suggestions);
    } catch (err: any) {
      this.sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get path suggestions" });
    }
    return true;
  }

  /**
   * Điều khiển: một endpoint cho mọi hành động ghi của contract.
   * F-17 (AUDIT.md): hỗ trợ idempotency key — client retry cùng key nhận lại
   * kết quả cũ thay vì double-execute mutation. Không key = hành vi cũ
   * (backward compatible); action THẤT BẠI không bị cache (retry được).
   */
  private async routeApiAction(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/api/action" || ctx.method !== "POST") return false;
    const { req, res } = ctx;
    try {
      const idemKey = this.readIdempotencyKey(req);
      const body = JSON.parse(await this.readBody(req));
      const outcome: IdempotencyResult<unknown> = idemKey
        ? await withIdempotency(
            () => this.dispatchAction(body),
            { store: this.idempotencyStore },
            idemKey,
          )
        : { executed: true, result: await this.dispatchAction(body) };
      if (outcome.error) throw outcome.error;
      this.sendJson(res, STATUS_OK, {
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
      this.sendJson(res, status, { ok: false, error: err.message || "Action failed" });
    }
    return true;
  }

  /** Web UI đẩy trạng thái ô nhập lên backend (Rào cản 3). */
  private async routeEditorState(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/api/editor-state" || ctx.method !== "POST") return false;
    const { req, res } = ctx;
    try {
      const body = JSON.parse(await this.readBody(req)) ?? {};
      this.editorState = {
        text: typeof body.text === "string" ? body.text : "",
        // Validate range: cursor phải là số nguyên không âm (X.md §14 —
        // validate type/range của mọi external input).
        cursor: Number.isInteger(body.cursor) && body.cursor >= 0 ? body.cursor : 0,
      };
      this.sendJson(res, STATUS_OK, { ok: true });
    } catch (err: any) {
      this.sendJson(res, STATUS_BAD_REQUEST, { error: err.message || "Invalid editor state" });
    }
    return true;
  }

  /** List sessions (entries của session manager) — endpoint cũ. */
  private async routeLegacySessions(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/sessions" || ctx.method !== "GET") return false;
    const { res } = ctx;
    try {
      const sessionMgr = (this.options.runtime.sessionManager as any) ?? {};
      const entries = sessionMgr.getEntries?.() || [];
      this.sendJson(res, STATUS_OK, { sessions: entries });
    } catch {
      this.sendJson(res, STATUS_SERVER_ERROR, { error: "Failed to list sessions" });
    }
    return true;
  }

  /** Send message — endpoint cũ. */
  private async routePrompt(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/prompt" || ctx.method !== "POST") return false;
    const { req, res } = ctx;
    try {
      const body = await this.readBody(req);
      const data = JSON.parse(body);
      const text = data.text || data.message || "";

      if (!text) {
        this.sendJson(res, STATUS_BAD_REQUEST, { error: "Missing text/message field" });
        return true;
      }

      await this.options.controller.sendMessage(text);
      this.sendJson(res, STATUS_OK, { status: "ok", message: "Message sent" });
    } catch (err: any) {
      this.sendJson(res, STATUS_SERVER_ERROR, { error: err.message || "Failed to send message" });
    }
    return true;
  }

  /** Get messages — endpoint cũ. */
  private async routeMessages(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/messages" || ctx.method !== "GET") return false;
    try {
      const messages = this.options.controller.getMessages();
      this.sendJson(ctx.res, STATUS_OK, { messages });
    } catch (err: any) {
      this.sendJson(ctx.res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get messages" });
    }
    return true;
  }

  /** Get status — endpoint cũ. */
  private async routeStatus(ctx: HttpRequestContext): Promise<boolean> {
    if (ctx.path !== "/status" || ctx.method !== "GET") return false;
    try {
      const status = this.options.controller.getStatus();
      this.sendJson(ctx.res, STATUS_OK, { status });
    } catch (err: any) {
      this.sendJson(ctx.res, STATUS_SERVER_ERROR, { error: err.message || "Failed to get status" });
    }
    return true;
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url || "/";
    const method = req.method || "GET";
    const path = url.split("?")[0];
    const ctx: HttpRequestContext = { req, res, url, method, path };

    if (await this.dispatchRoute(ctx)) return;

    // 404
    this.sendJson(res, STATUS_NOT_FOUND, { error: "Not found" });
  }


  /**
   * Serve bundle Web UI từ dist/web. Chỉ cho phép đúng 2 file của bundle
   * (index.html, app.js) — không directory traversal, không serve src/.
   */
  private serveStatic(path: string, res: http.ServerResponse): boolean {
    const STATIC: Record<string, string> = {
      "/": "index.html",
      "/index.html": "index.html",
      "/app.js": "app.js",
    };
    const file = STATIC[path];
    if (!file) return false;
    const full = resolve(this.webDir, file);
    const base = resolve(this.webDir);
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

  /** Dispatch một hành động contract từ body {action, ...args}. */
  private async dispatchAction(body: any): Promise<unknown> {
    const c = this.options.controller as InteractiveControllerLike;
    const action = String(body?.action || "");

    for (const handler of [
      this.dispatchSimpleAction,
      this.dispatchEditorAction,
      this.dispatchSessionAction,
    ]) {
      // Lưu ý: KHÔNG dùng `??` — handler trả `null` cho action hợp lệ,
      // `??` sẽ coi null là chưa xử lý và rơi sang handler kế tiếp.
      const handled = await handler.call(this, c, action, body);
      if (handled !== undefined) return handled;
    }

    switch (action) {
      case "navigateTree":
        await c.navigateTree?.(String(body.entryId ?? ""));
        return null;
      case "fork":
        await c.fork?.(String(body.entryId ?? ""));
        return null;
      case "shutdown":
        await c.shutdownViaHook?.();
        return null;
      default: {
        const err = new Error(`Unknown action: ${action}`);
        (err as any).statusCode = 400;
        throw err;
      }
    }
  }

  /** Dispatch các hành động đơn giản (không cần return phức tạp). */
  private async dispatchSimpleAction(
    c: InteractiveControllerLike,
    action: string,
    body: any,
  ): Promise<unknown | undefined> {
    switch (action) {
      case "sendMessage":
        await c.sendMessage(String(body.text ?? ""));
        return null;
      case "runCommand":
        await c.runCommand(String(body.commandId ?? ""), body.args);
        return null;
      case "queueFollowUp":
        await c.queueFollowUp?.(String(body.text ?? ""));
        return null;
      case "restoreQueue":
        return c.restoreQueue?.() ?? 0;
      case "updateSetting":
        c.updateSetting?.(String(body.id ?? ""), String(body.value ?? ""));
        return null;
      case "handleCtrlC":
        c.handleCtrlC?.();
        return null;
      case "handleCtrlD":
        c.handleCtrlD?.();
        return null;
      case "handleCtrlZ":
        c.handleCtrlZ?.();
        return null;
      case "handleEscape":
        c.handleEscape?.();
        return null;
      case "cycleModel":
        await c.cycleModel?.(body.direction === "backward" ? "backward" : "forward");
        return null;
      default:
        return undefined;
    }
  }

  /** Dispatch các hành động liên quan trình chỉnh sửa và suy nghĩ. */
  private async dispatchEditorAction(
    c: InteractiveControllerLike,
    action: string,
    body: any,
  ): Promise<unknown | undefined> {
    switch (action) {
      case "cycleThinkingLevel":
        c.cycleThinkingLevel?.();
        return null;
      case "toggleToolExpansion":
        c.toggleToolExpansion?.();
        return null;
      case "toggleThinkingBlock":
        c.toggleThinkingBlock?.();
        return null;
      case "openExternalEditor":
        await c.openExternalEditor?.();
        return null;
      case "pasteFromClipboard":
        c.pasteFromClipboard?.(Array.isArray(body.files) ? body.files : [], String(body.text ?? ""));
        return null;
      default:
        return undefined;
    }
  }

  /** Dispatch các hành động liên quan phiên và API key. */
  private async dispatchSessionAction(
    c: InteractiveControllerLike,
    action: string,
    body: any,
  ): Promise<unknown | undefined> {
    switch (action) {
      case "setSessionScope":
        await c.setSessionScope?.(body.scope === "all" ? "all" : "current");
        return null;
      case "setApiKey":
        await c.setApiKey?.(String(body.provider ?? ""), String(body.apiKey ?? ""));
        return null;
      case "removeApiKey":
        await c.removeApiKey?.(String(body.provider ?? ""));
        return null;
      default:
        return undefined;
    }
  }

  /** Xử lý xác thực WebSocket: nếu chưa auth, từ chối hoặc đăng ký client. */
  private async handleWebSocketAuth(
    ws: WebSocket,
    msg: any,
    send: (obj: unknown) => void,
  ): Promise<boolean> {
    if (this.clients.has(ws)) return false;

    if (msg.type === "auth" && typeof msg.token === "string") {
      if (this.safeTokenEqual(msg.token)) {
        const timer = this.unauthClients.get(ws);
        if (timer) clearTimeout(timer);
        this.unauthClients.delete(ws);
        this.registerWebClient(ws);
        send({ type: "auth", ok: true });
      } else {
        send({ type: "auth", ok: false, error: "Invalid token" });
        try { ws.close(WS_POLICY_VIOLATION, "Unauthorized: invalid token"); } catch { }
      }
    } else {
      send({ type: "auth", ok: false, error: "Authentication required" });
      try { ws.close(WS_POLICY_VIOLATION, "Unauthorized: authentication required"); } catch { }
    }
    return true;
  }

  private async handleWebSocketMessage(ws: WebSocket, data: string): Promise<void> {
    const send = (obj: unknown): void => {
      if (ws.readyState === 1) ws.send(JSON.stringify(obj));
    };
    try {
      const msg = JSON.parse(data);

      // First-message auth (F-11 residual): WS handshake không dùng ?token=;
      // client phải gửi {type: "auth", token} làm tin nhắn đầu tiên. Nếu chưa
      // auth, từ chối mọi message khác (trừ auth).
      if (await this.handleWebSocketAuth(ws, msg, send)) return;

      await this.handleWebSocketMessageType(ws, msg, send);
    } catch (err: any) {
      send({ type: "error", message: err.message || "Unknown error" });
    }
  }

  /** Xử lý các loại tin nhắn WebSocket sau khi đã xác thực. */
  private async handleWebSocketMessageType(
    ws: WebSocket,
    msg: any,
    send: (obj: unknown) => void,
  ): Promise<void> {
    // Web UI đẩy editor state (thay cho POST /api/editor-state khi dùng WS).
    if (msg.type === "editorState") {
      this.editorState = {
        text: typeof msg.text === "string" ? msg.text : "",
        cursor: Number.isInteger(msg.cursor) && msg.cursor >= 0 ? msg.cursor : 0,
      };
      send({ type: "ack", ok: true });
      return;
    }

    // Hành động contract qua WS (song song POST /api/action).
    if (msg.type === "action") {
      const result = await this.dispatchAction(msg);
      send({ type: "ack", action: msg.action, ok: true, result: result ?? null });
      return;
    }

    await this.handleWebSocketMessageSwitch(msg, send);
  }

  /** Xử lý các loại tin nhắn WebSocket qua switch statement. */
  private async handleWebSocketMessageSwitch(
    msg: any,
    send: (obj: unknown) => void,
  ): Promise<void> {
    switch (msg.type) {
      case "prompt": {
        await this.options.controller.sendMessage(msg.text || msg.message || "");
        const messages = this.options.controller.getMessages();
        send({ type: "messages", messages });
        break;
      }

      case "get_messages": {
        const messages = this.options.controller.getMessages();
        send({ type: "messages", messages });
        break;
      }

      case "get_status": {
        const status = this.options.controller.getStatus();
        send({ type: "status", status });
        break;
      }

      case "get_state": {
        send({ type: "state", state: this.buildSnapshot() });
        break;
      }

      case "command": {
        await this.options.controller.runCommand(msg.command, msg.args);
        const messages = this.options.controller.getMessages();
        send({ type: "messages", messages });
        break;
      }

      default:
        send({ type: "error", message: "Unknown message type" });
    }
  }

  private async readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let body = "";
      let bytes = 0;
      let aborted = false;
      req.on("data", (chunk: string) => {
        if (aborted) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_BODY_BYTES) {
          aborted = true;
          reject(new Error(`Request body too large (limit ${MAX_BODY_BYTES} bytes)`));
          req.destroy();
          return;
        }
        body += chunk;
      });
      req.on("end", () => {
        if (!aborted) resolve(body);
      });
      req.on("error", (err: Error) => {
        if (!aborted) reject(err);
      });
    });
  }

  // Broadcast message to all WebSocket clients
  broadcast(message: any): void {
    const data = JSON.stringify(message);
    this.clients.forEach((client) => {
      if (client.readyState === 1) {
        client.send(data);
      }
    });
  }
}
