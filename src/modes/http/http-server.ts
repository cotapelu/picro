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
import type { InteractiveControllerLike } from "../interactive/controller-bridge.js";
import { InMemoryIdempotencyStore } from "../../resilience/idempotency.js";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getLogger, getCorrelationId } from '../../observability/logger.js';
// F-10 correlation ID E2E: ALS requestId theo request (log + agent run cùng ID).
import { runWithRequestContext } from '../../observability/request-context.js';
import { MAX_BODY_BYTES, dispatchAction } from "./http-server-actions.js";
import { HttpAuthManager, AUTH_TOKEN_BYTES } from "./http-server-auth.js";
import { handleHttpRequest, type HttpRouteDeps } from "./http-server-routes.js";
const WS_TERMINATE = 1001;
const WS_POLICY_VIOLATION = 1008;
/** WS client có WS_AUTH_TIMEOUT_MS ms để gửi first-message auth, ngược lại close. */
const WS_AUTH_TIMEOUT_MS = 5000;
const logger = getLogger('picro');

interface HttpServerOptions {
  port?: number;
  host?: string;
  runtime: AgentSessionRuntimeInterface;
  controller: InteractiveController;
  authToken?: string;
  /** true = không in token ra console (Web mode in URL với token một lần). */
  quiet?: boolean;
}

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
  private readonly auth: HttpAuthManager;
  private readonly routeDeps: HttpRouteDeps;
  /**
   * Trạng thái ô nhập Web UI gửi lên (Rào cản 3): backend hooks
   * (getEditorText/getEditorCursor) đọc từ cache này vì không đọc được DOM.
   */
  private editorState: { text: string; cursor: number } = { text: "", cursor: 0 };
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
    this.auth = new HttpAuthManager(options.authToken ?? randomBytes(AUTH_TOKEN_BYTES).toString("hex"));
    this.routeDeps = {
      auth: this.auth,
      buildSnapshot: () => this.buildSnapshot(),
      controller: this.controllerLike,
      sessionManager: options.runtime.sessionManager,
      idempotencyStore: this.idempotencyStore,
      getEditorState: () => this.editorState,
      setEditorState: (state) => { this.editorState = state; },
      // arrow capture `this` lexical — đọc webDir live (test có thể override sau start).
      getWebDir: () => this.webDir,
    };
  }

  /** Cast tập trung 1 lần: controller cụ thể → contract Web dùng chung. */
  private get controllerLike(): InteractiveControllerLike {
    return this.options.controller as InteractiveControllerLike;
  }

  /** Token để nhúng vào URL khi mở Chrome --app (không log). */
  getAuthToken(): string {
    return this.auth.getAccessToken();
  }

  /**
   * Ticket one-time cho Web UI (F-11 — AUDIT.md): URL mở Chrome chứa ticket
   * ngắn hạn thay vì token dài hạn; trang web đổi ticket qua
   * POST /api/auth/exchange.
   */
  createWebTicket(): string {
    return this.auth.createWebTicket();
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
    const path = (req.url || "/").split("?")[0] ?? "";
    // F-10 correlation ID E2E: nhận X-Request-ID (hoặc sinh UUID) → echo lên
    // response + ALS context để mọi log trong quá trình xử lý request (kể cả
    // agent run trigger từ handler) chia sẻ MỘT id.
    const requestId = getCorrelationId(req.headers);
    res.setHeader("X-Request-ID", requestId);
    const exempt = this.isAuthExemptRoute(req, path);
    if (!exempt && !this.auth.checkAuth(req)) {
      this.auth.sendUnauthorized(res);
      return;
    }
    runWithRequestContext(requestId, () => {
      void handleHttpRequest(req, res, this.routeDeps);
    });
  }

  /** Route không cần token auth ở tầng server (xem routeRequestAuth). */
  private isAuthExemptRoute(req: http.IncomingMessage, path: string): boolean {
    // F-10: cả 3 health endpoint exempt (probe không cần token; ready-check
    // không lộ dữ liệu nhạy cảm — chỉ status + checks summary).
    if ((path === "/health" || path === "/health/live" || path === "/health/ready") && reqMethod(req) === "GET") return true;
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
        try { ws.close(WS_POLICY_VIOLATION, "Unauthorized: no auth message"); } catch { /* Best-effort close: socket may already be dead. */ }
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
      logger.info(`Auth token: ${this.auth.getAccessToken()}`);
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
      try { ws.close(WS_TERMINATE, "Server stopping"); } catch { /* Best-effort close during shutdown. */ }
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
    const c = this.controllerLike;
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
    const c = this.controllerLike;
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

  /** Xử lý xác thực WebSocket: nếu chưa auth, từ chối hoặc đăng ký client. */
  private async handleWebSocketAuth(
    ws: WebSocket,
    msg: any,
    send: (obj: unknown) => void,
  ): Promise<boolean> {
    if (this.clients.has(ws)) return false;

    if (msg.type === "auth" && typeof msg.token === "string") {
      if (this.auth.safeTokenEqual(msg.token)) {
        const timer = this.unauthClients.get(ws);
        if (timer) clearTimeout(timer);
        this.unauthClients.delete(ws);
        this.registerWebClient(ws);
        send({ type: "auth", ok: true });
      } else {
        send({ type: "auth", ok: false, error: "Invalid token" });
        try { ws.close(WS_POLICY_VIOLATION, "Unauthorized: invalid token"); } catch { /* Best-effort close: socket may already be dead. */ }
      }
    } else {
      send({ type: "auth", ok: false, error: "Authentication required" });
      try { ws.close(WS_POLICY_VIOLATION, "Unauthorized: authentication required"); } catch { /* Best-effort close: socket may already be dead. */ }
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
    _ws: WebSocket,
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
      const result = await dispatchAction(this.controllerLike, msg);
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
