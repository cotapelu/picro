// HttpControllerBridge — impl `InteractiveControllerLike` cho Web UI.
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */
//
// Cùng hành vi với Ink (cùng contract), nhưng mỗi lần gọi là một request
// HTTP/WS tới tiến trình Node đang chạy backend:
//   - Đọc (getX): trả từ CACHE — nạp một lần qua `ready()` (GET /api/state),
//     cập nhật realtime qua WS events (Rào cản 1: contract đồng bộ).
//   - Ghi: POST /api/action (hoặc WS action).
//   - Backend "gọi ngược" view (editor.clear/setText/insert): WS cmd từ server,
//     bridge thực thi hook mà Web UI đăng ký (Rào cản 3).
//   - function không serialize (transformer): metadata → bridge dựng transformer
//     dùng chung từ `modes/interactive/renderers/mermaid.js` (Rào cản 2).
//
// File này thuần TS (chạy được trong browser): không import node:*.

import type {
  ChatMessageLike,
  ControllerStatus,
  FooterData,
  IndicatorState,
  InteractiveControllerLike,
  OverlayRequest,
  SessionInfo,
  SessionScope,
  SessionTreeResult,
  SessionSortMode,
  SessionNameFilter,
  ToastLike,
  TranscriptItem,
} from "../modes/interactive/controller-bridge.js";
import { createMermaidMarkdownTransformer } from "../modes/interactive/renderers/mermaid.js";

export interface HttpBridgeOptions {
  /** Ví dụ: http://127.0.0.1:3717 */
  baseUrl: string;
  /** Token auth sinh mỗi lần khởi động (nhúng trong URL khi mở Chrome --app). */
  token: string;
  /** Fetch implementation (browser: global; test: inject). */
  fetchFn?: typeof fetch;
  /** WebSocket factory (browser: global WebSocket; test: inject). */
  wsFactory?: (url: string) => WebSocket;
}

type Listener = (...args: any[]) => void;

const EMPTY_FOOTER: FooterData = { extensions: [], custom: {} };

export class HttpControllerBridge implements InteractiveControllerLike {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly wsFactory: (url: string) => WebSocket;
  private ws: WebSocket | null = null;

  // ---- Cache (Rào cản 1) ----------------------------------------------------
  private messages: ChatMessageLike[] = [];
  private status: ControllerStatus = { model: "unknown", tokens: "0/0", cwd: ".", isProcessing: false };
  private toasts: ToastLike[] = [];
  private transcript: TranscriptItem[] = [];
  private queue: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
  private history: readonly string[] = [];
  private footer: FooterData = EMPTY_FOOTER;
  private toolsExpanded = false;
  private thinkingHidden = false;
  private promptTemplates: Array<{ name: string; description?: string; argumentHint?: string }> = [];
  private extensionCommands: Array<{ name: string; description?: string; argumentHint?: string }> = [];
  private skillCommands: Array<{ name: string; description?: string }> = [];
  private transformerMetadata: Array<{ type: string }> = [];
  private authProviders: Array<{ id: string; name: string; hasKey: boolean }> = [];

  // ---- Listeners ------------------------------------------------------------
  private eventListeners = new Set<Listener>();
  private messageListeners = new Set<Listener>();
  private statusListeners = new Set<Listener>();
  private toastListeners = new Set<Listener>();
  private indicatorListeners = new Set<Listener>();
  private overlayRequestListeners = new Set<Listener>();
  private overlayCloseListeners = new Set<Listener>();
  private footerListeners = new Set<Listener>();
  private shutdownHooks = new Set<Listener>();
  private editorHooks: {
    clear: () => void;
    read: () => string;
    setText?: (text: string) => void;
    insert?: (text: string) => void;
    cursor?: () => number;
  } | null = null;
  /** Trạng thái ô nhập local (Web DOM) — đồng bộ lên backend khi cần. */
  private localEditor: { text: string; cursor: number } = { text: "", cursor: 0 };

  constructor(options: HttpBridgeOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? ((...args: any[]) => (globalThis as any).fetch(...args));
    this.wsFactory = options.wsFactory ?? ((url: string) => new WebSocket(url));
  }

  /**
   * Header auth cho request HTTP — Bearer thay cho `?token=` (F-11 — AUDIT.md):
   * token không được xuất hiện trong URL (browser history, proxy, access log).
   * Server chấp nhận cả hai; endpoint nào còn dùng query token là nợ kỹ thuật.
   */
  private authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { ...extra, Authorization: `Bearer ${this.token}` };
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Nạp snapshot (GET /api/state) + mở WS realtime. Web gọi MỘT LẦN trước khi
   * mount; sau đó mọi getX() đồng bộ đọc cache.
   */
  async ready(): Promise<void> {
    const res = await this.fetchFn(`${this.baseUrl}/api/state`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new Error(`bridge ready failed: HTTP ${res.status}`);
    const data = await res.json();
    this.applySnapshot(data.state ?? {});

    // WS handshake KHÔNG mang token trong URL (F-11 — tránh token rơi vào
    // browser history / proxy log / access log). Sau onopen, client gửi
    // {type: "auth", token} làm tin nhắn đầu tiên; server close nếu không auth
    // trong WS_AUTH_TIMEOUT_MS (5s).
    const wsUrl = `${this.baseUrl.replace(/^http/, "ws")}/`;
    await new Promise<void>((resolve, reject) => {
      const ws = this.wsFactory(wsUrl);
      this.ws = ws;
      let authed = false;
      ws.onopen = () => {
        // Gửi auth ngay sau khi kết nối mở (first-message auth).
        ws.send(JSON.stringify({ type: "auth", token: this.token }));
      };
      ws.onerror = () => { if (!authed) reject(new Error("bridge websocket failed")); };
      ws.onmessage = (ev: MessageEvent) => {
        const data = String(ev.data);
        // Chưa auth: chỉ xử lý auth response; sau auth: xử lý bình thường.
        if (!authed) {
          try {
            const msg = JSON.parse(data);
            if (msg.type === "auth") {
              if (msg.ok === true) {
                authed = true;
                resolve();
                return;
              } else {
                this.ws = null;
                reject(new Error(`bridge websocket auth failed: ${msg.error ?? "invalid token"}`));
                return;
              }
            }
          } catch { /* không phải JSON, bỏ qua */ }
          return;
        }
        this.handleServerMessage(data);
      };
      ws.onclose = () => {
        this.ws = null;
      };
    });
  }

  dispose(): void {
    this.ws?.close();
    this.ws = null;
    this.eventListeners.clear();
    this.messageListeners.clear();
    this.statusListeners.clear();
    this.toastListeners.clear();
    this.indicatorListeners.clear();
    this.overlayRequestListeners.clear();
    this.overlayCloseListeners.clear();
    this.footerListeners.clear();
    this.shutdownHooks.clear();
  }

  // ---------------------------------------------------------------------------
  // Reads (cache — Rào cản 1)
  // ---------------------------------------------------------------------------

  getMessages(): ChatMessageLike[] {
    return this.messages;
  }

  getStatus(): ControllerStatus {
    return this.status;
  }

  getToasts(): ToastLike[] {
    return this.toasts;
  }

  getTranscript(): TranscriptItem[] {
    return this.transcript;
  }

  loadTranscript(): void {
    // Backend tự phát transcript qua WS khi đổi — bridge không cần làm gì.
  }

  getQueue(): { steering: string[]; followUp: string[] } {
    return this.queue;
  }

  getHistory(): readonly string[] {
    return this.history;
  }

  getToolsExpanded(): boolean {
    return this.toolsExpanded;
  }

  getThinkingBlockHidden(): boolean {
    return this.thinkingHidden;
  }

  getFooterData(): FooterData {
    return this.footer;
  }

  getPromptTemplates(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return this.promptTemplates;
  }

  getExtensionCommands(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return this.extensionCommands;
  }

  getSkillCommands(): Array<{ name: string; description?: string }> {
    return this.skillCommands;
  }

  async getSessions(scope: SessionScope): Promise<SessionInfo[]> {
    const res = await this.fetchFn(`${this.baseUrl}/api/sessions?scope=${scope}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new Error(`getSessions failed: HTTP ${res.status}`);
    const data = await res.json();
    return (data.sessions ?? []) as SessionInfo[];
  }

  async getSessionTree(
    scope: SessionScope,
    query?: string,
    sortMode?: SessionSortMode,
    nameFilter?: SessionNameFilter,
  ): Promise<SessionTreeResult> {
    const params = new URLSearchParams({ scope });
    if (query) params.set("query", query);
    if (sortMode) params.set("sortMode", sortMode);
    if (nameFilter) params.set("nameFilter", nameFilter);
    const res = await this.fetchFn(`${this.baseUrl}/api/session-tree?${params.toString()}`, {
      headers: this.authHeaders(),
    });
    if (!res.ok) throw new Error(`getSessionTree failed: HTTP ${res.status}`);
    return (await res.json()) as SessionTreeResult;
  }

  getCwd(): string {
    // Cache cwd from initial state or default to "."
    return this.status.cwd || ".";
  }

  async getPathSuggestions(prefix: string): Promise<Array<{ value: string; label: string }>> {
    const res = await this.fetchFn(
      `${this.baseUrl}/api/path-suggestions?prefix=${encodeURIComponent(prefix)}`,
      { headers: this.authHeaders() },
    );
    if (!res.ok) throw new Error(`getPathSuggestions failed: HTTP ${res.status}`);
    return (await res.json()) as Array<{ value: string; label: string }>;
  }

  /**
   * Rào cản 2: backend trả metadata; bridge dựng transformer dùng chung.
   * Transformer extension: không khả dụng trên Web (báo qua metadata type).
   */
  getMarkdownTransformers(): readonly ReturnType<typeof createMermaidMarkdownTransformer>[] {
    if (!this.transformerMetadata.some((t) => t.type === "mermaid")) return [];
    return [
      createMermaidMarkdownTransformer({
        getMode: () => "off", // Web tự bật/tắt theo setting riêng nếu cần
      }),
    ];
  }

  getMarkdownTransformerMetadata(): Array<{ type: string }> {
    return this.transformerMetadata;
  }

  // ---------------------------------------------------------------------------
  // Writes (HTTP action)
  // ---------------------------------------------------------------------------

  private async action(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const res = await this.fetchFn(`${this.baseUrl}/api/action`, {
      method: "POST",
      headers: this.authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ action: name, ...args }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `action ${name} failed: HTTP ${res.status}`);
    }
    return data.result;
  }

  async sendMessage(text: string): Promise<void> {
    await this.action("sendMessage", { text });
  }

  async runCommand(commandId: string, args?: string): Promise<void> {
    await this.action("runCommand", { commandId, args });
  }

  async queueFollowUp(text: string): Promise<void> {
    await this.action("queueFollowUp", { text });
  }

  restoreQueue(): number {
    void this.action("restoreQueue");
    return 0;
  }

  updateSetting(id: string, value: string): void {
    void this.action("updateSetting", { id, value });
  }

  async setSessionScope(scope: SessionScope): Promise<void> {
    await this.action("setSessionScope", { scope });
  }

  async navigateTree(entryId: string): Promise<void> {
    await this.action("navigateTree", { entryId });
  }

  async fork(entryId: string): Promise<void> {
    await this.action("fork", { entryId });
  }

  getAuthProviders(): Array<{ id: string; name: string; hasKey: boolean }> {
    return this.authProviders;
  }

  async setApiKey(provider: string, apiKey: string): Promise<void> {
    await this.action("setApiKey", { provider, apiKey });
    // Làm mới trạng thái key ngay (không chờ event).
    const res = await this.fetchFn(`${this.baseUrl}/api/state`, {
      headers: this.authHeaders(),
    });
    if (res.ok) {
      const data = await res.json();
      this.applySnapshot(data.state ?? {});
    }
  }

  async removeApiKey(provider: string): Promise<void> {
    await this.action("removeApiKey", { provider });
    const res = await this.fetchFn(`${this.baseUrl}/api/state`, {
      headers: this.authHeaders(),
    });
    if (res.ok) {
      const data = await res.json();
      this.applySnapshot(data.state ?? {});
    }
  }

  // ---------------------------------------------------------------------------
  // Editor hooks (Rào cản 3)
  // ---------------------------------------------------------------------------

  onEditorCallbacks(hooks: {
    clear: () => void;
    read: () => string;
    setText?: (text: string) => void;
    insert?: (text: string) => void;
    cursor?: () => number;
  }): void {
    this.editorHooks = hooks;
  }

  clearEditor(): void {
    this.editorHooks?.clear();
    this.pushEditorState("", 0);
  }

  getEditorText(): string {
    return this.editorHooks?.read?.() ?? this.localEditor.text;
  }

  /** Web UI gọi mỗi khi ô nhập đổi — backend đọc đúng state khi cần. */
  pushEditorState(text: string, cursor: number): void {
    this.localEditor = { text, cursor };
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ type: "editorState", text, cursor }));
    }
  }

  // ---------------------------------------------------------------------------
  // Subscriptions
  // ---------------------------------------------------------------------------

  onMessage(cb: (messages: ChatMessageLike[]) => void): () => void {
    this.messageListeners.add(cb);
    return () => { this.messageListeners.delete(cb); };
  }

  subscribeEvents(listener: (event: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onStatusChange(cb: (status: ControllerStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => { this.statusListeners.delete(cb); };
  }

  onToast(cb: (toast: ToastLike, removed?: boolean) => void): () => void {
    this.toastListeners.add(cb);
    return () => { this.toastListeners.delete(cb); };
  }

  onOverlayRequest(cb: (request: OverlayRequest) => void): () => void {
    this.overlayRequestListeners.add(cb);
    return () => { this.overlayRequestListeners.delete(cb); };
  }

  onOverlayClose(cb: () => void): () => void {
    this.overlayCloseListeners.add(cb);
    return () => { this.overlayCloseListeners.delete(cb); };
  }

  onIndicator(cb: (state: IndicatorState) => void): () => void {
    this.indicatorListeners.add(cb);
    return () => { this.indicatorListeners.delete(cb); };
  }

  onQueueChange?: (queue: { steering: string[]; followUp: string[] }) => void;
  onToolsExpandedChange?: (expanded: boolean) => void;
  onThinkingBlockChange?: (hidden: boolean) => void;

  onFooterDataChange(cb: (data: FooterData) => void): () => void {
    this.footerListeners.add(cb);
    return () => {
      this.footerListeners.delete(cb);
    };
  }

  onShutdown(cb: () => void): void {
    this.shutdownHooks.add(cb);
  }

  // Không tồn tại trên Web — no-op có chủ đích.
  setTerminal(): void {}
  onSuspend(): void {}
  onResume(): void {}

  handleCtrlC(): void {
    void this.action("handleCtrlC");
  }

  handleCtrlD(): void {
    void this.action("handleCtrlD");
  }

  handleCtrlZ(): void {
    void this.action("handleCtrlZ");
  }

  handleEscape(): void {
    void this.action("handleEscape");
  }

  async cycleModel(direction: "forward" | "backward"): Promise<void> {
    await this.action("cycleModel", { direction });
  }

  cycleThinkingLevel(): void {
    void this.action("cycleThinkingLevel");
  }

  toggleToolExpansion(): void {
    void this.action("toggleToolExpansion");
  }

  toggleThinkingBlock(): void {
    void this.action("toggleThinkingBlock");
  }

  async openExternalEditor(): Promise<void> {
    await this.action("openExternalEditor");
  }

  pasteFromClipboard(files: string[], text: string): void {
    void this.action("pasteFromClipboard", { files, text });
  }

  hasQueuedMessages(): boolean {
    return this.queue.steering.length + this.queue.followUp.length > 0;
  }

  async shutdownViaHook(): Promise<void> {
    this.shutdownHooks.forEach((fn) => fn());
    await this.action("shutdown");
  }

  // ---------------------------------------------------------------------------
  // WS message handling
  // ---------------------------------------------------------------------------

  private applySnapshot(state: Record<string, any>): void {
    this.messages = state.messages ?? [];
    this.status = state.status ?? this.status;
    this.toasts = state.toasts ?? [];
    this.transcript = state.transcript ?? [];
    this.queue = state.queue ?? this.queue;
    this.history = state.history ?? [];
    this.footer = state.footer ?? EMPTY_FOOTER;
    this.toolsExpanded = state.toolsExpanded ?? false;
    this.thinkingHidden = state.thinkingHidden ?? false;
    this.promptTemplates = state.promptTemplates ?? [];
    this.extensionCommands = state.extensionCommands ?? [];
    this.skillCommands = state.skillCommands ?? [];
    this.transformerMetadata = state.transformers ?? [];
    this.authProviders = state.authProviders ?? [];
    if (state.editorState) this.localEditor = state.editorState;
  }

  private handleServerMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    this.applyServerMessage(msg);
  }

  private applyServerMessage(msg: any): void {
    switch (msg.type) {
      case "state":
        this.applySnapshot(msg.state ?? {});
        break;
      case "messages":
        this.applyMessages(msg);
        break;
      case "status":
        this.applyStatus(msg);
        break;
      case "toast":
        this.applyToast(msg);
        break;
      case "indicator":
        this.applyIndicator(msg);
        break;
      case "overlay":
        this.applyOverlay(msg);
        break;
      case "queue":
        this.applyQueue(msg);
        break;
      case "toolsExpanded":
        this.applyToolsExpanded(msg);
        break;
      case "thinkingHidden":
        this.applyThinkingHidden(msg);
        break;
      case "footer":
        this.applyFooter(msg);
        break;
      case "cmd":
        this.applyCmd(msg);
        break;
      case "event":
        this.applyEvent(msg);
        break;
      default:
        break;
    }
  }

  private applyMessages(msg: any): void {
    this.messages = msg.messages ?? [];
    // Server gửi kèm transcript — cập nhật cache để getTranscript() không
    // bị stale (trước đây chỉ snapshot 'state' mới refresh transcript).
    if (Array.isArray(msg.transcript)) this.transcript = msg.transcript;
    this.messageListeners.forEach((fn) => fn(this.messages));
  }

  private applyStatus(msg: any): void {
    this.status = msg.status ?? this.status;
    this.statusListeners.forEach((fn) => fn(this.status));
  }

  private applyToast(msg: any): void {
    // Keep the getToasts() cache in sync with add/remove events, otherwise
    // WebApp's periodic resync overwrites a correctly-appended list with a
    // stale snapshot (toasts flicker/duplicate/never disappear).
    if (msg.removed) {
      this.toasts = this.toasts.filter((t) => t.id !== msg.toast?.id);
    } else if (msg.toast && !this.toasts.some((t) => t.id === msg.toast.id)) {
      this.toasts = [...this.toasts, msg.toast];
    }
    this.toastListeners.forEach((fn) => fn(msg.toast, msg.removed));
  }

  private applyIndicator(msg: any): void {
    this.indicatorListeners.forEach((fn) => fn(msg.indicator));
  }

  private applyOverlay(msg: any): void {
    if (msg.overlay?.kind === "none") {
      this.overlayCloseListeners.forEach((fn) => fn());
    } else {
      this.overlayRequestListeners.forEach((fn) => fn(msg.overlay));
    }
  }

  private applyQueue(msg: any): void {
    this.queue = msg.queue ?? this.queue;
    this.onQueueChange?.(this.queue);
  }

  private applyToolsExpanded(msg: any): void {
    this.toolsExpanded = !!msg.expanded;
    this.onToolsExpandedChange?.(this.toolsExpanded);
  }

  private applyThinkingHidden(msg: any): void {
    this.thinkingHidden = !!msg.hidden;
    this.onThinkingBlockChange?.(this.thinkingHidden);
  }

  private applyFooter(msg: any): void {
    this.footer = msg.footer ?? EMPTY_FOOTER;
    this.footerListeners.forEach((fn) => fn(this.footer));
  }

  private applyCmd(msg: any): void {
    // Backend gọi ngược view (Rào cản 3): thực thi hook local.
    if (msg.cmd === "editor.clear") this.editorHooks?.clear();
    if (msg.cmd === "editor.setText") this.editorHooks?.setText?.(msg.text ?? "");
    if (msg.cmd === "editor.insert") this.editorHooks?.insert?.(msg.text ?? "");
  }

  private applyEvent(msg: any): void {
    this.eventListeners.forEach((fn) => fn(msg.event));
  }
}
