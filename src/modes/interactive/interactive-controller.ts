// InteractiveController - Thuần TypeScript, không dùng React/Ink
// Nắm giữ AgentSessionRuntime, xử lý slash commands, cung cấp API đơn giản cho UI.
/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars, no-magic-numbers, no-unused-private-class-members */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { BlockedStatus, ControllerTerminal, FooterData, IndicatorState, OverlayRequest, ProgramStatus, SessionInfo, SessionScope, SettingRow, SessionSortMode, SessionNameFilter, SessionTreeNode, FlatSessionNode, SessionTreeResult, ThemeLike, TranscriptItem } from './types.js';
import { DefaultFooterDataProvider, getGitInfo } from '../../runtime/footer-data-provider.js';
import { nodePathSuggestions } from './utils/path-suggest.js';
import type { MarkdownTransformer } from './renderers/markdown-transform.js';
import { createMermaidMarkdownTransformer } from './renderers/mermaid.js';
import { buildBugReportBundle, writeBugReportArchive } from '../../session/bug-report.js';
import { shareSession } from '../../session/session-share.js';
import { clearCrashLog } from '../../session/crash-log.js';
import { formatContextPercent, formatTokensUsage, formatContextUsageLine } from '../../utils/context-usage.js';
import {
  buildTreeOverlayRequest,
  buildForkOverlayRequest,
  buildTrustOverlayRequest,
  buildHelpOverlayRequest,
  buildHistoryText,
} from './slash-command-helpers.js';
import {
  buildThemeOverlayRequest,
  buildThemeApply,
  buildToolsStatus,
  buildToolsToggle,
} from './interactive-theme-tools-helpers.js';
import { ProgramStatusReporter } from './utils/program-status.js';
// Adapter trung tính cho side-effect Node (env/fs/platform). Interface không
// import node/tui/ink; impl mặc định (node*) chạy Node, Web/test inject khác.
import { nodeEnv, type EnvReader } from './utils/env.js';
import { nodeFs, type FileSystemAdapter } from './utils/fs.js';
import { nodePlatform, type ExternalEditorResult, type PlatformAdapter } from './utils/platform.js';

/** Gộp text từ kết quả tool (chuỗi hoặc mảng block). */
function textOfToolResult(result: any): string {
  if (!result) return '';
  const content = result.content ?? result;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c: any) => c?.type === 'text')
    .map((c: any) => c?.text ?? '')
    .join('\n');
}

/** Mô tả gọn một tool call cho transcript. */
function formatToolCall(name: string, args: unknown): string {
  const record = (args ?? {}) as Record<string, unknown>;
  const pick = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
  };
  const detail =
    pick(['command', 'cmd']) ??
    pick(['path', 'file_path', 'filePath']) ??
    pick(['pattern', 'query']) ??
    pick(['url']);
  return detail ? `⚙ ${name}: ${truncateMiddle(detail)}` : `⚙ ${name}`;
}

/** Ánh xạ loại overlay sang loại modal cũ (giữ tương thích getModal()). */
function modalTypeForOverlay(kind: OverlayRequest['kind']): ModalState['type'] {
  switch (kind) {
    case 'model':
      return 'model-selector';
    case 'session':
      return 'session-selector';
    case 'settings':
      return 'settings';
    case 'theme':
      return 'theme-selector';
    case 'thinking':
      return 'thinking';
    case 'help':
      return 'help';
    case 'login':
      return 'login';
    default:
      return 'none';
  }
}

/** Cắt giữa chuỗi dài để vừa một dòng transcript. */
function truncateMiddle(text: string, max = 60): string {
  const flat = text.replace(/[\n\t]+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const half = Math.floor((max - 1) / 2);
  return `${flat.slice(0, half)}…${flat.slice(flat.length - half)}`;
}

/** Bao quanh tham số shell nếu cần (dùng khi dán đường dẫn ở bash mode). */
function quoteShellArg(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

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
  props?: Record<string, any>;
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

/**
 * Terminal dự phòng khi chưa có terminal thật (test, mode headless).
 * Mọi thao tác đều no-op nên báo cáo trạng thái không bao giờ ném lỗi.
 */
const fallbackTerminal: ControllerTerminal = {
  setProgramStatus: () => {},
};

/** Loại hộp thoại ứng với từng overlay, cho báo cáo "blocked" (OSC 7501). */
const OVERLAY_BLOCKED_STATUS: Partial<Record<OverlayRequest['kind'], BlockedStatus>> = {
  model: { kind: 'question', message: 'Chọn mô hình' },
  session: { kind: 'question', message: 'Mở lại phiên' },
  settings: { kind: 'question', message: 'Cài đặt' },
  theme: { kind: 'question', message: 'Chọn chủ đề' },
  thinking: { kind: 'question', message: 'Cấp độ suy nghĩ' },
  help: { kind: 'question', message: 'Trợ giúp' },
  login: { kind: 'auth', message: 'Đăng nhập' },
  tree: { kind: 'question', message: 'Cây phiên' },
  fork: { kind: 'question', message: 'Fork phiên' },
  trust: { kind: 'permission', message: 'Tin tưởng dự án' },
};

/** Chủ đề mặc định không tô màu (dùng khi test/Web không cung cấp themeProvider). */
const DEFAULT_THEME: ThemeLike = {
  fg: (_token: string, text: string) => text,
  bg: (_token: string, text: string) => text,
  bold: (text: string) => text,
  getThinkingBorderColor: () => (text: string) => text,
  getBashModeBorderColor: () => (text: string) => text,
  appearance: 'dark',
};

/** Trả về theme hiện tại (DEFAULT_THEME nếu provider không set hoặc trả undefined). */
function currentTheme(themeProvider: (() => ThemeLike | undefined) | undefined): ThemeLike {
  return themeProvider?.() ?? DEFAULT_THEME;
}

export class InteractiveController {
  private runtime: AgentSessionRuntimeInterface;
  /** Đọc env/cwd — mặc định Node; Web/test inject khác. */
  private readonly env: EnvReader;
  /** File/đường dẫn — mặc định Node; Web/test inject khác. */
  private readonly fs: FileSystemAdapter;
  /** Hành vi nền tảng — mặc định Node; Ink override editor/theme. */
  private readonly platform: PlatformAdapter;
  /** Ink wiring cho /theme; undefined = applyTheme no-op. */
  private readonly themeApplier?: (name: string) => void | Promise<void>;
  /** Cung cấp ThemeLike để tô màu; undefined → dùng DEFAULT_THEME (không tô màu). */
  private readonly themeProvider?: () => ThemeLike | undefined;
  private messages: ChatMessage[] = [];
  private status: RuntimeStatus;
  private modal: ModalState = { type: 'none' };
  private toasts: ToastItem[] = [];

  /**
   * Cache getTranscript(): messages không đổi thì trả về CÙNG MỘT tham chiếu
   * mảng — view so sánh bằng === nên React bail-out, không re-render,
   * không parse lại markdown toàn bộ transcript mỗi 50ms (nguyên nhân nháy
   * khi transcript dài, tham khảo pi-mono contentChanged flag).
   */
  private transcriptCache: TranscriptItem[] | null = null;
  /**
   * Cache TranscriptItem theo VỊ TRÍ trong messages (push-only nên vị trí ổn định):
   * key theo id sẽ đụng độ khi có bug trùng id (hai bash cùng millisecond),
   * nên đối chiếu thêm id của message để từ chối cache lệch vị trí.
   */
  private transcriptItemCache = new Map<string, TranscriptItem>();
  /** Các message id vừa bị mutate — chỉ những dòng này được rebuild. */
  private dirtyMessageIds = new Set<string>();
  /** Cache getStatus(): không đổi thì trả về cùng tham chiếu (App không setStatus thừa). */
  private statusCache: RuntimeStatus | null = null;

  private onMessageCallback: ((messages: ChatMessage[]) => void) | null = null;
  private onStatusChangeCallback: ((status: RuntimeStatus) => void) | null = null;
  private onToastCallback: ((toast: ToastItem, removed?: boolean) => void) | null = null;
  private onModalCallback: ((modal: ModalState) => void) | null = null;
  private onShutdownCallback: (() => void) | undefined;
  private onOverlayRequestCallback: ((request: OverlayRequest) => void) | null = null;
  private onOverlayCloseCallback: (() => void) | null = null;
  private onIndicatorCallback: ((state: IndicatorState) => void) | null = null;
  private onEditorClear: (() => void) | undefined;
  private onEditorRead: (() => string) | undefined;

  /** Lịch sử tin nhắn đã gửi (mới nhất trước), dùng cho mũi tên lên/xuống. */
  private history: string[] = [];
  /** id -> message đang stream, để cập nhật nội dung liên tục thay vì nhảy một lần. */
  private streamingId: string | undefined;
  /** id -> tool execution đang chạy, hiển thị trong transcript. */
  private pendingToolIds = new Set<string>();
  /**
   * Pha hiện tại của lượt chạy: 'working' (đang sinh text/tool) hay
   * 'reasoning' (đang nghĩ). Dẫn xuất từ các content block của
   * message_update; dùng để hiển thị trạng thái live trên status row.
   */
  private phase: 'working' | 'reasoning' = 'working';

  constructor(options: InteractiveControllerOptions) {
    this.runtime = options.runtime;
    this.env = options.env ?? nodeEnv;
    this.fs = options.fs ?? nodeFs;
    this.platform = options.platform ?? nodePlatform;
    this.themeApplier = options.themeApplier;
    this.themeProvider = options.themeProvider;
    this.status = {
      model: 'unknown',
      tokens: '0/0',
      cwd: this.runtime.cwd || '.',
      isProcessing: false,
    };

    // Đọc model/context NGAY từ phiên: bản cũ chỉ cập nhật ở agent_end nên cho
    // tới khi xong lượt đầu tiên footer luôn hiện "unknown" (pi-mono: footer
    // đọc this.session.model mỗi lần render).
    this.refreshStatusFromSession();

    this.subscribeToRuntime();
    // Nạp lại hội thoại của phiên hiện tại: nếu không, phiên được resume sẽ hiện
    // transcript RỖNG dù session đã có message (pi-mono: renderInitialMessages).
    this.loadTranscriptFromSession();
    // Footer data (git branch...) do BACKEND sinh — UI chỉ đọc qua contract.
    this.initFooterData();
  }

  /** Provider dữ liệu footer (git/extension/session) — backend-only. */
  private readonly footerProvider = new DefaultFooterDataProvider();

  /**
   * Nạp thông tin git cho footer. Backend đọc git (spawnSync) — Web UI không
   * cần và không được đụng Node trực tiếp.
   */
  private initFooterData(): void {
    void getGitInfo(this.runtime.cwd || this.env.cwd())
      .then((info) => this.footerProvider.setGitInfo(info ?? undefined))
      .catch(() => {
        // Không có git hoặc git lỗi: bỏ qua, footer không hiện nhánh.
      });
  }

  /** Snapshot footer cho view (contract `getFooterData`). */
  getFooterData(): FooterData {
    return this.footerProvider.getData();
  }

  /** Đăng ký nghe footer thay đổi; trả về hàm hủy (contract `onFooterDataChange`). */
  onFooterDataChange(callback: (data: FooterData) => void): () => void {
    return this.footerProvider.onChange(callback);
  }

  /**
   * Đọc tin nhắn của phiên hiện tại vào transcript.
   * Gọi khi khởi tạo và sau mỗi lần chuyển/tạo phiên.
   */
  private loadTranscriptFromSession(): void {
    const session = this.runtime.session as any;
    const raw = this.resolveSessionMessages(session);
    const loaded: ChatMessage[] = [];
    for (const message of raw) {
      const converted = this.convertSessionMessage(message, loaded.length);
      if (converted) loaded.push(converted);
    }
    this.messages = loaded;
    this.resetTranscriptCaches();
    this.emitMessages();
    this.history = this.buildUserHistory(loaded);
  }

  private resolveSessionMessages(session: any): any[] {
    return Array.isArray(session?.messages)
      ? session.messages
      : Array.isArray(session?.state?.messages)
        ? session.state.messages
        : [];
  }

  private convertSessionMessage(message: any, index: number): ChatMessage | null {
    const role = message?.role;
    if (role !== 'user' && role !== 'assistant' && role !== 'system' && role !== 'tool') return null;
    const content = message?.content;
    const text = Array.isArray(content)
      ? content.filter((c: any) => c?.type === 'text').map((c: any) => c?.text ?? '').join('\n')
      : String(content ?? '');
    if (!text.trim()) return null;
    return {
      id: `msg-${index}-${text.length}-${text.slice(0, 8)}`,
      role,
      content: text,
      timestamp: typeof message?.timestamp === 'number' ? message.timestamp : Date.now(),
      ...(role === 'assistant' ? { stopReason: message?.stopReason ?? 'stop' } : {}),
    };
  }

  private buildUserHistory(loaded: ChatMessage[]): string[] {
    return loaded
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .reverse();
  }

  /** Phát lại danh sách tin nhắn cho view. */
  private emitMessages(): void {
    this.transcriptCache = null;
    this.onMessageCallback?.(this.messages);
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  /**
   * Đăng ký nghe sự kiện của phiên, cho InteractiveMode xử lý trạng thái.
   * Bắt chước vai trò của `session.subscribe` trong pi-mono: mỗi sự kiện
   * được chuyển tới listener, kèm hàm hủy đăng ký.
   */
  subscribeEvents(listener: (event: unknown) => void): () => void {
    const session = this.runtime.session as any;
    if (!session?.subscribe) return () => {};
    return session.subscribe(listener);
  }

  private subscribeToRuntime(): void {
    const unsub = this.subscribeToSession();
    (this as any)._unsub = unsub;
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
  private static readonly SESSION_EVENT_HANDLERS: Record<string, (self: any, event: any) => void> = {
    agent_start: (self, e) => self.handleAgentStart(e),
    'agent:start': (self, e) => self.handleAgentStart(e),
    agent_end: (self, e) => self.handleAgentEnd(e),
    'agent:end': (self, e) => self.handleAgentEnd(e),
    agent_settled: (self, e) => self.handleAgentSettled(e),
    'agent:settled': (self, e) => self.handleAgentSettled(e),
    message_start: (self, e) => self.handleMessageStart(e),
    'message:start': (self, e) => self.handleMessageStart(e),
    message_update: (self, e) => self.handleMessageUpdate(e),
    'message:update': (self, e) => self.handleMessageUpdate(e),
    message_end: (self, e) => self.handleMessageEnd(e),
    'message:end': (self, e) => self.handleMessageEnd(e),
    tool_execution_start: (self, e) => self.handleToolExecutionStart(e),
    'tool:call:start': (self, e) => self.handleToolExecutionStart(e),
    tool_execution_update: (self, e) => self.handleToolExecutionUpdate(e),
    'tool:progress': (self, e) => self.handleToolExecutionUpdate(e),
    tool_execution_end: (self, e) => self.handleToolExecutionEnd(e),
    'tool:call:end': (self, e) => self.handleToolExecutionEnd(e),
    'tool:error': (self, e) => self.handleToolError(e),
    error: (self, e) => self.handleFatalError(e),
    truncated_continue: (self, e) => self.handleTruncatedContinue(e),
    compaction_start: (self, e) => self.handleCompactionStart(e),
    compaction_end: (self, e) => self.handleCompactionEnd(e),
    auto_retry_start: (self, e) => self.handleAutoRetryStart(e),
    auto_retry_end: (self, e) => self.handleAutoRetryEnd(e),
    // queue_update: không cần xử lý.
  };

  private subscribeToSession(): (() => void) | undefined {
    const session = this.runtime.session as any;
    if (!session?.subscribe) return undefined;

    const unsub = session.subscribe((event: any) => {
      // Báo cáo trạng thái OSC 7501 (pi-mono): mọi sự kiện đều được forward,
      // reporter tự quyết định trạng thái working/done/error/idle.
      try {
        this.programStatus.handleEvent(event);
      } catch {
        // Báo cáo trạng thái là best-effort, không được phá luồng chính.
      }
      const handler = InteractiveController.SESSION_EVENT_HANDLERS[event.type];
      if (handler) handler(this, event);
    });
    (this as any)._unsub = unsub;
    return unsub;
  }

  /* ==================== Session event handlers ==================== */

  private handleAgentStart(_event: any): void {
    this.setIsProcessing(true);
    this.phase = 'working';
    this.emitIndicator({ kind: 'working', message: 'Working' });
    this.pendingToolIds.clear();
    this.streamingId = undefined;
  }

  private handleAgentEnd(_event: any): void {
    this.setIsProcessing(false);
    this.phase = 'working';
    this.emitIndicator({ kind: 'none' });
    this.closeOrphanToolRows('agent run ended before the tool finished');
    this.streamingId = undefined;
    this.refreshStatusFromSession();
  }

  private handleAgentSettled(_event: any): void {
    this.setIsProcessing(false);
    this.phase = 'working';
    this.emitIndicator({ kind: 'none' });
  }

  private handleMessageStart(event: any): void {
    this.setIsProcessing(true);
    const role = event.message?.role;
    if (role === 'user') {
      // Runtime THẬT echo lại tin user qua message_start sau khi sendMessage()
      // đã thêm — thêm lần hai tạo 2 message cùng id `msg-${Date.now()}`
      // (cùng millisecond) → trùng React key → React OMIT một child → tin nhắn
      // biến mất khỏi transcript dù vẫn gửi lên LLM. Bỏ qua echo: tin cuối đã
      // cùng nội dung trong cửa sổ 5s là của chính sendMessage.
      const text = this.textOfMessage(event.message);
      const last = this.messages[this.messages.length - 1];
      const isEcho =
        last?.role === 'user' && last.content === text && Date.now() - last.timestamp < 5000;
      if (!isEcho) this.addUserMessage(text);
    } else if (role === 'assistant') {
      this.phase = 'working';
      const id = this.addAssistantMessage('');
      this.streamingId = id;
    }
  }

  private handleMessageUpdate(event: any): void {
    if (event.message?.role !== 'assistant') return;
    this.setPhase(this.detectPhase(event.message?.content));
    const id = this.streamingId;
    const thinking = this.thinkingOfMessage(event.message);
    if (thinking && id) this.attachThinking(id, thinking);
    if (!id) return;
    this.updateMessage(id, this.textOfMessage(event.message));
    for (const content of event.message?.content ?? []) {
      if (content?.type === 'toolCall' && content.id) {
        this.ensureToolMessage(content.id, content.name, content.arguments);
      }
    }
  }

  private handleMessageEnd(event: any): void {
    this.setIsProcessing(false);
    const role = event.message?.role;
    if (role !== undefined && role !== 'assistant') return;
    const text = this.textOfMessage(event.message);
    const thinking = this.thinkingOfMessage(event.message);
    if (this.streamingId) {
      if (thinking) this.attachThinking(this.streamingId, thinking);
      this.updateMessage(this.streamingId, text);
    } else if (text.trim()) {
      const id = this.addAssistantMessage(text);
      if (thinking) this.attachThinking(id, thinking);
    }
    const stopReason = event.message?.stopReason;
    // Lưu stopReason vào message: đây là tín hiệu "đã xong" cho view tách
    // tin vào vùng Static. Không có nó, tin assistant không bao giờ chuyển
    // từ live sang committed.
    if (typeof stopReason === 'string') {
      const targetId = this.streamingId ?? this.findLastAssistantId();
      if (targetId) {
        const found = this.messages.find((m) => m.id === targetId);
        if (found && found.stopReason !== stopReason) {
          found.stopReason = stopReason;
          this.dirtyMessageIds.add(found.id);
          // updateMessage() ở trên có thể no-op (text không đổi) nên phải
          // emit riêng để invalidate cache transcript.
          this.emitMessages();
        }
      }
    }
    if (stopReason === 'length' || stopReason === 'error' || stopReason === 'aborted') {
      this.closeOrphanToolRows('model output was cut off before execution');
    }
    if (stopReason === 'error' && event.message?.errorMessage) {
      this.addToast(event.message.errorMessage, 'error');
    }
    this.streamingId = undefined;
  }

  private handleToolExecutionStart(event: any): void {
    this.setIsProcessing(true);
    this.setPhase('working');
    this.ensureToolMessage(event.toolCallId, event.toolName, event.arguments ?? event.args);
  }

  private handleToolExecutionUpdate(event: any): void {
    this.updateToolMessage(event.toolCallId, event.partialResult ?? event.partial);
  }

  private handleToolExecutionEnd(event: any): void {
    this.updateToolMessage(event.toolCallId, event.result, {
      isError: event.isError,
      durationMs: event.durationMs,
    });
    this.pendingToolIds.delete(event.toolCallId);
  }

  private handleToolError(event: any): void {
    this.updateToolMessage(
      event.toolCallId,
      { content: [{ type: 'text', text: event.errorMessage }] },
      { isError: true },
    );
    this.pendingToolIds.delete(event.toolCallId);
  }

  private handleFatalError(event: any): void {
    const message = typeof event.message === 'string' ? event.message
      : typeof event.error === 'string' ? event.error
      : String(event.message ?? event.error ?? 'Lỗi không rõ');
    this.setIsProcessing(false);
    this.emitIndicator({ kind: 'none' });
    this.closeOrphanToolRows('stream error / aborted');
    if (message.trim()) {
      this.addSystemMessage(`⚠ ${message}`);
      this.addToast(message, 'error');
    }
  }

  private handleTruncatedContinue(event: any): void {
    this.addToast(
      `Output bị cắt do giới hạn token — tự động tiếp tục (${event.continuation}/${event.max})…`,
      'info',
    );
  }

  private handleCompactionStart(event: any): void {
    this.emitIndicator({ kind: 'compaction', reason: event.reason });
  }

  private handleCompactionEnd(event: any): void {
    this.emitIndicator({ kind: 'none' });
    if (event.aborted) {
      this.addToast(event.reason === 'manual' ? 'Đã hủy nén ngữ cảnh' : 'Tự động nén bị hủy', 'info');
    } else if (event.errorMessage) {
      this.addToast(event.errorMessage, 'error');
    } else if (event.result) {
      this.addToast(`Đã nén ngữ cảnh (${event.result.tokensBefore?.toLocaleString?.() ?? '?'} token)`, 'success');
    }
    // Sau khi nén, transcript bị thay thế: nạp lại từ session.
    this.loadTranscriptFromSession();
  }

  private handleAutoRetryStart(event: any): void {
    this.emitIndicator({
      kind: 'retry',
      attempt: event.attempt ?? 1,
      maxAttempts: event.maxAttempts ?? 1,
      delayMs: event.delayMs ?? 0,
    });
  }

  private handleAutoRetryEnd(event: any): void {
    // Retry finished (success or not): back to normal working state.
    this.emitIndicator({ kind: 'working', message: 'Working' });
    if (event.success === false) {
      this.addToast(`Thử lại thất bại sau ${event.attempt ?? 1} lần: ${event.finalError || 'Không rõ'}`, 'error');
    }
  }

  /** Gộp text từ một message (chuỗi hoặc mảng block). */
  private textOfMessage(message: any): string {
    const content = message?.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .filter((c: any) => c?.type === 'text')
      .map((c: any) => c?.text ?? '')
      .join('\n');
  }

  /** Gộp thinking từ một message (mảng block). */
  private thinkingOfMessage(message: any): string {
    const content = message?.content;
    if (!Array.isArray(content)) return "";
    const parts: string[] = [];
    for (const block of content) {
      if (block?.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
        parts.push(block.thinking.trim());
      }
    }
    return parts.join("\n\n");
  }

  /** map id -> thinking để getTranscript() dựng lại đúng khối. */
  private thinkingById = new Map<string, string>();

  /** Gán thinking cho một message id. */
  private attachThinking(id: string, thinking: string): void {
    if (!thinking) return;
    // Không đổi thì khỏi báo view; nhưng MỖI lần reasoning đổi phải báo, nếu
    // không khối thinking sẽ không hiện lúc stream: với model lý luận, thinking
    // đến trước và text sau, `textOfMessage` lúc đó vẫn rỗng nên `updateMessage`
    // no-op → không có `emitMessages()` → App không refresh → chẳng thấy gì.
    if (this.thinkingById.get(id) === thinking) return;
    this.thinkingById.set(id, thinking);
    // Item assistant đọc thinking từ thinkingById → phải đánh dấu dirty
    // để buildTranscriptItem rebuild dòng này.
    this.dirtyMessageIds.add(id);
    this.emitMessages();
  }

  /** Bộ đếm tăng đơn điệu: id phải duy nhất ngay cả trong cùng millisecond
   * (trùng key = React omit child = tin nhắn mất tích trên màn hình). */
  private msgSeq = 0;

  /** Thêm tin nhắn trợ lý rỗng, trả về id để stream cập nhật. */
  private addAssistantMessage(text: string): string {
    const id = `msg-${Date.now()}-${++this.msgSeq}`;
    this.messages.push({ id, role: 'assistant', content: text, timestamp: Date.now() });
    this.emitMessages();
    return id;
  }

  /** Id của message trợ lý cuối cùng (fallback khi streamingId đã mất). */
  private findLastAssistantId(): string | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m?.role === 'assistant') return m.id;
    }
    return undefined;
  }

  /** Cập nhật nội dung một message theo id. */
  private updateMessage(id: string, text: string): void {
    const found = this.messages.find((m) => m.id === id);
    if (!found) return;
    if (found.content === text) return;
    found.content = text;
    this.dirtyMessageIds.add(found.id);
    this.emitMessages();
  }

  /** Xóa cache transcript khi mảng messages bị thay thế toàn bộ. */
  private resetTranscriptCaches(): void {
    this.transcriptCache = null;
    this.transcriptItemCache.clear();
    this.dirtyMessageIds.clear();
  }

  /** Đảm bảo có một message mô tả tool call (một lần mỗi toolCallId). */
  private ensureToolMessage(toolCallId: string, toolName: string, args: unknown): string {
    const existing = this.messages.find((m) => m.id === `tool-${toolCallId}`);
    if (existing) {
      // Tham số streaming có thể đến thêm: cập nhật nếu phong phú hơn.
      if (existing.tool && args && Object.keys(args).length > Object.keys(existing.tool.args ?? {}).length) {
        existing.tool.args = args as Record<string, unknown>;
        this.dirtyMessageIds.add(existing.id);
        this.emitMessages();
      }
      return toolCallId;
    }
    this.pendingToolIds.add(toolCallId);
    this.messages.push({
      id: `tool-${toolCallId}`,
      role: 'tool',
      content: formatToolCall(toolName, args),
      timestamp: Date.now(),
      tool: { name: toolName, args: (args ?? {}) as Record<string, unknown>, partial: true },
    });
    this.emitMessages();
    return toolCallId;
  }

  /**
   * Đóng mọi tool row đang pending (không bao giờ nhận được tool_execution_end)
   * thành lỗi. Dùng khi dòng stream bị cắt (abort/error/truncation) — nếu không,
   * row ○ treo vĩnh viễn và người dùng tưởng agent vẫn đang chạy.
   */
  private closeOrphanToolRows(reason: string): void {
    if (this.pendingToolIds.size === 0) return;
    for (const id of [...this.pendingToolIds]) {
      this.updateToolMessage(
        id,
        { content: [{ type: 'text', text: `Tool call abandoned: ${reason}` }] },
        { isError: true },
      );
    }
    this.pendingToolIds.clear();
  }

  /** Ghi một dòng hệ thống vào transcript (lỗi/termination không biến mất như toast). */
  private addSystemMessage(text: string): void {
    this.messages.push({
      id: `sys-${Date.now()}-${this.messages.length}`,
      role: 'system',
      content: text,
      timestamp: Date.now(),
    });
    this.emitMessages();
  }

  /** Cập nhật kết quả tool call vào message tương ứng. */
  private updateToolMessage(
    toolCallId: string,
    result: any,
    options?: { isError?: boolean; durationMs?: number },
  ): void {
    const found = this.messages.find((m) => m.id === `tool-${toolCallId}`);
    if (!found) return;
    const isError = options?.isError ?? false;
    const text = textOfToolResult(result);
    const summary = this.buildToolSummary(found, text, isError);
    this.applyToolResult(found, text, isError, options);
    if (found.content === summary) return;
    found.content = summary;
    this.emitMessages();
  }

  /** Dựng chuỗi tóm tắt hiển thị cho tool result (dùng cho view cũ). */
  private buildToolSummary(
    found: ChatMessage,
    text: string,
    isError: boolean,
  ): string {
    if (text) {
      return `${isError ? '✗' : '✓'} ${truncateMiddle(text, 80)}`;
    }
    return formatToolCall(found.tool?.name ?? 'tool', found.tool?.args);
  }

  /** Áp dụng kết quả tool vào struct `found.tool`. */
  private applyToolResult(
    found: ChatMessage,
    text: string,
    isError: boolean,
    options?: { isError?: boolean; durationMs?: number },
  ): void {
    this.dirtyMessageIds.add(found.id);
    if (found.tool) {
      found.tool.output = text || found.tool.output || '';
      found.tool.isError = isError;
      found.tool.partial = options === undefined ? (found.tool.partial ?? true) : false;
      if (options?.durationMs !== undefined) found.tool.durationMs = options.durationMs;
    } else {
      found.tool = {
        name: 'tool',
        args: {},
        output: text,
        isError,
        durationMs: options?.durationMs,
        partial: options === undefined,
      };
    }
  }

  /** Phát trạng thái chỉ báo cho view. */
  private emitIndicator(state: IndicatorState): void {
    this.onIndicatorCallback?.(state);
  }

  /**
   * Xác định pha hiện tại từ các content block của assistant message.
   * Block cuối cùng quyết định: thinking → Reasoning, text/toolCall → Working.
   */
  private detectPhase(content: unknown): 'working' | 'reasoning' {
    if (!Array.isArray(content)) return 'working';
    for (let i = content.length - 1; i >= 0; i--) {
      const block = content[i];
      if (!block || typeof block !== 'object') continue;
      const type = (block as { type?: string }).type;
      if (type === 'thinking') return 'reasoning';
      if (type === 'text' || type === 'toolCall') return 'working';
    }
    return 'working';
  }

  /**
   * Cập nhật pha hiện tại.
   * - Cho 'working': luôn phát lại để clear trạng thái 'Retrying...' sau retry.
   * - Cho 'reasoning': chỉ phát khi pha thay đổi (tránh spam khi thinking blocks nối tiếp).
   */
  private setPhase(phase: 'working' | 'reasoning'): void {
    const shouldEmit = phase === 'working' || this.phase !== phase;
    this.phase = phase;
    if (shouldEmit) {
      this.emitIndicator(
        phase === 'reasoning'
          ? { kind: 'reasoning', message: 'Reasoning' }
          : { kind: 'working', message: 'Working' },
      );
    }
  }

  /** Cấp độ suy nghĩ đang áp dụng của phiên. */
  private getCurrentThinkingLevel(): string {
    const session = this.runtime.session as any;
    return session?.thinkingLevel ?? 'off';
  }

  /** Các cấp độ suy nghĩ mô hình hiện tại hỗ trợ. */
  private getAvailableThinkingLevels(): string[] {
    const session = this.runtime.session as any;
    if (typeof session?.getAvailableThinkingLevels === 'function') {
      return session.getAvailableThinkingLevels();
    }
    return ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
  }

  /** Cập nhật status (model/tokens) từ session sau khi đổi model/thinking. */
  private refreshStatusFromSession(): void {
    const session = this.runtime.session as any;
    this.applyModelInfo(session);
    this.applySessionName();
    this.applyContextUsage();
    this.applySessionStats();
    this.onStatusChangeCallback?.(this.status);
  }

  private applyModelInfo(session: any): void {
    const model = session?.model;
    this.status.model = model ? `${model.provider}/${model.id}` : this.status.model;
    this.status.thinkingLevel = session?.thinkingLevel ?? this.status.thinkingLevel ?? 'off';
    const routed = session?.routedModel;
    this.status.routedModel = routed?.model
      ? `${routed.model.provider}/${routed.model.id}`
      : undefined;
  }

  private applySessionName(): void {
    const sessionManager = this.runtime.sessionManager as {
      getSessionName?: () => string;
    } | undefined;
    this.status.sessionName =
      sessionManager?.getSessionName?.() ?? this.status.sessionName;
  }

  private applyContextUsage(): void {
    const usage =
      (this.runtime as any).getActualContextUsage?.() ??
      (this.runtime as any).getContextUsage?.() ??
      (this.runtime.session as any)?.getContextUsage?.();
    if (!usage) return;
    this.status.contextPercent = formatContextPercent(usage.percent);
    this.status.tokens = formatTokensUsage(usage);
  }

  private applySessionStats(): void {
    const stats = (this.runtime as any).getSessionStats?.();
    if (!stats) return;
    const tokens = stats.tokens ?? {};
    const latest = (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0);
    this.status.usage = {
      input: tokens.input ?? 0,
      output: tokens.output ?? 0,
      cacheRead: tokens.cacheRead ?? 0,
      cacheWrite: tokens.cacheWrite ?? 0,
      cost: stats.cost ?? 0,
      cacheHitPercent: this.calculateCacheHitPercent(tokens, latest),
    };
  }

  private calculateCacheHitPercent(
    tokens: Record<string, unknown>,
    latest: number,
  ): number | undefined {
    const cacheRead = tokens.cacheRead ?? 0;
    return latest > 0 ? (Number(cacheRead) / latest) * 100 : undefined;
  }

  /** Mở SessionSelector với cây phiên đã xử lý sẵn. */
  private async openSessionSelector(): Promise<void> {
    const tree = await this.getSessionTree(this.sessionScope);
    if (tree.flatNodes.length === 0 && this.lastSessionListFailed) return;
    this.requestOverlay({
      kind: 'session',
      props: {
        sessions: tree.flatNodes.map((n) => n.session),
        sessionTree: tree,
        scope: this.sessionScope,
      },
    });
  }

  /**
   * Danh sách phiên theo phạm vi — backend lọc theo cwd và chuẩn hóa kiểu
   * (modified: Date → ms) để cả HTTP bridge đều serialize được. Web/UI KHÔNG
   * được tự lọc (trước đây UI tự đọc thư mục làm việc — không chạy được trên Web).
   * Lỗi: toast + trả về [] (contract không trả undefined).
   */
  async getSessions(scope: SessionScope): Promise<SessionInfo[]> {
    let raw: Array<{ id: string; path: string; cwd: string; modified?: Date; name?: string; firstMessage?: string; parentSessionPath?: string; messageCount?: number }>;
    try {
      raw = typeof this.runtime.listSessions === 'function' ? await this.runtime.listSessions() : [];
      this.lastSessionListFailed = false;
    } catch (err: any) {
      this.lastSessionListFailed = true;
      this.addToast(`Không đọc được danh sách phiên: ${err?.message || 'lỗi'}`, 'error');
      return [];
    }
    const sessions: SessionInfo[] = raw.map((s) => ({
      id: s.id,
      name: s.name,
      cwd: s.cwd,
      modified: s.modified ? new Date(s.modified).getTime() : undefined,
      path: s.path,
      parentSessionPath: s.parentSessionPath,
      messageCount: s.messageCount,
      firstMessage: s.firstMessage,
    }));
    if (scope === 'current') {
      const cwd = this.runtime.cwd || this.env.cwd();
      return sessions.filter((s) => s.cwd && s.cwd === cwd);
    }
    return sessions;
  }

  /**
   * Xây dựng cấu trúc cây từ các phiên dựa trên parentSessionPath.
   * Trả về các nút gốc sắp xếp theo hoạt động gần nhất (giảm dần).
   */
  private buildSessionTree(sessions: SessionInfo[]): SessionTreeNode[] {
    const byPath = new Map<string, SessionTreeNode>();

    for (const session of sessions) {
      const sessionPath = session.path ?? session.id;
      byPath.set(sessionPath, { session, children: [], latestActivity: session.modified ?? 0 });
    }

    const roots: SessionTreeNode[] = [];

    for (const session of sessions) {
      const sessionPath = session.path ?? session.id;
      const node = byPath.get(sessionPath)!;
      const parentPath = session.parentSessionPath;

      if (parentPath && byPath.has(parentPath)) {
        byPath.get(parentPath)!.children.push(node);
      } else {
        roots.push(node);
      }
    }

    // Chống cycle: session file thủ công/hỏng có thể tạo chu trình cha-con
    // (A cha của B, B cha của A) ⇒ đệ quy trần ⇒ stack overflow crash toàn bộ
    // controller. Guard bằng tập đã thăm (X.md §14: dữ liệu ngoài = thù địch).
    const updateLatestActivity = (node: SessionTreeNode, seen: Set<SessionTreeNode> = new Set()): number => {
      if (seen.has(node)) return node.session.modified ?? 0;
      seen.add(node);
      let latestActivity = node.session.modified ?? 0;
      for (const child of node.children) {
        latestActivity = Math.max(latestActivity, updateLatestActivity(child, seen));
      }
      node.latestActivity = latestActivity;
      return latestActivity;
    };

    for (const root of roots) {
      updateLatestActivity(root);
    }

    // Sắp xếp con và gốc theo hoạt động gần nhất trong từng nhánh (giảm dần)
    // (cũng chống cycle — sortNodes chỉ sort, không đệ quy vô hạn vì tree
    // đã được build từ map; vẫn giữ guard cho dữ liệu lạ.)
    const sortNodes = (nodes: SessionTreeNode[], seen: Set<SessionTreeNode> = new Set()): void => {
      nodes.sort((a, b) => b.latestActivity - a.latestActivity);
      for (const node of nodes) {
        if (seen.has(node)) continue;
        seen.add(node);
        sortNodes(node.children, seen);
      }
    };
    sortNodes(roots);

    return roots;
  }

  /**
   * Làm phẳng cây thành danh sách hiển thị với siêu dữ liệu cấu trúc cây.
   */
  private flattenSessionTree(roots: SessionTreeNode[]): FlatSessionNode[] {
    const result: FlatSessionNode[] = [];

    const walk = (node: SessionTreeNode, depth: number, ancestorContinues: boolean[], isLast: boolean): void => {
      result.push({ session: node.session, depth, isLast, ancestorContinues });

      for (let i = 0; i < node.children.length; i++) {
        const childIsLast = i === node.children.length - 1;
        // Chỉ hiển thị đường tiếp nối cho tổ tiên không phải gốc
        const continues = depth > 0 ? !isLast : false;
        walk(node.children[i], depth + 1, [...ancestorContinues, continues], childIsLast);
      }
    };

    for (let i = 0; i < roots.length; i++) {
      walk(roots[i], 0, [], i === roots.length - 1);
    }

    return result;
  }

  /**
   * Lọc và sắp xếp các phiên (chế độ phẳng).
   */
  private filterAndSortSessions(
    sessions: SessionInfo[],
    query: string,
    sortMode: SessionSortMode,
    nameFilter: SessionNameFilter,
  ): SessionInfo[] {
    const trimmed = query.trim();

    const nameFiltered = nameFilter === "all" ? sessions : sessions.filter((s) => s.name && s.name.trim().length > 0);

    if (sortMode === "threaded" && !trimmed) {
      // Threaded mode without search: show tree structure (handled separately)
      return nameFiltered;
    }

    if (trimmed) {
      // Tìm kiếm mờ cho tất cả các chế độ sắp xếp khi có truy vấn
      // Sử dụng fuzzyFilter từ ui-shared (cần import)
      const filtered = this.fuzzyFilterSessions(nameFiltered, trimmed);
      return filtered;
    }

    // Không có truy vấn: sắp xếp theo chế độ
    const sorted = [...nameFiltered];
    switch (sortMode) {
      case "recent":
        sorted.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
        break;
      case "relevance":
        // Default: modified desc
        sorted.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
        break;
      default:
        sorted.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
    }
    return sorted;
  }

  /**
   * Tìm kiếm mờ sessions - dùng fuzzyFilter logic đơn giản (không phụ thuộc ui-shared).
   */
  private fuzzyFilterSessions(sessions: SessionInfo[], query: string): SessionInfo[] {
    const lowerQuery = query.toLowerCase();
    return sessions.filter((session) => {
      const namePart = session.name ? `${session.name} ` : "";
      const searchText = `${namePart}${session.id} ${session.cwd ?? ""} ${session.firstMessage ?? ""}`.toLowerCase();
      // Simple contains check - for full fuzzy, would need ui-shared
      return searchText.includes(lowerQuery);
    });
  }

  /**
   * Lấy cây phiên đã xử lý sẵn cho UI (threaded mode).
   * Backend lo toàn bộ: build tree, flatten, filter, sort.
   */
  async getSessionTree(
    scope: SessionScope,
    query: string = "",
    sortMode: SessionSortMode = "threaded",
    nameFilter: SessionNameFilter = "all",
  ): Promise<SessionTreeResult> {
    const sessions = await this.getSessions(scope);

    if (sortMode === "threaded" && !query.trim()) {
      const roots = this.buildSessionTree(sessions);
      const flatNodes = this.flattenSessionTree(roots);
      return { roots, flatNodes };
    }

    const filtered = this.filterAndSortSessions(sessions, query, sortMode, nameFilter);
    // Chế độ phẳng: bọc mỗi session vào FlatSessionNode
    const flatNodes = filtered.map((session) => ({
      session,
      depth: 0,
      isLast: true,
      ancestorContinues: [],
    }));
    return { roots: [], flatNodes };
  }

  /** Đổi phạm vi danh sách phiên (contract `setSessionScope`). */
  async setSessionScope(scope: SessionScope): Promise<void> {
    this.sessionScope = scope;
    await this.openSessionSelector();
  }

  /** Điều hướng cây phiên (contract `navigateTree`) — Ink gọi runtime trực tiếp, Web qua contract. */
  async navigateTree(entryId: string): Promise<void> {
    const rt = this.runtime as unknown as { navigateTree?(id: string): Promise<{ cancelled: boolean }> };
    if (typeof rt.navigateTree !== "function") return;
    const result = await rt.navigateTree(entryId);
    if (!result.cancelled) {
      this.loadTranscript();
    }
  }

  /** Fork phiên tại tin nhắn (contract `fork`). */
  async fork(entryId: string): Promise<void> {
    const rt = this.runtime as unknown as { fork?(id: string): Promise<{ cancelled: boolean }> };
    if (typeof rt.fork !== "function") return;
    const result = await rt.fork(entryId);
    if (!result.cancelled) {
      this.loadTranscript();
    }
  }

  /** Registry mô hình (qua services hoặc runtime — tương thích cả 2 shape). */
  private authRegistry(): any {
    return (this.runtime.services?.modelRegistry) ?? (this.runtime as any).modelRegistry;
  }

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

  /** Gợi ý đường dẫn (contract `getPathSuggestions`) — backend quét fs. */
  async getPathSuggestions(prefix: string): Promise<Array<{ value: string; label: string }>> {
    return nodePathSuggestions(this.runtime.cwd || this.env.cwd(), prefix);
  }

  /** Lấy cwd hiện tại cho autocomplete basePath (Web không có process.cwd). */
  getCwd(): string {
    return this.runtime.cwd || this.env.cwd();
  }

  /** Dựng các dòng cài đặt cho bảng /settings. */
  /**
   * Các dòng cài đặt cho bảng /settings.
   *
   * Đọc từ SettingsManager thật (hàng chục mục như pi-mono SettingsList) thay vì
   * hai dòng hardcode: nếu không, bảng settings chỉ trạng thái trang trí và
   * người dùng không tinh chinh được hành vi agent.
   */
  private buildSettingRows(): SettingRow[] {
    const settings = this.runtime.settings;
    const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
    return [
      ...this.buildGeneralSettingRows(settings),
      ...this.buildModelSettingRows(settings),
      ...this.buildSteeringSettingRows(settings, levels),
      ...this.buildCompactionSettingRows(settings),
      ...this.buildRetrySettingRows(settings),
      ...this.buildEditorSettingRows(settings),
      ...this.buildShellSettingRows(settings),
      ...this.buildMiscSettingRows(settings),
    ];
  }

  private buildGeneralSettingRows(settings: any): SettingRow[] {
    return [
      { id: 'theme', label: 'Chủ đề', value: this.pickSetting(settings.getTheme, 'dark'), description: 'Màu của transcript và viền', values: ['dark', 'light'] },
      { id: 'hideThinkingBlock', label: 'Ẩn khối thinking', value: this.boolLabel(settings.getHideThinkingBlock, false), description: 'Thu gọn toàn bộ reasoning khi hiện', values: ['tắt', 'bật'] },
    ];
  }

  private buildModelSettingRows(settings: any): SettingRow[] {
    return [
      { id: 'defaultThinkingLevel', label: 'Cấp độ suy nghĩ mặc định', value: this.pickSetting(settings.getDefaultThinkingLevel, 'off'), description: 'Mức suy luận cho mô hình mới', values: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] },
      { id: 'defaultProvider', label: 'Provider mặc định', value: this.pickSetting(settings.getDefaultProvider, '(theo cấu hình)') },
      { id: 'defaultModel', label: 'Model mặc định', value: this.pickSetting(settings.getDefaultModel, '(theo cấu hình)') },
    ];
  }

  private buildSteeringSettingRows(settings: any, levels: string[]): SettingRow[] {
    return [
      { id: 'steeringMode', label: 'Chế độ steer', value: this.pickSetting(settings.getSteeringMode, 'all'), description: 'Đưa tin nhắn vào giữa lượt', values: ['all', 'one-at-a-time'] },
      { id: 'followUpMode', label: 'Chế độ follow-up', value: this.pickSetting(settings.getFollowUpMode, 'all'), description: 'Tin nhắn xếp hàng sau lượt', values: ['all', 'one-at-a-time'] },
    ];
  }

  private buildCompactionSettingRows(settings: any): SettingRow[] {
    return [
      { id: 'compactionEnabled', label: 'Tự động nén ngữ cảnh', value: this.boolLabel(settings.getCompactionEnabled, true), values: ['tắt', 'bật'] },
      { id: 'compactionSummarize', label: 'Nén ngữ cảnh bằng LLM', value: this.boolLabel(settings.getCompactionSummarize, true), description: 'Gọi LLM thật để tóm tắt (tắt = dùng bản tóm tắt stub)', values: ['tắt', 'bật'] },
    ];
  }

  private buildRetrySettingRows(settings: any): SettingRow[] {
    return [
      { id: 'retryEnabled', label: 'Tự động thử lại', value: this.boolLabel(settings.getRetryEnabled, true), values: ['tắt', 'bật'] },
    ];
  }

  private buildEditorSettingRows(settings: any): SettingRow[] {
    return [
      { id: 'showImages', label: 'Hiện ảnh trong kết quả tool', value: this.boolLabel(settings.getShowImages, true), values: ['tắt', 'bật'] },
      { id: 'editorPaddingX', label: 'Đệm ngang ô nhập', value: this.pickSetting(settings.getEditorPaddingX, 1) },
      { id: 'autocompleteMaxVisible', label: 'Số dòng gợi ý tối đa', value: this.pickSetting(settings.getAutocompleteMaxVisible, 8) },
      { id: 'autocompleteProvider', label: 'Nguồn gợi ý đường dẫn', value: this.pickSetting(settings.getAutocompleteProvider, 'fd') },
    ];
  }

  private buildShellSettingRows(settings: any): SettingRow[] {
    return [
      { id: 'shellPath', label: 'Đường dẫn shell', value: this.pickSetting(settings.getShellPath, '(mặc định)') },
      { id: 'shellCommandPrefix', label: 'Tiền tố lệnh shell', value: this.pickSetting(settings.getShellCommandPrefix, '(không)') },
    ];
  }

  private buildMiscSettingRows(settings: any): SettingRow[] {
    return [
      { id: 'showTerminalProgress', label: 'Thanh tiến độ terminal', value: this.boolLabel(settings.getShowTerminalProgress, true), values: ['tắt', 'bật'] },
      { id: 'quietStartup', label: 'Khởi động im lặng', value: this.boolLabel(settings.getQuietStartup, false), values: ['tắt', 'bật'] },
      { id: 'doubleEscapeAction', label: 'Nhấn Esc 2 lần', value: this.pickSetting(settings.getDoubleEscapeAction, 'tree'), description: 'Ô nhập rỗng: mở cây phiên hoặc fork', values: ['tree', 'fork', 'none'] },
      { id: 'enableSkillCommands', label: 'Bật lệnh skill', value: this.boolLabel(settings.getEnableSkillCommands, true), values: ['tắt', 'bật'] },
      { id: 'transport', label: 'Transport', value: this.pickSetting(settings.getTransport, 'sse'), values: ['sse', 'websocket', 'polling'] },
      { id: 'imageWidthCells', label: 'Chiều rộng ảnh (cells)', value: this.pickSetting(settings.getImageWidthCells, 60) },
      { id: 'clearOnShrink', label: 'Xóa màn hình khi thu nhỏ', value: this.boolLabel(settings.getClearOnShrink, true), values: ['tắt', 'bật'] },
      { id: 'showHardwareCursor', label: 'Con trỏ phần cứng', value: this.boolLabel(settings.getShowHardwareCursor, false), values: ['tắt', 'bật'] },
    ];
  }

  private pickSetting(fn: (() => unknown) | undefined, fallback: string | boolean | number): string {
    try {
      const value = fn?.();
      if (value === undefined || value === null || value === '') return String(fallback);
      return typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
      return String(fallback);
    }
  }

  private boolLabel(fn: (() => unknown) | undefined, fallback: boolean): string {
    return this.pickSetting(fn, fallback) === 'true' ? 'bật' : 'tắt';
  }

  /** Detach from the old session and attach to the current one. */
  private resubscribeToRuntime(): void {
    const previous = (this as any)._unsub as (() => void) | undefined;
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

  private setIsProcessing(processing: boolean): void {
    this.status.isProcessing = processing;
    this.onStatusChangeCallback?.(this.status);
  }

  // ============================================================================
  // Public API for UI
  // ============================================================================

  getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  getStatus(): RuntimeStatus {
    const next: RuntimeStatus = { ...this.status };
    const cached = this.statusCache;
    // Cùng nội dung → trả về cùng tham chiếu: App.setStatus() bail-out,
    // không re-render mỗi 50ms tick khi không có gì thay đổi.
    if (
      cached &&
      cached.model === next.model &&
      cached.tokens === next.tokens &&
      cached.cwd === next.cwd &&
      cached.isProcessing === next.isProcessing &&
      cached.contextPercent === next.contextPercent &&
      cached.thinkingLevel === next.thinkingLevel &&
      cached.routedModel === next.routedModel &&
      cached.gitBranch === next.gitBranch &&
      cached.sessionName === next.sessionName &&
      cached.usage?.input === next.usage?.input &&
      cached.usage?.output === next.usage?.output &&
      cached.usage?.cacheRead === next.usage?.cacheRead &&
      cached.usage?.cacheWrite === next.usage?.cacheWrite &&
      cached.usage?.cost === next.usage?.cost &&
      cached.usage?.cacheHitPercent === next.usage?.cacheHitPercent
    ) {
      return cached;
    }
    this.statusCache = next;
    return next;
  }

  getModal(): ModalState {
    return { ...this.modal };
  }

  getToasts(): ToastItem[] {
    return [...this.toasts];
  }

  /** Lịch sử tin nhắn đã gửi (mới nhất trước) cho editor. */
  getHistory(): readonly string[] {
    return [...this.history];
  }

  /**
   * Dựng transcript đầy đủ cho tầng view.
   *
   * Mỗi tin nhắn trong controller được biến thành TranscriptItem có kind rõ
   * ràng (user / assistant+thinking / tool / bash / summary / system), để
   * Transcript render đúng kiểu từng loại thay vì mọi thứ là một dòng chữ.
   */
  getTranscript(): TranscriptItem[] {
    if (this.transcriptCache) return this.transcriptCache;
    const items: TranscriptItem[] = [];
    this.messages.forEach((message, index) => {
      const item = this.buildTranscriptItem(message, index);
      if (item) items.push(item);
    });
    this.transcriptCache = items;
    return items;
  }

  /**
   * Trả về TranscriptItem cho một message, TÁI SỬ DỤNG tham chiếu cũ khi
   * message không thay đổi (pi-mono: component giữ nguyên khi output không đổi).
   * Chỉ message được đánh dấu dirty mới được build lại.
   */
  private buildTranscriptItem(message: ChatMessage, index: number): TranscriptItem | null {
    const key = String(index);
    const cached = this.transcriptItemCache.get(key);
    if (cached && cached.id === message.id && !this.dirtyMessageIds.has(message.id)) return cached;
    const item = this.buildFreshTranscriptItem(message, index);
    if (!item) {
      this.transcriptItemCache.delete(key);
      this.dirtyMessageIds.delete(message.id);
      return null;
    }
    this.transcriptItemCache.set(key, item);
    this.dirtyMessageIds.delete(message.id);
    return item;
  }

  /** Build TranscriptItem mới từ message (không cache). */
  private buildFreshTranscriptItem(message: ChatMessage, index: number): TranscriptItem | null {
    const base: TranscriptItem = { id: message.id, kind: "system", index, text: message.content };
    if (message.role === "user") return this.buildUserItem(base);
    if (message.role === "tool" || message.tool) return this.buildToolItem(base, message);
    if (message.role === "bash" && message.bash) return this.buildBashItem(base, message);
    if (message.role === "assistant") return this.buildAssistantItem(base, message);
    return base;
  }

  private buildUserItem(base: TranscriptItem): TranscriptItem {
    return { ...base, kind: "user" };
  }

  private buildToolItem(base: TranscriptItem, message: ChatMessage): TranscriptItem {
    const tool = message.tool;
    if (tool) {
      return {
        ...base,
        kind: "tool",
        text: tool.output ?? "",
        toolName: tool.name,
        toolArgs: tool.args ?? {},
        toolResult: tool.output !== undefined
          ? { content: [{ type: "text", text: tool.output }], isError: tool.isError ?? false, durationMs: tool.durationMs }
          : undefined,
        toolPartial: tool.partial ?? false,
      };
    }
    const toolInfo = this.parseToolLine(message.content);
    if (toolInfo) {
      return {
        ...base,
        kind: "tool",
        text: toolInfo.detail,
        toolName: toolInfo.name,
        toolArgs: {},
        toolResult: {
          content: [{ type: "text", text: toolInfo.detail }],
          isError: toolInfo.isError,
          durationMs: toolInfo.durationMs,
        },
        toolPartial: false,
      };
    }
    return base;
  }

  private buildBashItem(base: TranscriptItem, message: ChatMessage): TranscriptItem {
    if (!message.bash) return base;
    return {
      ...base,
      kind: "bash",
      command: message.bash.command,
      output: message.bash.output,
      exitCode: message.bash.exitCode,
      excludeFromContext: message.bash.excludeFromContext,
    };
  }

  private buildAssistantItem(base: TranscriptItem, message: ChatMessage): TranscriptItem | null {
    const thinking = message.thinking ?? this.thinkingById.get(message.id);
    const hasContent = (message.content && message.content.trim()) || thinking;
    if (!hasContent) return null;
    return { ...base, kind: "assistant", thinking, text: message.content, stopReason: message.stopReason };
  }

  /** Tách một dòng tool "⚙ name: detail" / "✓ …" / "✗ …" thành struct. */
  private parseToolLine(content: string): { name: string; detail: string; isError: boolean; durationMs?: number } | undefined {
    if (!content.startsWith("⚙") && !content.startsWith("✓") && !content.startsWith("✗")) return undefined;
    const isError = content.startsWith("✗");
    let text = content.slice(1).trim();
    let durationMs: number | undefined;
    const durationMatch = /\((\d+)ms\)\s*$/.exec(text);
    if (durationMatch) {
      durationMs = Number.parseInt(durationMatch[1], 10);
      text = text.slice(0, durationMatch.index).trim();
    }
    const colon = text.indexOf(":");
    if (colon === -1) return { name: text || "tool", detail: "", isError, durationMs };
    return { name: text.slice(0, colon).trim(), detail: text.slice(colon + 1).trim(), isError, durationMs };
  }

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
      defaultThinkingLevel: () => settings?.setDefaultThinkingLevel?.(value),
      hideThinkingBlock: () => settings?.setHideThinkingBlock?.(on),
      defaultProvider: () => settings?.setDefaultProvider?.(value),
      defaultModel: () => settings?.setDefaultModel?.(value),
      steeringMode: () => settings?.setSteeringMode?.(value),
      followUpMode: () => settings?.setFollowUpMode?.(value),
      compactionEnabled: () => settings?.setCompactionEnabled?.(on),
      compactionSummarize: () => settings?.setCompactionSummarize?.(on),
      retryEnabled: () => settings?.setRetryEnabled?.(on),
      showImages: () => settings?.setShowImages?.(on),
      showTerminalProgress: () => settings?.setShowTerminalProgress?.(on),
      quietStartup: () => settings?.setQuietStartup?.(on),
      doubleEscapeAction: () => settings?.setDoubleEscapeAction?.(value),
      editorPaddingX: () => settings?.setEditorPaddingX?.(Number.parseInt(value, 10) || 1),
      autocompleteMaxVisible: () => settings?.setAutocompleteMaxVisible?.(Number.parseInt(value, 10) || 8),
      autocompleteProvider: () => settings?.setAutocompleteProvider?.(value),
      shellPath: () => settings?.setShellPath?.(value),
      shellCommandPrefix: () => settings?.setShellCommandPrefix?.(value),
      enableSkillCommands: () => settings?.setEnableSkillCommands?.(on),
      transport: () => settings?.setTransport?.(value),
      imageWidthCells: () => settings?.setImageWidthCells?.(Number.parseInt(value, 10) || 60),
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
    this.refreshStatusFromSession();
    this.addToast(`Đã cập nhật: ${id} = ${value}`, 'success');
  }

  /**
   * Yêu cầu view mở một cửa sổ phụ (thay thế ô nhập).
   *
   * Cũng phản chiếu vào ModalState để getModal() vẫn trả đúng loại — nhiều nơi
   * (và test) vẫn đọc modal, và pi-mono dùng showSelector() thay cho editor.
   */
  requestOverlay(request: OverlayRequest): void {
    this.onOverlayRequestCallback?.(request);
    this.setModal({ type: modalTypeForOverlay(request.kind), props: request.props ?? {} });
    // Hộp thoại đang chờ người dùng -> báo "blocked" (OSC 7501).
    const blocked = OVERLAY_BLOCKED_STATUS[request.kind];
    try {
      this.programStatus.setBlocked(request.kind, blocked);
    } catch {
      // best-effort
    }
  }

  /**
   * Xóa nội dung ô nhập (Ctrl+C lần đầu).
   * View giữ ref tới Editor; controller chỉ phát tín hiệu để view thực hiện.
   */
  clearEditor(): void {
    this.onEditorClear?.();
  }

  /** Nội dung ô nhập hiện tại (Ctrl+D chỉ thoát khi rỗng). */
  getEditorText(): string {
    return this.onEditorRead?.() ?? "";
  }

  /**
   * View đăng ký hook cho ô nhập.
   *
   * Bốn hook thay vì hai: các hành động app (Ctrl+G, Ctrl+V, khôi phục hàng
   * đợi) cần ĐẶT hoặc CHÈN nội dung, không chỉ xóa/đọc.
   */
  onEditorCallbacks(hooks: {
    clear: () => void;
    read: () => string;
    setText?: (text: string) => void;
    insert?: (text: string) => void;
    cursor?: () => number;
  }): void {
    this.onEditorClear = hooks.clear;
    this.onEditorRead = hooks.read;
    this.onEditorSetText = hooks.setText;
    this.onEditorInsert = hooks.insert;
    this.getEditorCursor = hooks.cursor;
  }

  /** Yêu cầu view đóng cửa sổ phụ. */
  closeOverlay(): void {
    this.onOverlayCloseCallback?.();
    this.setModal({ type: 'none' });
    try {
      this.programStatus.setBlocked('overlay', undefined);
    } catch {
      // best-effort
    }
  }

  // ============================================================================
  // Hành động theo phím (pi-mono setupKeyHandlers → onAction("app.*"))
  //
  // Các phương thức này từng nằm trong interactive-mode.ts, nhưng
  // startInteractiveApp không bao giờ khởi tạo InteractiveMode: trên thực tế
  // Ctrl+C rơi vào exitOnCtrlC của Ink (tắt app ngay), Ctrl+D/Ctrl+Z/Esc không
  // ai xử lý. Gom về controller — nơi duy nhất cả app thật và test đều dùng.
  // ============================================================================

  private lastSigintTime = 0;
  private lastEscapeTime = 0;
  /** Phạm vi danh sách phiên (backend giữ trạng thái — UI không lọc cwd). */
  private sessionScope: SessionScope = 'current';
  /** Lần đọc danh sách phiên gần nhất có lỗi không (tránh mở overlay rỗng). */
  private lastSessionListFailed = false;
  private toolsExpanded = false;
  private bashMode = false;
  private compactionQueue: Array<{ text: string; mode: 'steer' | 'followUp' }> = [];

  /**
   * Báo cáo trạng thái lên terminal qua OSC 7501 (pi-mono ProgramStatusReporter).
   * Terminal không hỗ trợ thì ghi bị bỏ qua, không ảnh hưởng luồng chính.
   */
  private readonly programStatus = new ProgramStatusReporter(
    () => this.terminal,
    () => (this.runtime.sessionManager as { getSessionName?: () => string | undefined } | undefined)?.getSessionName?.(),
  );

  /** Terminal mà app (Ink/HTTP) gắn vào; mặc định là no-op fallback. */
  private terminal: ControllerTerminal = fallbackTerminal;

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

  /** Mermaid markdown transformer (pi-mono style). */
  private readonly mermaidMarkdownTransformer: MarkdownTransformer = createMermaidMarkdownTransformer({
    getMode: () => (this.runtime.session?.settingsManager?.getMermaidRenderingMode?.() ?? 'off'),
    theme: {
      border: currentTheme(this.themeProvider).fg('border', '│'),
      text: currentTheme(this.themeProvider).fg('text', 'text'),
      edge: currentTheme(this.themeProvider).fg('accent', 'edge'),
      title: currentTheme(this.themeProvider).bold(currentTheme(this.themeProvider).fg('mdHeading', 'title')),
    },
  });

  /** Hook cho view: tạm dừng / tiếp tục đường vào terminal (Ctrl+Z). */
  onSuspend?: () => void;
  onResume?: () => void;
  /** Hook cho view: đặt/chèn text ô nhập, đọc vị trí con trỏ. */
  onEditorSetText?: (text: string) => void;
  onEditorInsert?: (text: string) => void;
  private getEditorCursor?: () => number;
  /** Ô nhập đang ở chế độ bash (dòng bắt đầu bằng "!"). */
  onBashModeChange?: (bash: boolean) => void;
  /** Hàng đợi đổi → view cập nhật dock. */
  onQueueChange?: (queue: { steering: string[]; followUp: string[] }) => void;
  /** Tool expansion state changed (Ctrl+T). */
  onToolsExpandedChange?: (expanded: boolean) => void;
  /** Thinking block visibility state changed. */
  onThinkingBlockChange?: (hidden: boolean) => void;

  /**
   * Phiên đang stream?
   *
   * Runtime bọc session; có runtime chỉ để `isStreaming` trên session nên đọc cả
   * hai để cả app thật lẫn test/runtime tối giản đều đúng.
   */
  private isStreaming(): boolean {
    const runtimeStreaming = (this.runtime as { isStreaming?: boolean }).isStreaming;
    if (typeof runtimeStreaming === 'boolean') return runtimeStreaming;
    return Boolean((this.runtime.session as { isStreaming?: boolean })?.isStreaming);
  }

  /** Ctrl+C: lần đầu xóa ô nhập, hai lần trong 500ms thì thoát. */
  handleCtrlC(): void {
    const now = Date.now();
    if (now - this.lastSigintTime < 500) {
      void this.shutdown();
      return;
    }
    this.lastSigintTime = now;
    this.clearEditor();
  }

  /** Ctrl+D: chỉ thoát khi ô nhập rỗng. */
  handleCtrlD(): void {
    if (this.getEditorText().trim().length === 0) void this.shutdown();
  }

  /**
   * Ctrl+Z: tạm dừng ra nền. Sau SIGCONT phải start lại đường vào của terminal,
   * nếu không sau khi `fg` app không nhận thêm phím nào.
   */
  handleCtrlZ(): void {
    if (this.platform.supportsSuspend && !this.platform.supportsSuspend()) {
      this.addToast('Tạm dừng ra nền không khả dụng trên nền tảng này', 'info');
      return;
    }
    const keepAlive = setInterval(() => {}, 2 ** 30);
    const ignoreSigint = () => {};
    this.platform.onSignal('SIGINT', ignoreSigint);
    const onContinue = () => {
      clearInterval(keepAlive);
      this.platform.offSignal('SIGINT', ignoreSigint);
      this.onResume?.();
    };
    this.platform.onceSignal('SIGCONT', onContinue);
    try {
      this.onSuspend?.();
      this.platform.suspend();
    } catch (error) {
      clearInterval(keepAlive);
      this.platform.offSignal('SIGINT', ignoreSigint);
      this.platform.offSignal('SIGCONT', onContinue);
      this.addToast(`Không tạm dừng được: ${(error as Error)?.message ?? 'lỗi'}`, 'error');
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
      if (now - this.lastEscapeTime < 500) {
        this.lastEscapeTime = 0;
        void this.runCommand('tree');
        return;
      }
      this.lastEscapeTime = now;
    }
  }

  /** Ctrl+G: mở editor ngoài với nội dung ô nhập. */
  async openExternalEditor(): Promise<void> {
    const command =
      this.env.get('PICRO_EDITOR') ?? this.env.get('VISUAL') ?? this.env.get('EDITOR') ?? 'vi';
    let result: ExternalEditorResult;
    try {
      result = await this.platform.openExternalEditor(this.getEditorText(), { command });
    } catch (error) {
      this.addToast(`Không mở được editor ngoài: ${(error as Error)?.message ?? 'lỗi'}`, 'error');
      return;
    }
    if (result.ok) {
      this.onEditorSetText?.(result.content ?? '');
      return;
    }
    if (result.message) {
      this.addToast(result.message, 'info');
      return;
    }
    if (result.error) {
      this.addToast(`Không mở được editor ngoài: ${result.error}`, 'error');
    }
  }

  /**
   * Ctrl+V: dán từ clipboard. File paths dán theo đường dẫn (bash mode thì quote),
   * ảnh và text là dự phòng. Khoảng cách đầu/cuối chỉ thêm khi con trỏ ở giữa chữ.
   */
  pasteFromClipboard(files: string[], text: string): void {
    if (files.length > 0) {
      if (files.some((filePath) => /\p{Cc}/u.test(filePath))) {
        this.addToast('Đường dẫn clipboard chứa ký tự điều khiển', 'error');
        return;
      }
      const payload = this.bashMode ? files.map((f) => quoteShellArg(f)).join(' ') : files.join('\n');
      this.onEditorInsert?.(this.spacedForInsert(payload));
      return;
    }
    if (text) this.onEditorInsert?.(text);
  }

  private spacedForInsert(text: string): string {
    const current = this.getEditorText();
    if (!current) return text;
    const at = this.getEditorCursor?.() ?? current.length;
    const before = current.slice(0, at);
    const after = current.slice(at);
    const leading = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
    const trailing = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
    return `${leading}${text}${trailing}`;
  }

  /** Ctrl+P/Ctrl+N: đổi model và báo trạng thái như pi-mono cycleModel. */
  async cycleModel(direction: 'forward' | 'backward'): Promise<void> {
    try {
      const result = await (this.runtime as any).cycleModel(direction);
      if (!result) {
        this.addToast('Chỉ có một mô hình', 'info');
        return;
      }
      this.refreshStatusFromSession();
      const model = result.model ?? {};
      const name = model.name || model.id || 'model';
      const thinking =
        model.reasoning && result.thinkingLevel && result.thinkingLevel !== 'off'
          ? ` (thinking: ${result.thinkingLevel})`
          : '';
      this.addToast(`Đã đổi sang ${name}${thinking}`, 'success');
    } catch (error: any) {
      this.addToast(error?.message || 'Không đổi được mô hình', 'error');
    }
  }

  /** Đổi cấp độ suy nghī (pi-mono cycleThinkingLevel). */
  cycleThinkingLevel(direction: 'forward' | 'backward' = 'forward'): void {
    const session = this.runtime.session as any;
    const next =
      typeof session?.cycleThinkingLevel === 'function' ? session.cycleThinkingLevel(direction) : undefined;
    if (!next) {
      this.addToast('Mô hình hiện tại không hỗ trợ suy nghĩ', 'info');
      return;
    }
    this.refreshStatusFromSession();
    this.addToast(`Cấp độ suy nghĩ: ${next}`, 'success');
  }

  /** Ctrl+T: mở rộng/thu gọn toàn bộ đầu ra tool. */
  toggleToolExpansion(): void {
    this.toolsExpanded = !this.toolsExpanded;
    this.addToast(`Đầu ra tool: ${this.toolsExpanded ? 'đã mở rộng' : 'đã thu gọn'}`, 'info');
    this.onToolsExpandedChange?.(this.toolsExpanded);
  }

  getToolsExpanded(): boolean {
    return this.toolsExpanded;
  }

  /** Toggle thinking block visibility (Ctrl+Shift+T or similar). */
  toggleThinkingBlock(): void {
    const settings = this.runtime.settings;
    const current = settings?.getHideThinkingBlock?.() ?? false;
    const next = !current;
    settings?.setHideThinkingBlock?.(next);
    this.addToast(`Khối thinking: ${next ? 'đã ẩn' : 'đã hiện'}`, 'info');
    this.onThinkingBlockChange?.(next);
    this.refreshStatusFromSession();
  }

  getThinkingBlockHidden(): boolean {
    const settings = this.runtime.settings;
    return settings?.getHideThinkingBlock?.() ?? false;
  }

  /** Bật/tắt chế độ bash của ô nhập (đổi màu viền). */
  setBashMode(bash: boolean): void {
    if (this.bashMode === bash) return;
    this.bashMode = bash;
    this.onBashModeChange?.(bash);
  }

  isBashMode(): boolean {
    return this.bashMode;
  }

  // ============================================================================
  // Hàng đợi (pi-mono steering / follow-up)
  // ============================================================================

  getQueue(): { steering: string[]; followUp: string[] } {
    const session = this.runtime.session as any;
    const steering: string[] = [...(session?.getSteeringMessages?.() ?? [])];
    const followUp: string[] = [...(session?.getFollowUpMessages?.() ?? [])];
    for (const item of this.compactionQueue) {
      if (item.mode === 'steer') steering.push(item.text);
      else followUp.push(item.text);
    }
    return { steering, followUp };
  }

  /**
   * Shift+Enter: xếp hàng follow-up khi đang chạy, ngược lại gửi ngay như Enter.
   */
  async queueFollowUp(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.history = [trimmed, ...this.history.filter((h) => h !== trimmed)].slice(0, 100);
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

  /** Khôi phục toàn bộ hàng đợi về ô nhập (Esc khi đang chạy). */
  restoreQueue(): number {
    const session = this.runtime.session as any;
    const cleared =
      typeof session?.clearQueue === 'function'
        ? session.clearQueue()
        : { steering: [], followUp: [] };
    const compactionSteering = this.compactionQueue.filter((m) => m.mode === 'steer').map((m) => m.text);
    const compactionFollowUp = this.compactionQueue.filter((m) => m.mode === 'followUp').map((m) => m.text);
    this.compactionQueue = [];
    const all = [...(cleared.steering ?? []), ...(cleared.followUp ?? []), ...compactionSteering, ...compactionFollowUp];
    if (all.length === 0) {
      this.onQueueChange?.(this.getQueue());
      return 0;
    }
    const current = this.getEditorText();
    const combined = [all.join('\n\n'), current].filter((t) => t.trim()).join('\n\n');
    this.onEditorSetText?.(combined);
    this.onQueueChange?.(this.getQueue());
    return all.length;
  }

  hasQueuedMessages(): boolean {
    const { steering, followUp } = this.getQueue();
    return steering.length > 0 || followUp.length > 0;
  }

  /** Nạp lại transcript từ phiên hiện tại (sau chuyển phiên / fork / nén). */
  loadTranscript(): void {
    this.loadTranscriptFromSession();
    this.refreshStatusFromSession();
    this.onQueueChange?.(this.getQueue());
  }

  onMessage(callback: (messages: ChatMessage[]) => void): void {
    this.onMessageCallback = callback;
    callback(this.messages);
  }

  onStatusChange(callback: (status: RuntimeStatus) => void): void {
    this.onStatusChangeCallback = callback;
    callback(this.status);
  }

  onToast(callback: (toast: ToastItem, removed?: boolean) => void): void {
    this.onToastCallback = callback;
  }

  onModalChange(callback: (modal: ModalState) => void): void {
    this.onModalCallback = callback;
    callback(this.modal);
  }

  onOverlayRequest(callback: (request: OverlayRequest) => void): void {
    this.onOverlayRequestCallback = callback;
  }

  /** Chủ app (InteractiveMode) đăng ký hook thoát để khôi phục terminal. */
  onShutdown(callback: () => void): void {
    this.onShutdownCallback = callback;
  }

  onOverlayClose(callback: () => void): void {
    this.onOverlayCloseCallback = callback;
  }

  onIndicator(callback: (state: IndicatorState) => void): void {
    this.onIndicatorCallback = callback;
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
    this.addUserMessage(trimmed);
    const spaceIndex = trimmed.indexOf(' ');
    const commandId = spaceIndex === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIndex);
    const args = spaceIndex === -1 ? undefined : trimmed.slice(spaceIndex + 1).trim();
    await this.runCommand(commandId, args);
  }

  private async handleBashMessage(trimmed: string): Promise<void> {
    this.addUserMessage(trimmed);
    const excludeFromContext = trimmed.startsWith('!!');
    const command = excludeFromContext ? trimmed.slice(2).trim() : trimmed.slice(1).trim();
    if (!command) {
      this.addToast('Thiếu lệnh bash sau "!".', 'info');
      return;
    }
    await this.runBashCommand(command, excludeFromContext);
  }

  private async handleRegularMessage(trimmed: string): Promise<void> {
    this.addUserMessage(trimmed);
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
    const session = this.runtime.session as any;
    const toolId = `bash-${Date.now()}`;
    this.messages.push({
      id: toolId,
      role: 'tool',
      content: `⚙ bash: ${command.length > 60 ? `${command.slice(0, 30)}…${command.slice(-29)}` : command}`,
      timestamp: Date.now(),
      tool: { name: 'bash', args: { command }, partial: true },
    });
    this.emitMessages();
    try {
      if (typeof session?.executeBash === 'function') {
        const result = await session.executeBash(command, { excludeFromContext });
        session.recordBashResult?.(command, result.output, result.exitCode, result.cancelled ?? false, result.truncated ?? false, result.fullOutputPath, { excludeFromContext });
        const found = this.messages.find((m) => m.id === toolId);
        if (found) {
          found.tool = {
            name: 'bash',
            args: { command },
            output: result.output || '(không có đầu ra)',
            isError: (result.exitCode ?? 0) !== 0,
            partial: false,
          };
          this.dirtyMessageIds.add(toolId);
        }
        this.emitMessages();
      } else {
        this.addToast('Phiên hiện tại không hỗ trợ chạy bash.', 'error');
      }
    } catch (err: any) {
      const found = this.messages.find((m) => m.id === toolId);
      if (found?.tool) {
        found.tool = { ...found.tool, output: err?.message || 'Lỗi không rõ', isError: true, partial: false };
      }
      this.emitMessages();
    }
    this.setBashMode(false);
  }

  async runCommand(commandId: string, args?: string): Promise<void> {
    const handler = InteractiveController.COMMAND_DISPATCH[commandId];
    if (handler) {
      await handler(this, args);
      return;
    }
    this.addToast(`Command "/${commandId}" not yet implemented`, 'info');
  }

  // ─── quit / exit ─────────────────────────────────────────────────────────

  private async handleQuitExit(): Promise<void> {
    void this.shutdown();
  }

  // ─── tree ────────────────────────────────────────────────────────────────

  private async handleTree(): Promise<void> {
    const request = buildTreeOverlayRequest(
      (this.runtime as any).getTree?.(),
      (this.runtime as any).getLeafId?.() ?? null
    );
    if (!request) {
      this.addToast('Phiên chưa có mục nào.', 'info');
      return;
    }
    this.requestOverlay(request);
  }

  // ─── fork ────────────────────────────────────────────────────────────────

  private async handleFork(): Promise<void> {
    const request = buildForkOverlayRequest(
      (this.runtime as any).getUserMessagesForForking?.() ?? []
    );
    if (!request) {
      this.addToast('Không có tin nhắn người dùng để fork.', 'info');
      return;
    }
    this.requestOverlay(request);
  }

  // ─── trust ───────────────────────────────────────────────────────────────

  private async handleTrust(): Promise<void> {
    this.requestOverlay(buildTrustOverlayRequest());
  }

  // ─── login / logout ──────────────────────────────────────────────────────

  private async handleLoginLogout(mode: string): Promise<void> {
    this.requestOverlay({
      kind: 'login',
      props: { mode, providers: this.getAuthProviders() },
    });
  }

  // ─── thinking ────────────────────────────────────────────────────────────

  private async handleThinking(args?: string): Promise<void> {
    const valid = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
    if (args && valid.includes(args)) {
      this.runtime.setThinkingLevel(args as any);
      this.refreshStatusFromSession();
      this.addToast(`Cấp độ suy nghĩ: ${args}`, 'success');
      return;
    }
    this.requestOverlay({
      kind: 'thinking',
      props: {
        current: this.getCurrentThinkingLevel(),
        levels: this.getAvailableThinkingLevels(),
      },
    });
  }

  // ─── help ────────────────────────────────────────────────────────────────

  private async handleHelp(): Promise<void> {
    this.requestOverlay(buildHelpOverlayRequest());
  }

  // ─── copy ────────────────────────────────────────────────────────────────

  private async handleCopy(args?: string): Promise<void> {
    if (args === 'all') {
      const conversation = this.messages.map((m) => {
        const role =
          m.role === 'user' ? 'You' : m.role === 'assistant' ? 'Assistant' : 'Tool';
        return `${role}: ${m.content}`;
      }).join('\n\n');
      await this.copyText(conversation, 'Đã copy cả hội thoại');
      return;
    }
    const last = [...this.messages].reverse().find((m) => m.role === 'assistant');
    if (last) await this.copyText(last.content, 'Đã copy tin nhắn cuối');
    else this.addToast('Không có tin nhắn trợ lý để copy', 'info');
  }

  // ─── clone ───────────────────────────────────────────────────────────────

  private async handleClone(): Promise<void> {
    const sessionFile = (this.runtime.sessionManager as any)?.getSessionFilePath?.();
    if (!sessionFile) {
      this.addToast('Phiên hiện tại chưa có tệp để nhân bản.', 'error');
      return;
    }
    const result = await (this.runtime as any).switchSession?.(sessionFile, {
      reason: 'fork',
    });
    if (result?.cancelled) {
      this.addToast('Đã hủy nhân bản phiên.', 'info');
      return;
    }
    this.loadTranscript();
    this.resubscribeToRuntime();
    this.addToast('Đã nhân bản phiên.', 'success');
  }

  // ─── delete ──────────────────────────────────────────────────────────────

  private async handleDelete(): Promise<void> {
    const sessionManager = this.runtime.sessionManager as {
      getSessionFile?: () => string | undefined;
      getSessionId?: () => string;
      deleteSession?: () => boolean;
    } | undefined;
    const sessionFile = sessionManager?.getSessionFile?.();
    if (!sessionFile) {
      this.addToast('Phiên hiện tại không có tệp trên đĩa (in-memory).', 'info');
      return;
    }
    const sessionId = sessionManager?.getSessionId?.() ?? sessionFile;
    const confirmed = await this.platform?.confirm?.(
      `XÓA VĨNH VIẢN phiên "${sessionId}"? File JSONL sẽ bị xóa không khôi phục được. (y/N)`,
    );
    if (!confirmed) {
      this.addToast('Đã hủy xóa phiên.', 'info');
      return;
    }
    try {
      const ok = sessionManager?.deleteSession?.();
      if (!ok) {
        this.addToast('Không thể xóa phiên.', 'error');
        return;
      }
      // Reset trạng thái controller về session mới (in-memory).
      this.messages = [];
      this.resetTranscriptCaches();
      this.onMessageCallback?.(this.messages);
      this.history = [];
      this.resubscribeToRuntime();
      this.addToast(`Đã xóa phiên "${sessionId}".`, 'success');
    } catch (err: any) {
      this.addToast(`Xóa phiên thất bại: ${err?.message || String(err)}`, 'error');
    }
  }

  // ─── scoped-models ───────────────────────────────────────────────────────

  private async handleScopedModels(): Promise<void> {
    const session = this.runtime.session as any;
    const scoped: any[] = session?._scopedModels ?? session?.scopedModels ?? [];
    if (scoped.length === 0) {
      this.addToast('Không có mô hình nào bị giới hội.', 'info');
      return;
    }
    const models = scoped.map((m: any) => ({
      id: m.id,
      provider: m.provider,
      name: m.name,
    }));
    this.requestOverlay({ kind: 'model', props: { current: session?.model?.id, models } });
  }

  // ─── changelog ───────────────────────────────────────────────────────────

  private async handleChangelog(): Promise<void> {
    try {
      const fs = this.fs;
      if (!fs.dirname || !fs.fileUrlToPath)
        throw new Error('fs adapter lacks dirname/fileUrlToPath');
      const here = fs.dirname(fs.fileUrlToPath(import.meta.url));
      const changelogPath = fs.resolve(here, '../../CHANGELOG.md');
      const text = await fs.readFile(changelogPath);
      this.addToast(text.split('\n').slice(0, 40).join('\n'), 'info');
    } catch {
      this.addToast('Chưa có changelog trong bản build này.', 'info');
    }
  }

  // ─── resume ──────────────────────────────────────────────────────────────

  private async handleResume(): Promise<void> {
    await this.openSessionSelector();
  }

  // ─── new ─────────────────────────────────────────────────────────────────

  private async handleNew(): Promise<void> {
    const result = await this.runtime.newSession();
    if (result.cancelled) {
      this.addToast('New session cancelled', 'info');
      return;
    }
    this.messages = [];
    this.resetTranscriptCaches();
    this.onMessageCallback?.(this.messages);
    this.resubscribeToRuntime();
    this.addToast('New session created', 'success');
  }

  // ─── settings ────────────────────────────────────────────────────────────

  private async handleSettings(): Promise<void> {
    this.requestOverlay({
      kind: 'settings',
      props: { settings: this.buildSettingRows() },
    });
  }

  // ─── model ───────────────────────────────────────────────────────────────

  private async handleModel(args?: string): Promise<void> {
    const session = this.runtime.session;
    const registry =
      (this.runtime.services?.modelRegistry) ?? (this.runtime as any).modelRegistry;
    if (args) {
      const [provider, ...rest] = args.split('/');
      const id = rest.join('/');
      const match = (registry?.getAll?.() ?? []).find(
        (m: any) => m.id === id && (m.provider ?? provider) === (provider || m.provider),
      );
      if (!match) {
        this.addToast(`Không tìm thấy mô hình: ${args}`, 'error');
        return;
      }
      if (typeof session?.setModel === 'function') {
        await session.setModel(match);
      } else if (typeof (this.runtime as any).setModel === 'function') {
        await (this.runtime as any).setModel(match);
      } else {
        this.addToast('Phiên hiện tại không hỗ trợ đổi mô hình.', 'error');
        return;
      }
      this.refreshStatusFromSession();
      this.addToast(`Đã đổi mô hình: ${match.provider}/${match.id}`, 'success');
      this.loadTranscript();
      return;
    }
    const all: any[] = registry?.getAll?.() || [];
    const models = all.map((m: any) => ({
      id: m.id,
      provider: m.provider,
      name: m.name,
    }));
    this.requestOverlay({
      kind: 'model',
      props: { current: session?.model?.id || 'none', models },
    });
  }

  // ─── sessions ────────────────────────────────────────────────────────────

  private async handleSessions(args?: string): Promise<void> {
    const sessionMgr = this.runtime.sessionManager as
      | {
          getEntries?: () => any[];
          getSessionId?: () => string;
          getCwd?: () => string;
        }
      | undefined;
    const entries = sessionMgr?.getEntries?.() || [];
    const currentId = sessionMgr?.getSessionId?.() || '';
    const currentCwd = sessionMgr?.getCwd?.() || this.runtime.cwd;

    if (!args) {
      let msg = 'Sessions:\n';
      for (const entry of entries) {
        const marker = entry.id === currentId ? ' (current)' : '';
        msg += `  • ${entry.id}${marker}\n`;
      }
      msg += `\nCurrent cwd: ${currentCwd}`;
      msg += '\nUsage: /sessions <session-id> to switch';
      this.addToast(msg, 'info');
      return;
    }

    const targetId = args.trim();
    const sessions = typeof this.runtime.listSessions === 'function'
      ? await this.runtime.listSessions()
      : [];
    const target = sessions.find(
      (s: any) => s.id === targetId || s.id.startsWith(targetId),
    );
    if (!target) {
      this.addToast(`Session not found: ${targetId}`, 'error');
      return;
    }

    const sessionFile = target.path;
    if (sessionFile && this.runtime.switchSession) {
      const result = await this.runtime.switchSession(sessionFile);
      if (result?.cancelled) {
        this.addToast('Session switch cancelled', 'info');
      } else {
        this.loadTranscriptFromSession();
        this.resubscribeToRuntime();
        this.refreshStatusFromSession();
        this.addToast(`Switched to session: ${target.id}`, 'success');
      }
    } else {
      this.addToast('Session switch not supported', 'error');
    }
  }

  // ─── clear ───────────────────────────────────────────────────────────────

  private async handleClear(): Promise<void> {
    this.messages = [];
    this.resetTranscriptCaches();
    this.onMessageCallback?.(this.messages);
    this.addToast('Screen cleared', 'info');
  }

  // ─── history ─────────────────────────────────────────────────────────────

  private async handleHistory(): Promise<void> {
    if (this.messages.length === 0) {
      this.addToast('No command history', 'info');
      return;
    }
    this.addToast(buildHistoryText(this.messages), 'info');
  }

  // ─── theme ───────────────────────────────────────────────────────────────

  private async handleTheme(args?: string): Promise<void> {
    const settings = this.runtime.settings;
    if (!args) {
      this.requestOverlay(buildThemeOverlayRequest(settings));
      return;
    }
    const result = buildThemeApply(args, settings);
    if (result.applied && result.theme) {
      void this.applyTheme(result.theme);
    }
  }

  // ─── tools ───────────────────────────────────────────────────────────────

  private async handleTools(args?: string): Promise<void> {
    const settings = this.runtime.settings;
    if (!args) {
      const { active, disabled } = buildToolsStatus(
        settings,
        this.runtime.session as { getActiveTools?: () => string[] } | undefined
      );
      this.addToast(
        `Active: ${active.join(', ') || 'none'}. Disabled: ${disabled.join(', ') || 'none'}`,
        'info',
      );
      return;
    }
    const parts = args.split(' ');
    const action = parts[0];
    const toolName = parts.slice(1).join(' ');
    const result = buildToolsToggle(action, toolName, settings);
    this.addToast(result.message, result.success ? 'success' : 'error');
  }

  // ============================================================================
  // Internal helpers
  // ============================================================================

  private addUserMessage(text: string): void {
    const message: ChatMessage = {
      // msgSeq: cùng millisecond vẫn duy nhất id (trùng key = mất tin trên UI).
      id: `msg-${Date.now()}-${++this.msgSeq}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
    };
    this.messages.push(message);
    this.emitMessages();
  }

  private addToast(message: string, type: ToastItem['type'] = 'info'): void {
    const toast: ToastItem = {
      id: `toast-${Date.now()}`,
      message,
      type,
      createdAt: Date.now(),
    };
    this.toasts.push(toast);
    this.onToastCallback?.(toast, false);

    // Auto remove after duration. The view is told explicitly which toast went
    // away: emitting the same object without that flag made views that keep a
    // list append it a second time and never shrink, so the list grew by two
    // entries per toast for the whole session.
    setTimeout(() => {
      this.toasts = this.toasts.filter((t) => t.id !== toast.id);
      this.onToastCallback?.(toast, true);
    }, toast.duration || 3000);
  }

  /** Copy text ra clipboard, báo kết quả (pi-mono handleCopyCommand). */
  private async copyText(text: string, okMessage: string): Promise<void> {
    if (!text.trim()) {
      this.addToast('Không có nội dung để copy.', 'info');
      return;
    }
    try {
      const ok = await this.platform.copyToClipboard(text);
      this.addToast(ok ? okMessage : 'Clipboard không khả dụng trên máy này.', ok ? 'success' : 'warning');
    } catch (error) {
      this.addToast(`Copy thất bại: ${(error as Error)?.message ?? 'lỗi'}`, 'error');
    }
  }

  /** Thoát an toàn: nhờ chủ app dừng terminal rồi mới exit.
   *
   * pi-mono dùng shutdownHandler của session thay vì thoát trần, để
   * terminal được khôi phục (raw mode tắt, con trỏ hiện lại) trước khi tiến
   * trình kết thúc. Nếu không có ai đăng ký (ví dụ test), dispose rồi exit.
   */
  private async shutdown(): Promise<void> {
    if (this.onShutdownCallback) {
      this.onShutdownCallback();
      return;
    }
    try {
      this.dispose();
    } catch {
      // dispose là best-effort.
    }
    this.platform.exit(0);
  }

  /** Thoát qua hook của view (khôi phuc terminal) — dùng cho Ctrl+C lần 2. */
  async shutdownViaHook(): Promise<void> {
    await this.shutdown();
  }

  /** /name <tên> — đặt tên phiên. */
  private async handleNameCommand(args?: string): Promise<void> {
    const name = (args ?? '').trim();
    const sessionManager = this.runtime.sessionManager as any;
    if (!name) {
      const current = sessionManager?.getSessionName?.();
      this.addToast(current ? `Tên phiên: ${current}` : 'Phiên chưa có tên. Dùng /name <tên>.', 'info');
      return;
    }
    if (typeof sessionManager?.setSessionName === 'function') {
      sessionManager.setSessionName(name);
      this.addToast(`Đã đặt tên phiên: ${name}`, 'success');
    } else if (typeof (this.runtime.session as any)?.setSessionName === 'function') {
      (this.runtime.session as any).setSessionName(name);
      this.addToast(`Đã đặt tên phiên: ${name}`, 'success');
    } else {
      this.addToast('Phiên hiện tại không hỗ trợ đặt tên.', 'error');
    }
  }

  /** /hotkeys — liệt kê phím tắt và lệnh. */
  private showHotkeys(): void {
    const lines: string[] = [
      'Phím tắt:',
      '  Enter            gửi tin nhắn',
      '  Shift+Enter      xuống dòng',
      '  Ctrl+C           xóa ô nhập (2 lần: thoát)',
      '  Ctrl+D           thoát khi ô nhập rỗng',
      '  Ctrl+Z           tạm dừng ra nền',
      '  PageUp/PageDown  cuộn transcript',
      '  /                lệnh slash',
      '  ! / !!           chạy bash (!! loại khỏi ngữ cảnh)',
      '  @                đính kèm file',
      '',
      'Lệnh:',
      '  /help /model /thinking /settings /theme /compact /sessions',
      '  /new /resume /tree /fork /trust /login /logout /name /hotkeys',
      '  /export /import /reload /debug /quit',
    ];
    this.addToast(lines.join('\n'), 'info');
  }

  /** /debug — thông tin chẩn đoán. */
  private showDebugInfo(): void {
    const usage =
      (this.runtime as any).getActualContextUsage?.() ?? (this.runtime as any).getContextUsage?.() ?? (this.runtime.session as any)?.getContextUsage?.();
    const lines: string[] = [
      `cwd: ${this.runtime.cwd}`,
      `model: ${this.status.model}`,
      `context: ${usage ? formatContextUsageLine(usage) : 'n/a'}`,
      `processing: ${this.status.isProcessing}`,
      `transcript items: ${this.messages.length}`,
    ];
    this.addToast(lines.join('\n'), 'info');
  }

  /** /export <path> — xuất phiên ra JSONL. */
  private async handleExportCommand(args?: string): Promise<void> {
    const path = (args ?? '').trim();
    if (!path) {
      this.addToast('Cách dùng: /export <file.jsonl>', 'info');
      return;
    }
    try {
      const entries = (this.runtime.sessionManager as any).getEntries?.() ?? [];
      const header = (this.runtime.sessionManager as any).getHeader?.() ?? {
        type: 'session',
        id: (this.runtime.sessionManager as any).getSessionId?.(),
        timestamp: new Date().toISOString(),
        cwd: this.runtime.cwd,
      };
      const lines = [JSON.stringify(header), ...entries.map((e: unknown) => JSON.stringify(e))];
      await this.fs.writeFile(path, `${lines.join('\n')}\n`);
      this.addToast(`Đã xuất phiên ra: ${path}`, 'success');
    } catch (error) {
      this.addToast(`Xuất phiên thất bại: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  /** /import <path> — nhập phiên từ JSONL. */
  private async handleImportCommand(args?: string): Promise<void> {
    const path = (args ?? '').trim();
    if (!path) {
      this.addToast('Cách dùng: /import <file.jsonl>', 'info');
      return;
    }
    if (typeof (this.runtime as any).importFromJsonl !== 'function') {
      this.addToast('Runtime không hỗ trợ nhập phiên.', 'error');
      return;
    }
    const result = await (this.runtime as any).importFromJsonl(path);
    if (result.cancelled) {
      this.addToast('Nhập phiên bị hủy.', 'info');
      return;
    }
    this.loadTranscriptFromSession();
    this.resubscribeToRuntime();
    this.addToast(`Đã nhập phiên từ: ${path}`, 'success');
  }

  /** /bug [hint] — báo cáo lỗi. */
  private async handleBugReportCommand(hint?: string): Promise<void> {
    const session = this.runtime.session as any;
    if (typeof session?.prompt !== 'function') {
      this.addToast('Phiên hiện tại không hỗ trợ báo cáo lỗi.', 'error');
      return;
    }

    // Build bug report bundle
    const options = {
      hint: hint?.trim(),
      includeSession: true,
      includeSummary: true,
    };

    // Generate summary using the model
    this.addToast('Đang tạo tóm tắt báo cáo lỗi...', 'info');
    let summary: string | undefined;
    try {
      summary = await session.summarizeForBugReport?.({ hint: options.hint })
        ?? await session.prompt("Write a concise bug report summary for the current session.", { streamingBehavior: 'followUp' });
    } catch {
      // Fallback
    }

    const bundle = buildBugReportBundle(session, options, summary);

    // Write archive to file
    const archivePath = this.fs.resolve(this.env.cwd(), `pi-bug-report-${bundle.metadata.id}.jsonl`);
    try {
      await writeBugReportArchive(bundle, archivePath);
      this.addToast(`Bug report exported to: ${archivePath}`, 'success');
    } catch (error) {
      this.addToast(`Failed to write bug report: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }

    // Record in session and clear crash log
    if (bundle.diagnostics.crashes.length > 0) {
      clearCrashLog();
    }
  }

  /** /share — chia sẻ phiên. */
  private async handleShareCommand(): Promise<void> {
    const session = this.runtime.session as any;
    await shareSession(session, { destination: "gist" }, {
      showStatus: (msg) => this.addToast(msg, 'info'),
      showError: (msg) => this.addToast(msg, 'error'),
      copyToClipboard: async (text) => {
        await this.platform.copyToClipboard(text);
      },
    });
  }

  /** /compact [ngữ cảnh] — nén ngữ cảnh ngay. */
  private async handleCompactCommand(args?: string): Promise<void> {
    const session = this.runtime.session as any;
    if (typeof session?.compact !== 'function') {
      this.addToast('Phiên hiện tại không hỗ trợ nén ngữ cảnh.', 'error');
      return;
    }
    try {
      await session.compact(args ? { customInstructions: args } : undefined);
      this.loadTranscriptFromSession();
      this.addToast('Compaction completed', 'success');
    } catch (error) {
      this.addToast(`Nén ngữ cảnh thất bại: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  /** /reload — nạp lại tài nguyên (skills, extensions, themes…). */
  private async handleReloadCommand(): Promise<void> {
    const session = this.runtime.session as any;
    if (typeof session?.reload === 'function') {
      try {
        await session.reload();
        this.addToast('Đã nạp lại tài nguyên.', 'success');
        return;
      } catch (error) {
        this.addToast(`Nạp lại thất bại: ${error instanceof Error ? error.message : String(error)}`, 'error');
        return;
      }
    }
    this.addToast('Phiên hiện tại không hỗ trợ nạp lại.', 'error');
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

  private setModal(modal: ModalState): void {
    this.modal = modal;
    this.onModalCallback?.(this.modal);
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
  private static readonly COMMAND_DISPATCH: Record<
    string,
    (self: InteractiveController, args?: string) => Promise<void> | void
  > = {
    quit: (self) => self.handleQuitExit(),
    exit: (self) => self.handleQuitExit(),
    tree: (self) => self.handleTree(),
    fork: (self) => self.handleFork(),
    trust: (self) => self.handleTrust(),
    login: (self) => self.handleLoginLogout('login'),
    logout: (self) => self.handleLoginLogout('logout'),
    name: (self, args) => self.handleNameCommand(args),
    session: (self, args) => self.handleNameCommand(args),
    hotkeys: (self) => self.showHotkeys(),
    debug: (self) => self.showDebugInfo(),
    export: (self, args) => self.handleExportCommand(args),
    import: (self, args) => self.handleImportCommand(args),
    compact: (self, args) => self.handleCompactCommand(args),
    reload: (self) => self.handleReloadCommand(),
    thinking: (self, args) => self.handleThinking(args),
    help: (self) => self.handleHelp(),
    copy: (self, args) => self.handleCopy(args),
    clone: (self) => self.handleClone(),
    delete: (self) => self.handleDelete(),
    share: (self) => self.handleShareCommand(),
    bug: (self, args) => self.handleBugReportCommand(args),
    'scoped-models': (self) => self.handleScopedModels(),
    changelog: (self) => self.handleChangelog(),
    resume: (self) => self.handleResume(),
    new: (self) => self.handleNew(),
    settings: (self) => self.handleSettings(),
    model: (self, args) => self.handleModel(args),
    sessions: (self, args) => self.handleSessions(args),
    clear: (self) => self.handleClear(),
    history: (self) => self.handleHistory(),
    theme: (self, args) => self.handleTheme(args),
    tools: (self, args) => self.handleTools(args),
  };

  dispose(): void {
    const unsub = (this as any)._unsub as (() => void) | undefined;
    if (typeof unsub === 'function') {
      unsub();
    }
    (this as any)._unsub = undefined;
  }
}
