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
//
// Iteration 115 (phương án collaborator): state cache + xử lý server message
// chuyển sang `BridgeStateStore`; quản lý listener sang `BridgeListenerRegistry`.
// Class này giữ facade: transport (WS/HTTP auth F-11), editor state, dispatch
// action, và WIRES hai collaborator. Public API (contract) không đổi.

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
import { BridgeListenerRegistry } from "./bridge-listener-registry.js";
import { BridgeStateStore } from "./bridge-state-store.js";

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

export class HttpControllerBridge implements InteractiveControllerLike {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly wsFactory: (url: string) => WebSocket;
  private ws: WebSocket | null = null;

  private readonly notifier = new BridgeListenerRegistry();
  private readonly store: BridgeStateStore;

  // ---- Editor state (Rào cản 3) — facade sở hữu ---------------------------
  private editorHooks: {
    clear: () => void;
    read: () => string;
    setText?: (text: string) => void;
    insert?: (text: string) => void;
    cursor?: () => number;
  } | null = null;
  /** Trạng thái ô nhập local (Web DOM) — đồng bộ lên backend khi cần. */
  private localEditor: { text: string; cursor: number } = { text: "", cursor: 0 };

  // ---- Slot callback (gán từ ngoài; store gọi lại qua slotHost = this) ----
  onQueueChange?: (queue: { steering: string[]; followUp: string[] }) => void;
  onToolsExpandedChange?: (expanded: boolean) => void;
  onThinkingBlockChange?: (hidden: boolean) => void;

  constructor(options: HttpBridgeOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? ((...args: any[]) => (globalThis as any).fetch(...args));
    this.wsFactory = options.wsFactory ?? ((url: string) => new WebSocket(url));
    // Facade làm slotHost (3 slot ở trên) lẫn editor bridge (setLocalEditor/applyCmd).
    this.store = new BridgeStateStore(this.notifier, this, this);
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
    this.store.applySnapshot(data.state ?? {});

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
        this.store.handleServerMessage(data);
      };
      ws.onclose = () => {
        this.ws = null;
      };
    });
  }

  dispose(): void {
    this.ws?.close();
    this.ws = null;
    this.notifier.clearAll();
  }

  // ---------------------------------------------------------------------------
  // Reads (cache — Rào cản 1): ủy quyền BridgeStateStore
  // ---------------------------------------------------------------------------

  getMessages(): ChatMessageLike[] {
    return this.store.getMessages();
  }

  getStatus(): ControllerStatus {
    return this.store.getStatus();
  }

  getToasts(): ToastLike[] {
    return this.store.getToasts();
  }

  getTranscript(): TranscriptItem[] {
    return this.store.getTranscript();
  }

  loadTranscript(): void {
    // Backend tự phát transcript qua WS khi đổi — bridge không cần làm gì.
  }

  getQueue(): { steering: string[]; followUp: string[] } {
    return this.store.getQueue();
  }

  getHistory(): readonly string[] {
    return this.store.getHistory();
  }

  getToolsExpanded(): boolean {
    return this.store.getToolsExpanded();
  }

  getThinkingBlockHidden(): boolean {
    return this.store.getThinkingBlockHidden();
  }

  getFooterData(): FooterData {
    return this.store.getFooterData();
  }

  getPromptTemplates(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return this.store.getPromptTemplates();
  }

  getExtensionCommands(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return this.store.getExtensionCommands();
  }

  getSkillCommands(): Array<{ name: string; description?: string }> {
    return this.store.getSkillCommands();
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
    return this.store.getStatus().cwd || ".";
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
    if (!this.store.getTransformerMetadata().some((t) => t.type === "mermaid")) return [];
    return [
      createMermaidMarkdownTransformer({
        getMode: () => "off", // Web tự bật/tắt theo setting riêng nếu cần
      }),
    ];
  }

  getMarkdownTransformerMetadata(): Array<{ type: string }> {
    return this.store.getTransformerMetadata();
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
    return this.store.getAuthProviders();
  }

  async setApiKey(provider: string, apiKey: string): Promise<void> {
    await this.action("setApiKey", { provider, apiKey });
    // Làm mới trạng thái key ngay (không chờ event).
    const res = await this.fetchFn(`${this.baseUrl}/api/state`, {
      headers: this.authHeaders(),
    });
    if (res.ok) {
      const data = await res.json();
      this.store.applySnapshot(data.state ?? {});
    }
  }

  async removeApiKey(provider: string): Promise<void> {
    await this.action("removeApiKey", { provider });
    const res = await this.fetchFn(`${this.baseUrl}/api/state`, {
      headers: this.authHeaders(),
    });
    if (res.ok) {
      const data = await res.json();
      this.store.applySnapshot(data.state ?? {});
    }
  }

  // ---------------------------------------------------------------------------
  // Editor hooks (Rào cản 3) — facade sở hữu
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

  /** BridgeEditorBridge (gọi từ store khi server đẩy editorState). */
  setLocalEditor(editorState: { text: string; cursor: number }): void {
    this.localEditor = editorState;
  }

  /** BridgeEditorBridge (gọi từ store khi server gửi cmd editor.*). */
  applyCmd(msg: any): void {
    // Backend gọi ngược view (Rào cản 3): thực thi hook local.
    if (msg.cmd === "editor.clear") this.editorHooks?.clear();
    if (msg.cmd === "editor.setText") this.editorHooks?.setText?.(msg.text ?? "");
    if (msg.cmd === "editor.insert") this.editorHooks?.insert?.(msg.text ?? "");
  }

  // ---------------------------------------------------------------------------
  // Subscriptions: ủy quyền BridgeListenerRegistry
  // ---------------------------------------------------------------------------

  onMessage(cb: (messages: ChatMessageLike[]) => void): () => void {
    return this.notifier.onMessage(cb);
  }

  subscribeEvents(listener: (event: unknown) => void): () => void {
    return this.notifier.subscribeEvents(listener);
  }

  onStatusChange(cb: (status: ControllerStatus) => void): () => void {
    return this.notifier.onStatusChange(cb);
  }

  onToast(cb: (toast: ToastLike, removed?: boolean) => void): () => void {
    return this.notifier.onToast(cb);
  }

  onOverlayRequest(cb: (request: OverlayRequest) => void): () => void {
    return this.notifier.onOverlayRequest(cb);
  }

  onOverlayClose(cb: () => void): () => void {
    return this.notifier.onOverlayClose(cb);
  }

  onIndicator(cb: (state: IndicatorState) => void): () => void {
    return this.notifier.onIndicator(cb);
  }

  onFooterDataChange(cb: (data: FooterData) => void): () => void {
    return this.notifier.onFooterDataChange(cb);
  }

  onShutdown(cb: () => void): void {
    this.notifier.onShutdown(cb);
  }

  // Không tồn tại trên Web — no-op có chủ đích.
  setTerminal(): void { /* Web không có terminal */ }
  onSuspend(): void { /* Web không có khái niệm suspend */ }
  onResume(): void { /* Web không có khái niệm resume */ }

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
    return this.store.hasQueuedMessages();
  }

  async shutdownViaHook(): Promise<void> {
    this.notifier.runShutdownHooks();
    await this.action("shutdown");
  }
}