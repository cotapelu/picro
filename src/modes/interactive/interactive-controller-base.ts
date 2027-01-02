// InteractiveController - Thuần TypeScript, không dùng React/Ink
// Nắm giữ AgentSessionRuntime, xử lý slash commands, cung cấp API đơn giản cho UI.
// Controller orchestrator với ~30 public API method cho UI contract.
// Tách pure helpers ra file riêng (interactive-*-helpers.ts) để giảm complexity của từng method.

// Iteration 132 slice 7b: bỏ hết suppression (max-lines / max-lines-per-function /
// no-empty-function) — logic đã tách sang flat modules + StatePart/InputPart;
// no-op duy nhất có comment trong thân hàm (oxlint chấp nhận body-chỉ-có-comment).

import type { AgentSessionInterface } from '../../runtime/index.js';
import type { AgentSessionRuntimeEvent } from '../../runtime/agent-session-interfaces.js';
import type { SessionInfo, SessionScope, SessionSortMode, SessionNameFilter, SessionTreeResult } from './types.js';
import type { MarkdownTransformer } from './renderers/markdown-transform.js';
// Iteration 131 slice 4b-1: session-domain slash commands → interactive-commands-session.ts.
import type { CommandDeps } from "./interactive-commands-deps.js";
// Iteration 131 slice 6b: command dispatch table builder.
import { buildCommandDispatch, type CommandDispatchTable } from "./interactive-command-dispatch.js";
// Iteration 131 slice 6d: markdown/prompt/extension/skill metadata getters → interactive-meta.ts.
import {
  getMarkdownTransformers, getMarkdownTransformerMetadata, getPromptTemplates,
  getExtensionCommands, getSkillCommands, type MetaDeps,
} from "./interactive-meta.js";
// Iteration 131 slice 5: message routing (slash/bash/regular) -> interactive-routing.ts.
import { routeMessage, type RoutingDeps } from "./interactive-routing.js";
// Iteration 132 slice 7a: bảng id → setter cho updateSetting → interactive-setting-setters.ts.
import { applySettingUpdate } from "./interactive-setting-setters.js";
// Adapter trung tính cho side-effect Node (env/fs/platform). Interface không
// import node/tui/ink; impl mặc định (node*) chạy Node, Web/test inject khác.
import { nodeEnv } from './utils/env.js';
import { nodeFs } from './utils/fs.js';
// Iteration 131 slice 6: type definitions → interactive-controller-types.ts.
// Re-export keeps `import type { X } from '.../interactive-controller-base.js'`
// working for every consumer (type-only — erased at runtime, no cycle).
import type {
  ChatMessage, InteractiveControllerOptions,
} from './interactive-controller-types.js';
export type {
  ChatMessage, RuntimeStatus, ToastItem, ModalState, InteractiveControllerOptions,
} from './interactive-controller-types.js';

const HISTORY_MAX_ENTRIES = 100;
/** Số ký tự thinking tối đa giữ trong RAM trên một message.
 * Nếu vượt quá, nén phần đầu, giữ phần cuối — thinking có thể chạy cả ngày
 * mà không làm tràn bộ nhớ Ink TUI. */

const ESC_DOUBLE_TAP_MS = 500;

// Iteration 131 slice 1a/2b-1: instance fields → StatePart; transcript ops →
// interactive-transcript-ops.ts (deps-bag). Pattern iter 128/130 giữ white-box test.
import {
  buildSessionEventHandlers, type TranscriptHandlerDeps, type SessionEventHandlersTable,
} from "./interactive-transcript-handlers.js";
import { loadTranscriptFromSession } from "./interactive-transcript-ops.js";
// Iteration 131 slice 4a: session management → interactive-session-mgmt.ts (deps-bag).
import {
  getSessions, getSessionTree, setSessionScope, navigateTree, fork,
  type SessionMgmtDeps,
} from "./interactive-session-mgmt.js";
import { nodePlatform } from "./utils/platform.js";
// Iteration 131 slice 2a: status computation → interactive-status.ts (deps-bag).
import { refreshStatusFromSession } from "./interactive-status.js";

// Iteration 131 slice 3: keyboard/queue/callbacks → InteractiveControllerInputPart
// (extends StatePart). handleEscape + queueFollowUp stay in Base: they call
// runCommand/sendMessage (Base-only until slices 4-5 flatten commands/routing).
import { InteractiveControllerInputPart } from "./interactive-controller-input-part.js";

export class InteractiveControllerBase extends InteractiveControllerInputPart {

  // Iteration 131/132: deps bags cho các flat modules — wiring trong ctor
  // (4 method wire*Deps, slice 7c; thứ tự gán xem BUILDER-CALL ORDERING RULE).
  private _sessionMgmtDeps!: SessionMgmtDeps;
  private _cmdDeps!: CommandDeps;
  private _handlerDeps!: TranscriptHandlerDeps;
  private _routingDeps!: RoutingDeps;
  private _metaDeps!: MetaDeps;

  constructor(options: InteractiveControllerOptions) {
    // env/fs/platform/theme readonly gán trong StatePart ctor (deps).
    super({
      env: options.env ?? nodeEnv,
      fs: options.fs ?? nodeFs,
      platform: options.platform ?? nodePlatform,
      themeApplier: options.themeApplier,
      themeProvider: options.themeProvider,
    });
    this.runtime = options.runtime;
    this._metaDeps = { runtime: this.runtime, mermaidMarkdownTransformer: this.mermaidMarkdownTransformer };
    this.status = {
      model: 'unknown',
      tokens: '0/0',
      cwd: this.runtime.cwd || '.',
      isProcessing: false,
    };

    // Iteration 132 slice 7c: wiring deps bags tách sang 4 method riêng (ctor
    // ≤50 dòng). THỨ TỰ GẮN GIỮ NGUYÊN — xem BUILDER-CALL ORDERING RULE dưới đây.
    this.wireStatusDeps();
    this.wireSessionAndTranscriptDeps();
    this.wireCommandDeps();
    this.wireRoutingAndHandlerDeps();

    // Footer data (git branch...) do BACKEND sinh — UI chỉ đọc qua contract.
    this.initFooterData();
  }

  private wireStatusDeps(): void {
    // Đọc model/context NGAY từ phiên: bản cũ chỉ cập nhật ở agent_end nên cho
    // tới khi xong lượt đầu tiên footer luôn hiện "unknown" (pi-mono: footer
    // đọc this.session.model mỗi lần render).
    this._statusDeps = {
      runtime: this.runtime,
      status: this.status,
      getOnStatusChange: () => this.onStatusChangeCallback,
      getOnIndicator: () => this.onIndicatorCallback,
      getPhase: () => this.phase,
      setPhase: (phase) => { this.phase = phase; },
    };
    refreshStatusFromSession(this._statusDeps);
  }

  private wireSessionAndTranscriptDeps(): void {
    this._sessionMgmtDeps = {
      runtime: this.runtime,
      env: this.env,
      addToast: (message, type) => this.addToast(message, type),
      requestOverlay: (request) => this.requestOverlay(request),
      getLastSessionListFailed: () => this.lastSessionListFailed,
      setLastSessionListFailed: (v) => { this.lastSessionListFailed = v; },
      getSessionScope: () => this.sessionScope,
      setSessionScope: (s) => { this.sessionScope = s; },
      loadTranscript: () => this.loadTranscript(),
    };
    this.subscribeToRuntime();
    // Nạp lại hội thoại của phiên hiện tại: nếu không, phiên được resume sẽ hiện
    // transcript RỖNG dù session đã có message (pi-mono: renderInitialMessages).
    this._transcriptDeps = {
      runtime: this.runtime,
      getMessages: () => this.messages,
      setMessages: (m) => { this.messages = m; },
      getTranscriptCache: () => this.transcriptCache,
      setTranscriptCache: (c) => { this.transcriptCache = c; },
      transcriptItemCache: this.transcriptItemCache,
      dirtyMessageIds: this.dirtyMessageIds,
      pendingToolIds: this.pendingToolIds,
      thinkingById: this.thinkingById,
      getMsgSeq: () => this.msgSeq,
      setMsgSeq: (n) => { this.msgSeq = n; },
      nextMsgSeq: () => ++this.msgSeq,
      getHistory: () => this.history,
      setHistory: (h) => { this.history = h; },
      getOnMessageCallback: () => this.onMessageCallback,
    };
    loadTranscriptFromSession(this._transcriptDeps);
  }

  private wireCommandDeps(): void {
    // Iteration 131 slice 4b-1: slash-command deps bag. messages/history bị
    // reassign trong commands (handleNew/handleReload) → getter+setter; runtime/
    // platform/deps bags stable → by-value; callbacks → arrow (lazy).
    const self = this;
    this._cmdDeps = {
      runtime: this.runtime,
      platform: this.platform,
      status: this.status,
      env: this.env,
      fs: this.fs,
      get messages() { return self.messages; },
      set messages(v: ChatMessage[]) { self.messages = v; },
      get history() { return self.history; },
      set history(v: string[]) { self.history = v; },
      get onMessageCallback() { return self.onMessageCallback; },
      addToast: (message, type) => this.addToast(message, type),
      requestOverlay: (request) => this.requestOverlay(request),
      isStreaming: () => this.isStreaming(),
      resubscribeToRuntime: () => this.resubscribeToRuntime(),
      loadTranscript: () => this.loadTranscript(),
      copyText: (text, okMessage) => this.copyText(text, okMessage),
      buildSettingRows: () => this.buildSettingRows(),
      shutdown: () => this.shutdown(),
      getAuthProviders: () => this.getAuthProviders(),
      applyTheme: (themeName) => this.applyTheme(themeName),
      _transcriptDeps: this._transcriptDeps,
      _statusDeps: this._statusDeps,
      _sessionMgmtDeps: this._sessionMgmtDeps,
    };
    // Iteration 131 slice 6b: gán SAU khi _cmdDeps đã wire (ctor gọi
    // subscribeToRuntime trước khi wire các deps bags — buildCommandDispatch
    // đọc _cmdDeps NGAY tại dòng gán, không được đặt trước nó).
    this.commandDispatch = buildCommandDispatch(this._cmdDeps);
  }

  private wireRoutingAndHandlerDeps(): void {
    const self = this;
    this._routingDeps = {
      // runtime là getter: tests white-box reassign `controller.runtime` sau ctor
      // (production stable) — routeMessage phải đọc runtime hiện hành, không phải
      // bản capture lúc wiring (giống hành vi `this.runtime` pre-slice-5).
      get runtime() { return self.runtime; },
      // messages cũng là getter: /clear (io module) reassign `this.messages = []`
      // → bash plumbing phải thấy array hiện hành, không phải bản capture lúc wiring.
      get messages() { return self.messages; },
      get history() { return self.history; },
      set history(v: string[]) { self.history = v; },
      addToast: (message, type) => this.addToast(message, type),
      requestOverlay: (request) => this.requestOverlay(request),
      _transcriptDeps: this._transcriptDeps,
      runCommand: (commandId, args) => this.runCommand(commandId, args),
      setBashMode: (bash) => this.setBashMode(bash),
      dirtyMessageIds: this.dirtyMessageIds,
    };
    this._handlerDeps = {
      ...this._transcriptDeps,
      status: this.status,
      getOnStatusChange: () => this.onStatusChangeCallback,
      getOnIndicator: () => this.onIndicatorCallback,
      getPhase: () => this.phase,
      setPhase: (phase) => { this.phase = phase; },
      addToast: (message, type) => this.addToast(message, type),
      getStreamingId: () => this.streamingId,
      setStreamingId: (id) => { this.streamingId = id; },
    };
    // Iteration 131 slice 6c: gán SAU khi _handlerDeps đã wire — buildSessionEventHandlers
    // đọc _handlerDeps NGAY tại dòng gán (BUILDER-CALL ORDERING RULE, AGENT_PROFILE).
    this.sessionEventHandlers = buildSessionEventHandlers(this._handlerDeps);
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  /**
   * Đăng ký nghe sự kiện của phiên, cho InteractiveMode xử lý trạng thái.
   * Bắt chước vai trò của `session.subscribe` trong pi-mono: mỗi sự kiện
   * được chuyển tới listener, kèm hàm hủy đăng ký.
   */
  subscribeEvents(listener: (event: AgentSessionRuntimeEvent) => void): () => void {
    const session: AgentSessionInterface | undefined = this.runtime.session as AgentSessionInterface;
    if (!session?.subscribe) return () => { /* no-op unsubscribe: session không hỗ trợ subscribe nên không có gì cần hủy */ };
    return session.subscribe(listener);
  }

  private subscribeToRuntime(): void {
    const unsub = this.subscribeToSession();
    this._unsub = unsub;
  }

  /**
   * Subscribe to the CURRENT session's events and return the unsubscribe fn.
   *
   * AgentSessionRuntime.switchSession()/newSession() replace the AgentSession
   * object, so a listener registered once in the constructor kept listening to
   * the dead session: after any session switch the controller stopped receiving
   * message/agent events (streaming output froze, isProcessing stayed stuck).
   */
  /** Map loại sự kiện session → handler xử lý (gộp cả hai naming convention). */
  // Instance table + closure `this` (thay cho static + tham số `self`):
  private sessionEventHandlers!: SessionEventHandlersTable;

  private subscribeToSession(): (() => void) | undefined {
    const session: AgentSessionInterface | undefined = this.runtime.session as AgentSessionInterface;
    if (!session?.subscribe) return undefined;

    const unsub = session.subscribe((event: AgentSessionRuntimeEvent) => {
      // Báo cáo trạng thái OSC 7501 (pi-mono): mọi sự kiện đều được forward,
      // reporter tự quyết định trạng thái working/done/error/idle.
      try {
        this.programStatus.handleEvent(event);
      } catch {
        // Báo cáo trạng thái là best-effort, không được phá luồng chính.
      }
      const handler = this.sessionEventHandlers[event.type];
      if (handler) handler(event);
    });
    this._unsub = unsub;
    return unsub;
  }

  /* ==================== Session event handlers ==================== */

// buildSessionTree & flattenSessionTree đã tách ra utils/interactive-session-tree-helpers.ts

  /** Danh sách provider + đã có key chưa (contract `getAuthProviders`). */
  getAuthProviders(): Array<{ id: string; name: string; hasKey: boolean }> {
    const registry = this.authRegistry();
    const ids: string[] = typeof registry?.getProviders === "function" ? registry.getProviders() : [];
    const storage = (this.runtime as any).authStorage;
    return ids.map((id) => ({
      id,
      name: typeof registry.getProviderDisplayName === "function" ? registry.getProviderDisplayName(id) : id,
      hasKey: typeof storage?.getApiKey === "function" ? Boolean(storage.getApiKey(id)) : false,
    }));
  }

  /** Lưu API key (contract `setApiKey`) — ghi auth storage + registry runtime. */
  async setApiKey(provider: string, apiKey: string): Promise<void> {
    const key = (apiKey ?? "").trim();
    if (!key) {
      this.addToast("API key rỗng — chưa lưu.", "error");
      return;
    }
    try {
      await this.runtime.authStorage.setApiKey(provider, key);
      this.authRegistry()?.setApiKey?.(provider, key);
      this.addToast(`Đã lưu API key: ${provider}`, "success");
    } catch (err: any) {
      this.addToast(`Không lưu được API key: ${err?.message || "lỗi"}`, "error");
    }
  }

  /** Xoá API key (contract `removeApiKey`). */
  async removeApiKey(provider: string): Promise<void> {
    try {
      await this.runtime.authStorage.removeApiKey(provider);
      this.addToast(`Đã xoá API key: ${provider}`, "info");
    } catch (err: any) {
      this.addToast(`Không xoá được API key: ${err?.message || "lỗi"}`, "error");
    }
  }

  /** Detach from the old session and attach to the current one. */
  private resubscribeToRuntime(): void {
    const previous = this._unsub as (() => void) | undefined;
    if (typeof previous === 'function') {
      previous();
    }
    this.subscribeToSession();
    try {
      // Quên trạng thái lượt chạy của phiên trước (pi-mono: reset sau đổi phiên).
      this.programStatus.reset();
    } catch {
      // best-effort
    }
  }

  // ============================================================================
  // Public API for UI
  // ============================================================================

  /** Cập nhật một cài đặt (bảng settings của view) — bảng setter: interactive-setting-setters.ts. */
  updateSetting(id: string, value: string): void {
    const applied = applySettingUpdate(id, value, {
      settings: this.runtime.settings,
      applyTheme: (name) => this.applyTheme(name),
    });
    if (!applied) {
      this.addToast(`Cài đặt "${id}" chưa hỗ trợ đổi từ giao diện.`, 'info');
      return;
    }
    // thinking/theme đổi cả hành vi phiên: làm mới trạng thái hiển thị.
    refreshStatusFromSession(this._statusDeps);
    this.addToast(`Đã cập nhật: ${id} = ${value}`, 'success');
  }

  // ============================================================================
  // Hành động theo phím (pi-mono setupKeyHandlers → onAction("app.*"))
  //
  // Các phương thức này từng nằm trong interactive-mode.ts, nhưng
  // startInteractiveApp không bao giờ khởi tạo InteractiveMode: trên thực tế
  // Ctrl+C rơi vào exitOnCtrlC của Ink (tắt app ngay), Ctrl+D/Ctrl+Z/Esc không
  // ai xử lý. Gom về controller — nơi duy nhất cả app thật và test đều dùng.
  // ============================================================================

  /**
   * Esc (pi-mono defaultEditor.onEscape): đang stream thì huỷ và khôi phục hàng
   * đợi; đang chạy bash thì huỷ bash; đang bash mode thì xóa ô nhập; ô rỗng thì
   * hai lần trong 500ms mở /tree.
   */
  handleEscape(): void {
    const session = this.runtime.session as any;
    if (this.isStreaming()) {
      const restored = this.restoreQueue();
      (this.runtime as any).abort?.();
      if (restored > 0) this.addToast(`Đã khôi phục ${restored} tin nhắn về ô nhập`, 'info');
      return;
    }
    if (session?.isBashRunning) {
      session.abortBash?.();
      return;
    }
    if (this.bashMode) {
      this.setBashMode(false);
      this.clearEditor();
      return;
    }
    if (this.getEditorText().trim().length === 0) {
      const now = Date.now();
      if (now - this.lastEscapeTime < ESC_DOUBLE_TAP_MS) {
        this.lastEscapeTime = 0;
        void this.runCommand('tree');
        return;
      }
      this.lastEscapeTime = now;
    }
  }

  // ============================================================================
  // Hàng đợi (pi-mono steering / follow-up)
  // ============================================================================

  /**
   * Shift+Enter: xếp hàng follow-up khi đang chạy, ngược lại gửi ngay như Enter.
   */
  async queueFollowUp(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.history = [trimmed, ...this.history.filter((h) => h !== trimmed)].slice(0, HISTORY_MAX_ENTRIES);
    if (!this.isStreaming()) {
      await this.sendMessage(trimmed);
      return;
    }
    try {
      await (this.runtime as any).prompt(trimmed, { streamingBehavior: 'followUp' });
    } catch (error: any) {
      this.addToast(error?.message || 'Không xếp hàng được', 'error');
      return;
    }
    this.clearEditor();
    this.onQueueChange?.(this.getQueue());
  }

  // ============================================================================
  // User actions
  // ============================================================================

  /**
   * Gửi tin nhắn của người dùng — định tuyến "/cmd" → runCommand, "!cmd" →
   * bash, còn lại → session.prompt() (bảng định tuyến: interactive-routing.ts).
   */
  async sendMessage(text: string): Promise<void> {
    await routeMessage(this._routingDeps, text);
  }

  async runCommand(commandId: string, args?: string): Promise<void> {
    const handler = this.commandDispatch[commandId];
    if (handler) {
      await handler(args);
      return;
    }
    this.addToast(`Command "/${commandId}" not yet implemented`, 'info');
  }

  // ============================================================================
  // Cleanup
  // ============================================================================

  getMarkdownTransformers(): readonly MarkdownTransformer[] {
    return getMarkdownTransformers(this._metaDeps);
  }

  getMarkdownTransformerMetadata(): Array<{ type: string }> {
    return getMarkdownTransformerMetadata(this._metaDeps);
  }

  getPromptTemplates(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return getPromptTemplates(this._metaDeps);
  }

  getExtensionCommands(): Array<{ name: string; description?: string; argumentHint?: string; getArgumentCompletions?: (prefix: string) => any }> {
    return getExtensionCommands(this._metaDeps);
  }

  getSkillCommands(): Array<{ name: string; description?: string }> {
    return getSkillCommands(this._metaDeps);
  }

  // Command dispatch table (replaces 30+ case switch → complexity ~1).
  // Iteration 131 slice 6b: commandDispatch table -> buildCommandDispatch (gán trong ctor).

  private commandDispatch!: CommandDispatchTable;

  async fork(entryId: string): Promise<void> {
    return fork(this._sessionMgmtDeps, entryId);
  }

  async getSessionTree(
    scope: SessionScope,
    query: string = "",
    sortMode: SessionSortMode = "threaded",
    nameFilter: SessionNameFilter = "all",
  ): Promise<SessionTreeResult> {
    return getSessionTree(this._sessionMgmtDeps, scope, query, sortMode, nameFilter);
  }

  async getSessions(scope: SessionScope): Promise<SessionInfo[]> {
    return getSessions(this._sessionMgmtDeps, scope);
  }

  async navigateTree(entryId: string): Promise<void> {
    return navigateTree(this._sessionMgmtDeps, entryId);
  }

  async setSessionScope(scope: SessionScope): Promise<void> {
    return setSessionScope(this._sessionMgmtDeps, scope);
  }

}
