// InteractiveController - Thuần TypeScript, không dùng React/Ink
// Nắm giữ AgentSessionRuntime, xử lý slash commands, cung cấp API đơn giản cho UI.
// Controller orchestrator với ~30 public API method cho UI contract.
// Tách pure helpers ra file riêng (interactive-*-helpers.ts) để giảm complexity của từng method.

// TẮT theo-file 3 rule dưới đây — mỗi cái là pattern CỐ Ý của file này, có
// kiểm chứng (rule vẫn bật nguyên trên toàn repo):
//
// 1. max-lines / max-lines-per-function — base class CỐ Ý lớn (~2950 dòng):
//    sản phẩm của refactor(base 6/8) tách InteractiveController thành
//    base+subclass; phần lớn logic nằm ở subclass. Chia nhỏ tiếp là một
//    refactor task riêng, không phải lỗi của file này.
// 2. no-empty-function — no-op CỐ Ý (fallbackTerminal mặc định, ignoreSigint…):
//    callback rỗng để khớp interface / bỏ qua sự kiện có chủ đích.
//
// Ghi chú lịch sử: 2 dispatch table (sessionEventHandlers, commandDispatch)
// từng là static + mẫu `self.handleX()` → oxlint không đếm tham chiếu qua
// binding `self` nên báo 46 handler private "unused" (false positive — đã
// chứng minh bằng thử xóa: tsc fail tại các dòng dispatch). nay đã đổi sang
// instance property + closure `this` (oxlint nhận diện `this.X`) nên KHÔNG
// cần suppress no-unused-private-class-members nữa.
/* eslint-disable max-lines, max-lines-per-function, no-empty-function */

import type { AgentSessionRuntimeInterface, AgentSessionInterface } from '../../runtime/index.js';
import type { AgentSessionRuntimeEvent } from '../../runtime/agent-session-interfaces.js';
import type { ControllerTerminal, SessionInfo, SessionScope, SessionSortMode, SessionNameFilter, SessionTreeResult, ThemeLike } from './types.js';
import type { MarkdownTransformer } from './renderers/markdown-transform.js';
// Iteration 131 slice 4b-1: session-domain slash commands → interactive-commands-session.ts.
import {
  handleTree, handleFork, handleTrust, handleResume, handleNew, handleDelete,
  handleSessions, handleCompactCommand, handleReloadCommand,
} from "./interactive-commands-session.js";
import type { CommandDeps } from "./interactive-commands-deps.js";
// Iteration 131 slice 4b-2: config/model + IO/utility slash commands.
import {
  handleThinking, handleScopedModels, handleChangelog, handleSettings, handleModel,
  handleTheme, handleTools, handleNameCommand,
} from "./interactive-commands-config.js";
import {
  handleQuitExit, handleLoginLogout, handleHelp, handleCopy, handleClone, handleClear,
  handleHistory, showHotkeys, showDebugInfo, handleExportCommand, handleImportCommand,
  handleBugReportCommand, handleShareCommand,
} from "./interactive-commands-io.js";
import { isThinkingLevel, isQueueMode, isDoubleEscapeAction, isTransport } from '../../runtime/settings-value-guards.js';
// Adapter trung tính cho side-effect Node (env/fs/platform). Interface không
// import node/tui/ink; impl mặc định (node*) chạy Node, Web/test inject khác.
import { nodeEnv, type EnvReader } from './utils/env.js';
import { nodeFs, type FileSystemAdapter } from './utils/fs.js';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool' | 'bash';
  content: string;
  timestamp: number;
  /**
   * Tool call đi kèm (role 'tool'). Controller giữ dạng struct để transcript
   * render đúng TÊN tool + THAM SỐ thay vì đoán lại từ chuỗi đã định dạng — bản
   * cũ ghi "✓ output" đè lên cả dòng nên `parseToolLine` tách nhầm tên tool
   * thành dòng đầu của output.
   */
  tool?: {
    name: string;
    args: Record<string, unknown>;
    output?: string;
    isError?: boolean;
    durationMs?: number;
    partial?: boolean;
  };
  /** Văn bản thinking của message trợ lý (hiển thị riêng, gập lại). */
  thinking?: string;
  /**
   * Lý do kết thúc của message trợ lý (stop/length/error/aborted). undefined
   * = ĐANG STREAM — view dùng tín hiệu này để tách phần đã xong (<Static>,
   * vẽ một lần) khỏi phần đang thay đổi (live region). Không lưu trường này
   * thì mọi tin assistant bị coi là đang stream → live region phình to →
   * Ink clearTerminal mỗi frame (nháy) và hỏng diff.
   */
  stopReason?: string;
  /** Lệnh bash chế độ tương tác. */
  bash?: { command: string; output: string; exitCode?: number; excludeFromContext?: boolean };
}

export interface RuntimeStatus {
  model: string;
  tokens: string;
  cwd: string;
  isProcessing: boolean;
  contextPercent?: string;
  /** Cấp độ suy nghĩ đang dùng (footer hiện "• thinking off/high"). */
  thinkingLevel?: string;
  /** Model thực sự được route tới (virtual model). */
  routedModel?: string;
  /**
   * Thống kê phiên cho footer đầy đủ (pi-mono FooterComponent):
   * ↑input ↓output R cache-read W cache-write CH% cost.
   */
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: number;
    cacheHitPercent?: number;
  };
  /** Nhánh git của thư mục làm việc (footer dòng 1). */
  gitBranch?: string;
  /** Tên phiên (footer dòng 1). */
  sessionName?: string;
}

export interface ToastItem {
  id: string;
  message: string;
  type: 'info' | 'success' | 'error' | 'warning';
  duration?: number;
  createdAt: number;
}

export interface ModalState {
  type: 'none' | 'login' | 'help' | 'thinking' | 'confirmation' |
        'session-selector' | 'model-selector' | 'settings' | 'custom' | 'theme-selector';
  props?: Record<string, unknown>;
}

export interface InteractiveControllerOptions {
  runtime: AgentSessionRuntimeInterface;
  /** Đọc biến môi trường + cwd (mặc định `nodeEnv`). */
  env?: EnvReader;
  /** Truy cập file/đường dẫn cho /changelog, /export, đường dẫn /bug (mặc định `nodeFs`). */
  fs?: FileSystemAdapter;
  /** Hành vi nền tảng: exit/suspend/clipboard/editor/signal (mặc định `nodePlatform`). */
  platform?: PlatformAdapter;
  /**
   * Ink wiring: áp chủ đề thật (dynamic import setThemeInstance/loadBuiltinTheme
   * + requestRenderBus.publish). KHÔNG import trực tiếp từ controller để tầng
   * trung tính khỏi phụ thuộc tui/ink. Không set (test/Web) → applyTheme no-op.
   */
  themeApplier?: (name: string) => void | Promise<void>;
  /**
   * Cung cấp ThemeLike để tô màu trong mermaid transformer và các chỗ cần theme.
   * Không set (test/Web) → dùng default theme không tô màu (identity).
   */
  themeProvider?: () => ThemeLike | undefined;
}

const BASH_PREVIEW_MAX_LEN = 60;
const BASH_PREVIEW_HALF_LEN = 30;
const BASH_PREVIEW_LAST_LEN = 29;
const HISTORY_MAX_ENTRIES = 100;
/** Số ký tự thinking tối đa giữ trong RAM trên một message.
 * Nếu vượt quá, nén phần đầu, giữ phần cuối — thinking có thể chạy cả ngày
 * mà không làm tràn bộ nhớ Ink TUI. */

const DEFAULT_AUTOCOMPLETE_MAX_VISIBLE = 8;
const DEFAULT_IMAGE_WIDTH_CELLS = 60;
const ESC_DOUBLE_TAP_MS = 500;

// Iteration 131 slice 1a: instance fields + module theme/terminal constants →
// interactive-controller-state-part.ts (InteractiveControllerStatePart).
// Pattern iter 128/130: instance members trên instance → white-box test `as any`
// không vỡ. Methods stay in Base (slice 1b).
// Iteration 131 slice 2b-1: transcript message ops → interactive-transcript-ops.ts (deps-bag).
import {
  handleAgentStart, handleAgentEnd, handleAgentSettled, handleMessageStart,
  handleMessageUpdate, handleMessageEnd, handleToolExecutionStart,
  handleToolExecutionUpdate, handleToolExecutionEnd, handleToolError,
  handleFatalError, handleTruncatedContinue, handleCompactionStart,
  handleCompactionEnd, handleAutoRetryStart, handleAutoRetryEnd,
  type TranscriptHandlerDeps
} from "./interactive-transcript-handlers.js";
import {
  loadTranscriptFromSession, emitMessages, addUserMessage
} from "./interactive-transcript-ops.js";
import { fallbackTerminal } from "./interactive-controller-state-part.js";
// Iteration 131 slice 4a: session management → interactive-session-mgmt.ts (deps-bag).
import {
  getSessions, getSessionTree, setSessionScope, navigateTree, fork,
  type SessionMgmtDeps,
} from "./interactive-session-mgmt.js";
import { nodePlatform, type PlatformAdapter } from "./utils/platform.js";
// Iteration 131 slice 2a: status computation → interactive-status.ts (deps-bag).
import { refreshStatusFromSession } from "./interactive-status.js";

// Iteration 131 slice 3: keyboard/queue/callbacks → InteractiveControllerInputPart
// (extends StatePart). handleEscape + queueFollowUp stay in Base: they call
// runCommand/sendMessage (Base-only until slices 4-5 flatten commands/routing).
import { InteractiveControllerInputPart } from "./interactive-controller-input-part.js";

export class InteractiveControllerBase extends InteractiveControllerInputPart {

  /** Iteration 131 slice 4a: session-mgmt deps bag (wiring trong ctor). */
  private _sessionMgmtDeps!: SessionMgmtDeps;

  /** Iteration 131 slice 4b-1: slash-command deps bag (wiring trong ctor). */
  private _cmdDeps!: CommandDeps;

  /** Iteration 131 slice 2b-2: transcript handler deps bag (gán trong ctor trước subscribe). */
  private _handlerDeps!: TranscriptHandlerDeps;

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
    this.status = {
      model: 'unknown',
      tokens: '0/0',
      cwd: this.runtime.cwd || '.',
      isProcessing: false,
    };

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
    // Iteration 131 slice 4b-1: slash-command deps bag. messages/history bị
    // reassign trong commands (handleNew/handleReload) → getter+setter; runtime/
    // platform/deps bags stable → by-value; callbacks → arrow (lazy).
    const cmdSelf = this;
    this._cmdDeps = {
      runtime: this.runtime,
      platform: this.platform,
      status: this.status,
      env: this.env,
      fs: this.fs,
      get messages() { return cmdSelf.messages; },
      set messages(v: ChatMessage[]) { cmdSelf.messages = v; },
      get history() { return cmdSelf.history; },
      set history(v: string[]) { cmdSelf.history = v; },
      get onMessageCallback() { return cmdSelf.onMessageCallback; },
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

    // Footer data (git branch...) do BACKEND sinh — UI chỉ đọc qua contract.
    this.initFooterData();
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
    if (!session?.subscribe) return () => {};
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
  // oxlint chỉ đếm tham chiếu `this.X`, nên mẫu cũ khiến 46 handler bị báo
  // "unused" sai. Closure `this` giữ nguyên cấu trúc dispatch (complexity ~1).
  private readonly sessionEventHandlers: Record<string, (event: AgentSessionRuntimeEvent) => void> = {
    agent_start: (e) => handleAgentStart(this._handlerDeps, e),
    'agent:start': (e) => handleAgentStart(this._handlerDeps, e),
    agent_end: (e) => handleAgentEnd(this._handlerDeps, e),
    'agent:end': (e) => handleAgentEnd(this._handlerDeps, e),
    agent_settled: (e) => handleAgentSettled(this._handlerDeps, e),
    'agent:settled': (e) => handleAgentSettled(this._handlerDeps, e),
    message_start: (e) => handleMessageStart(this._handlerDeps, e),
    'message:start': (e) => handleMessageStart(this._handlerDeps, e),
    message_update: (e) => handleMessageUpdate(this._handlerDeps, e),
    'message:update': (e) => handleMessageUpdate(this._handlerDeps, e),
    message_end: (e) => handleMessageEnd(this._handlerDeps, e),
    'message:end': (e) => handleMessageEnd(this._handlerDeps, e),
    tool_execution_start: (e) => handleToolExecutionStart(this._handlerDeps, e),
    'tool:call:start': (e) => handleToolExecutionStart(this._handlerDeps, e),
    tool_execution_update: (e) => handleToolExecutionUpdate(this._handlerDeps, e),
    'tool:progress': (e) => handleToolExecutionUpdate(this._handlerDeps, e),
    tool_execution_end: (e) => handleToolExecutionEnd(this._handlerDeps, e),
    'tool:call:end': (e) => handleToolExecutionEnd(this._handlerDeps, e),
    'tool:error': (e) => handleToolError(this._handlerDeps, e),
    error: (e) => handleFatalError(this._handlerDeps, e),
    truncated_continue: (e) => handleTruncatedContinue(this._handlerDeps, e),
    compaction_start: (e) => handleCompactionStart(this._handlerDeps, e),
    compaction_end: (e) => handleCompactionEnd(this._handlerDeps, e),
    auto_retry_start: (e) => handleAutoRetryStart(this._handlerDeps, e),
    auto_retry_end: (e) => handleAutoRetryEnd(this._handlerDeps, e),
    // queue_update: không cần xử lý.
  };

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

  /** Cập nhật một cài đặt (bảng settings của view). */
  /**
   * Áp một cài đặt từ bảng /settings (pi-mono SettingsList onChange).
   *
   * Bảng hiển thị nhiều chục mục nên cần bảng ánh xạ: mỗi id -> setter của
   * SettingsManager + kiểu giá trị (bool/number/enum). Bản cũ chỉ có theme và
   * thinking level nên mọi hàng khác báo "chưa hỗ trợ".
   */
  updateSetting(id: string, value: string): void {
    const settings = this.runtime.settings;
    const on = value === 'bật' || value === 'true' || value === 'on';

    const setters: Record<string, () => void> = {
      theme: () => {
        settings?.setTheme?.(value);
        void this.applyTheme(value);
      },
      defaultThinkingLevel: () => {
        if (isThinkingLevel(value)) settings?.setDefaultThinkingLevel?.(value);
      },
      hideThinkingBlock: () => settings?.setHideThinkingBlock?.(on),
      defaultProvider: () => settings?.setDefaultProvider?.(value),
      defaultModel: () => settings?.setDefaultModel?.(value),
      steeringMode: () => {
        if (isQueueMode(value)) settings?.setSteeringMode?.(value);
      },
      followUpMode: () => {
        if (isQueueMode(value)) settings?.setFollowUpMode?.(value);
      },
      compactionEnabled: () => settings?.setCompactionEnabled?.(on),
      compactionSummarize: () => settings?.setCompactionSummarize?.(on),
      retryEnabled: () => settings?.setRetryEnabled?.(on),
      showImages: () => settings?.setShowImages?.(on),
      showTerminalProgress: () => settings?.setShowTerminalProgress?.(on),
      quietStartup: () => settings?.setQuietStartup?.(on),
      doubleEscapeAction: () => {
        if (isDoubleEscapeAction(value)) settings?.setDoubleEscapeAction?.(value);
      },
      editorPaddingX: () => settings?.setEditorPaddingX?.(Number.parseInt(value, 10) || 1),
      autocompleteMaxVisible: () => settings?.setAutocompleteMaxVisible?.(Number.parseInt(value, 10) || DEFAULT_AUTOCOMPLETE_MAX_VISIBLE),
      autocompleteProvider: () => settings?.setAutocompleteProvider?.(value),
      shellPath: () => settings?.setShellPath?.(value),
      shellCommandPrefix: () => settings?.setShellCommandPrefix?.(value),
      enableSkillCommands: () => settings?.setEnableSkillCommands?.(on),
      transport: () => {
        if (isTransport(value)) settings?.setTransport?.(value);
      },
      imageWidthCells: () => settings?.setImageWidthCells?.(Number.parseInt(value, 10) || DEFAULT_IMAGE_WIDTH_CELLS),
      clearOnShrink: () => settings?.setClearOnShrink?.(on),
      showHardwareCursor: () => settings?.setShowHardwareCursor?.(on),
    };

    const apply = setters[id];
    if (!apply) {
      this.addToast(`Cài đặt "${id}" chưa hỗ trợ đổi từ giao diện.`, 'info');
      return;
    }
    apply();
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
   * Gắn terminal thật để báo cáo trạng thái OSC 7501 hoạt động.
   * View (interactive-app) gọi một lần sau khi khởi tạo Terminal.
   */
  setTerminal(terminal: ControllerTerminal): void {
    this.terminal = terminal ?? fallbackTerminal;
    try {
      this.programStatus.report();
    } catch {
      // best-effort
    }
  }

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
   * Gửi tin nhắn của người dùng.
   *
   * Định tuyến giống pi-mono setupEditorSubmitHandler():
   *   - "/xxx ..."   -> lệnh slash nội bộ (runCommand), KHÔNG đẩy tới LLM
   *   - "!cmd"/"!!cmd" -> chạy bash, kết quả hiện trong transcript
   *   - còn lại      -> session.prompt()
   * Bản cũ đẩy MỌI thứ (kể cả "/help") xuống LLM như tin nhắn thường, nên lệnh
   * slash không bao giờ chạy và người dùng nhận lại câu trả lời vô nghĩa.
   */
  async sendMessage(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    if (trimmed.startsWith('/')) {
      await this.handleSlashMessage(trimmed);
      return;
    }

    if (trimmed.startsWith('!')) {
      await this.handleBashMessage(trimmed);
      return;
    }

    await this.handleRegularMessage(trimmed);
  }

  private async handleSlashMessage(trimmed: string): Promise<void> {
    addUserMessage(this._transcriptDeps, trimmed);
    const spaceIndex = trimmed.indexOf(' ');
    const commandId = spaceIndex === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIndex);
    const args = spaceIndex === -1 ? undefined : trimmed.slice(spaceIndex + 1).trim();
    await this.runCommand(commandId, args);
  }

  private async handleBashMessage(trimmed: string): Promise<void> {
    addUserMessage(this._transcriptDeps, trimmed);
    const excludeFromContext = trimmed.startsWith('!!');
    const command = excludeFromContext ? trimmed.slice(2).trim() : trimmed.slice(1).trim();
    if (!command) {
      this.addToast('Thiếu lệnh bash sau "!".', 'info');
      return;
    }
    await this.runBashCommand(command, excludeFromContext);
  }

  private async handleRegularMessage(trimmed: string): Promise<void> {
    addUserMessage(this._transcriptDeps, trimmed);
    if (!this.history.includes(trimmed)) {
      this.history = [trimmed, ...this.history].slice(0, 100);
    }

    if (!(await this.ensureModelConfigured())) return;
    if (!(await this.ensureAuthConfigured())) return;

    try {
      await this.runtime.prompt(trimmed);
    } catch (err: any) {
      this.addToast(err.message || 'Unknown error', 'error');
    }
  }

  private async ensureModelConfigured(): Promise<boolean> {
    const session = this.runtime.session as any;
    const currentModel = this.runtime.model ?? session?.model;
    if (session && currentModel === undefined) {
      this.addToast('Chưa có mô hình. Vui lòng chọn mô hình ở /model.', 'info');
      this.requestOverlay({ kind: 'model', props: {} });
      return false;
    }
    return true;
  }

  private async ensureAuthConfigured(): Promise<boolean> {
    const session = this.runtime.session as any;
    const currentModel = this.runtime.model ?? session?.model;
    const authCheck = this.runtime.services?.modelRegistry?.hasConfiguredAuth;
    if (typeof authCheck !== 'function' || !currentModel) return true;
    const hasAuth = await authCheck.call(this.runtime.services.modelRegistry, currentModel);
    if (!hasAuth) {
      this.addToast('Chưa đăng nhập API key cho mô hình này. Vui lòng đăng nhập ở /login.', 'info');
      this.requestOverlay({ kind: 'login', props: {} });
      return false;
    }
    return true;
  }

  /**
   * Chạy lệnh bash từ chế độ tương tác ("!" / "!!").
   * Kết quả được ghi vào session qua recordBashResult để xuất hiện trong
   * transcript và (trừ khi excludeFromContext) vào ngữ cảnh mô hình.
   */
  private async runBashCommand(command: string, excludeFromContext: boolean): Promise<void> {
    const toolId = `bash-${Date.now()}`;
    this.pushBashToolMessage(toolId, command);
    emitMessages(this._transcriptDeps);
    try {
      await this.executeBashCommand(command, excludeFromContext, toolId);
    } catch (err: any) {
      this.handleBashCommandError(toolId, err?.message || 'Lỗi không rõ');
    }
    this.setBashMode(false);
  }

  private async executeBashCommand(command: string, excludeFromContext: boolean, toolId: string): Promise<void> {
    const session = this.runtime.session as any;
    if (typeof session?.executeBash !== 'function') {
      this.addToast('Phiên hiện tại không hỗ trợ chạy bash.', 'error');
      return;
    }
    const result = await session.executeBash(command, { excludeFromContext });
    session.recordBashResult?.(command, result.output, result.exitCode, result.cancelled ?? false, result.truncated ?? false, result.fullOutputPath, { excludeFromContext });
    this.updateBashToolMessage(toolId, command, result.output || '(không có đầu ra)', (result.exitCode ?? 0) !== 0, false, result.durationMs);
    emitMessages(this._transcriptDeps);
  }

  private handleBashCommandError(toolId: string, errorMessage: string): void {
    const found = this.messages.find((m) => m.id === toolId);
    if (found?.tool) {
      found.tool = { ...found.tool, output: errorMessage, isError: true, partial: false };
    }
    emitMessages(this._transcriptDeps);
  }

  /** Push initial bash tool message (tách khỏi runBashCommand để giảm complexity). */
  private pushBashToolMessage(toolId: string, command: string): void {
    this.messages.push({
      id: toolId,
      role: 'tool',
      content: `⚙ bash: ${command.length > BASH_PREVIEW_MAX_LEN ? `${command.slice(0, BASH_PREVIEW_HALF_LEN)}…${command.slice(-BASH_PREVIEW_LAST_LEN)}` : command}`,
      timestamp: Date.now(),
      tool: { name: 'bash', args: { command }, partial: true },
    });
  }

  /** Cập nhật bash tool message sau khi chạy xong (tách khỏi runBashCommand để giảm complexity). */
  private updateBashToolMessage(
    toolId: string,
    command: string,
    output: string,
    isError: boolean,
    partial: boolean,
    durationMs?: number,
  ): void {
    const found = this.messages.find((m) => m.id === toolId);
    if (found) {
      found.tool = {
        name: 'bash',
        args: { command },
        output,
        isError,
        partial,
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
      this.dirtyMessageIds.add(toolId);
    }
  }

  async runCommand(commandId: string, args?: string): Promise<void> {
    const handler = this.commandDispatch[commandId];
    if (handler) {
      await handler(args);
      return;
    }
    this.addToast(`Command "/${commandId}" not yet implemented`, 'info');
  }

  // ─── quit / exit ─────────────────────────────────────────────────────────

  // ─── tree ────────────────────────────────────────────────────────────────

  // ─── fork ────────────────────────────────────────────────────────────────

  // ─── trust ───────────────────────────────────────────────────────────────

  // ─── login / logout ──────────────────────────────────────────────────────

  // ─── thinking ────────────────────────────────────────────────────────────

  // ─── help ────────────────────────────────────────────────────────────────

  // ─── copy ────────────────────────────────────────────────────────────────

  // ─── clone ───────────────────────────────────────────────────────────────

  // ─── delete ──────────────────────────────────────────────────────────────

  // ─── scoped-models ───────────────────────────────────────────────────────

  // ─── changelog ───────────────────────────────────────────────────────────

  // ─── resume ──────────────────────────────────────────────────────────────

  // ─── new ─────────────────────────────────────────────────────────────────

  // ─── settings ────────────────────────────────────────────────────────────

  // ─── model ───────────────────────────────────────────────────────────────

  // ─── sessions ────────────────────────────────────────────────────────────

  // ─── clear ───────────────────────────────────────────────────────────────

  // ─── history ─────────────────────────────────────────────────────────────

  // ─── theme ───────────────────────────────────────────────────────────────

  // ─── tools ───────────────────────────────────────────────────────────────

  // ============================================================================
  // Internal helpers
  // ============================================================================

  /** Thoát qua hook của view (khôi phuc terminal) — dùng cho Ctrl+C lần 2. */
  async shutdownViaHook(): Promise<void> {
    await this.shutdown();
  }

  /**
   * Áp chủ đề qua hệ thống theme thật.
   *
   * Bản cũ ghi escape màu THÔ ra stdout (`\x1b[40m\x1b[37m`) — không đi qua
   * render của Ink nên nó bị ghi đè ở frame kế tiếp, không có reset, và làm
   * desync màn hình (màu loang ra toàn bộ output sau đó). Matrix thậm chí là
   * xanh-trên-xanh nên chữ vô hình. Đổi qua setTheme()/Theme để component dựng
   * lại với màu mới và Ink giữ đúng trạng thái terminal.
   */
  private async applyTheme(themeName: string): Promise<void> {
    if (themeName !== 'dark' && themeName !== 'light') {
      this.addToast(`Chủ đề không hợp lệ: ${themeName}`, 'error');
      return;
    }
    try {
      // Ink wiring (options.themeApplier) làm phép đổi theme thật bằng cách
      // dynamic import setThemeInstance/loadBuiltinTheme + requestRenderBus.publish
      // (KHÔNG require: package ESM). Không set (test/Web) → platform.applyTheme
      // (no-op ở Node mặc định), không crash.
      if (this.themeApplier) {
        await this.themeApplier(themeName);
      } else {
        this.platform.applyTheme(themeName);
      }
      this.addToast(`Đã đổi chủ đề: ${themeName}`, 'success');
    } catch (error) {
      this.addToast(`Không đổi được chủ đề: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  // ============================================================================
  // Cleanup
  // ============================================================================

  /**
   * Lấy danh sách markdown transformers (mermaid + extensions).
   * Dùng cho UserMessage, AssistantMessage, SummaryMessages, CustomMessage, SkillInvocation.
   */
  getMarkdownTransformers(): readonly MarkdownTransformer[] {
    const extensionTransformers = this.runtime.session?.extensionRunner?.getMarkdownTransformers?.() ?? [];
    return [this.mermaidMarkdownTransformer, ...extensionTransformers];
  }

  /** Metadata transformer (Rào cản 2 — function không qua HTTP được). */
  getMarkdownTransformerMetadata(): Array<{ type: string }> {
    const extensionCount = (this.runtime.session?.extensionRunner?.getMarkdownTransformers?.() ?? []).length;
    return [{ type: 'mermaid' }, ...Array.from({ length: extensionCount }, () => ({ type: 'extension' }))];
  }

  /**
   * Lấy prompt templates cho autocomplete.
   * Đọc từ resource loader của session (templates người dùng định nghĩa).
   */
  getPromptTemplates(): Array<{ name: string; description?: string; argumentHint?: string }> {
    const templates = (this.runtime.session as any)?.promptTemplates ?? [];
    return templates.map((t: any) => ({
      name: t.name,
      description: t.description,
      ...(t.argumentHint ? { argumentHint: t.argumentHint } : {}),
    }));
  }

  /**
   * Lấy extension commands cho autocomplete.
   * Đọc từ extension runner (lệnh do extension đăng ký).
   */
  getExtensionCommands(): Array<{ name: string; description?: string; argumentHint?: string; getArgumentCompletions?: (prefix: string) => any }> {
    const runner = (this.runtime.session as any)?.extensionRunner;
    if (!runner?.getRegisteredCommands) return [];
    return runner.getRegisteredCommands().map((cmd: any) => ({
      name: cmd.invocationName ?? cmd.name,
      description: cmd.description,
      ...(cmd.argumentHint ? { argumentHint: cmd.argumentHint } : {}),
      ...(cmd.getArgumentCompletions ? { getArgumentCompletions: cmd.getArgumentCompletions } : {}),
    }));
  }

  /**
   * Lấy skill commands cho autocomplete (kiểu `skill:<name>` như pi-mono).
   * Chỉ lấy skill cho phép model gọi (không lấy disableModelInvocation).
   */
  getSkillCommands(): Array<{ name: string; description?: string }> {
    const resourceLoader = (this.runtime.session as any)?.resourceLoader;
    if (typeof resourceLoader?.getSkills !== 'function') return [];
    const { skills } = resourceLoader.getSkills();
    const out: Array<{ name: string; description?: string }> = [];
    for (const skill of skills ?? []) {
      if (!skill?.name) continue;
      if (skill.disableModelInvocation === true) continue;
      out.push({ name: `skill:${skill.name}`, description: skill.description });
    }
    return out;
  }

  // Command dispatch table (replaces 30+ case switch → complexity ~1).
  // Instance property + closure `this` — xem ghi chú ở sessionEventHandlers.
  private readonly commandDispatch: Record<
    string,
    (args?: string) => Promise<void> | void
  > = {
    quit: () => handleQuitExit(this._cmdDeps),
    exit: () => handleQuitExit(this._cmdDeps),
    tree: () => handleTree(this._cmdDeps),
    fork: () => handleFork(this._cmdDeps),
    trust: () => handleTrust(this._cmdDeps),
    login: () => handleLoginLogout(this._cmdDeps, 'login'),
    logout: () => handleLoginLogout(this._cmdDeps, 'logout'),
    name: (args) => handleNameCommand(this._cmdDeps, args),
    session: (args) => handleNameCommand(this._cmdDeps, args),
    hotkeys: () => showHotkeys(this._cmdDeps),
    debug: () => showDebugInfo(this._cmdDeps),
    export: (args) => handleExportCommand(this._cmdDeps, args),
    import: (args) => handleImportCommand(this._cmdDeps, args),
    compact: (args) => handleCompactCommand(this._cmdDeps, args),
    reload: () => handleReloadCommand(this._cmdDeps),
    thinking: (args) => handleThinking(this._cmdDeps, args),
    help: () => handleHelp(this._cmdDeps),
    copy: (args) => handleCopy(this._cmdDeps, args),
    clone: () => handleClone(this._cmdDeps),
    delete: () => handleDelete(this._cmdDeps),
    share: () => handleShareCommand(this._cmdDeps),
    bug: (args) => handleBugReportCommand(this._cmdDeps, args),
    'scoped-models': () => handleScopedModels(this._cmdDeps),
    changelog: () => handleChangelog(this._cmdDeps),
    resume: () => handleResume(this._cmdDeps),
    new: () => handleNew(this._cmdDeps),
    settings: () => handleSettings(this._cmdDeps),
    model: (args) => handleModel(this._cmdDeps, args),
    sessions: (args) => handleSessions(this._cmdDeps, args),
    clear: () => handleClear(this._cmdDeps),
    history: () => handleHistory(this._cmdDeps),
    theme: (args) => handleTheme(this._cmdDeps, args),
    tools: (args) => handleTools(this._cmdDeps, args),
  };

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
