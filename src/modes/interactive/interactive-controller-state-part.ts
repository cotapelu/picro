// SPDX-License-Identifier: Apache-2.0

/**
 * InteractiveControllerStatePart — instance state extracted from
 * interactive-controller-base.ts (iteration 131 slice 1a — God Object split,
 * pattern iter 128/130: InteractiveControllerBase extends this part).
 *
 * Slice 1a holds: all instance fields + module-level theme/terminal constants
 * (DEFAULT_THEME/currentTheme/fallbackTerminal — used by moved field
 * initializers). Methods move in slice 1b. Readonly ctor-assigned adapters
 * come via deps constructor (subclass cannot assign readonly).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
// no-empty-function: fallbackTerminal.setProgramStatus là no-op CỐ Ý (verbatim
// từ base — report trạng thái không bao giờ ném lỗi).
/* eslint-disable no-empty-function */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { BlockedStatus, ControllerTerminal, ThemeLike, IndicatorState, SessionScope, TranscriptItem, OverlayRequest, FooterData, SettingRow } from './types.js';
// Type-only import (erased at runtime — no value cycle): ChatMessage/RuntimeStatus/
// ModalState/ToastItem are defined+exported by interactive-controller-base.ts.
import type { ChatMessage, RuntimeStatus, ModalState, ToastItem } from './interactive-controller-base.js';
import { DefaultFooterDataProvider, getGitInfo } from '../../runtime/footer-data-provider.js';
// Type-only imports (erased at runtime — no value cycle): deps-bag types live
// in the flat modules; fields declared here (protected) so InputPart (child of
// StatePart) can reach them — wiring stays in the Base ctor.
import type { StatusDeps } from './interactive-status.js';
import type { TranscriptDeps } from './interactive-transcript-ops.js';
import { statusChanged } from './interactive-status-helpers.js';
import { buildFreshTranscriptItem } from './interactive-transcript-builders.js';
import { nodePathSuggestions } from './utils/path-suggest.js';
import { buildAllSettingRows } from './interactive-setting-rows.js';
import type { MarkdownTransformer } from './renderers/markdown-transform.js';
import { createMermaidMarkdownTransformer } from './renderers/mermaid.js';
import { ProgramStatusReporter } from './utils/program-status.js';
import type { EnvReader } from './utils/env.js';
import type { FileSystemAdapter } from './utils/fs.js';
import type { PlatformAdapter } from './utils/platform.js';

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

/**
 * Terminal dự phòng khi chưa có terminal thật (test, mode headless).
 * Mọi thao tác đều no-op nên báo cáo trạng thái không bao giờ ném lỗi.
 */
export const fallbackTerminal: ControllerTerminal = {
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

const TOAST_DEFAULT_DURATION_MS = 3000;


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

export interface ControllerStatePartDeps {
  env: EnvReader;
  fs: FileSystemAdapter;
  platform: PlatformAdapter;
  themeApplier?: (name: string) => void | Promise<void>;
  themeProvider?: () => ThemeLike | undefined;
}

export class InteractiveControllerStatePart {
  /** Iteration 131 slice 3: deps-bag fields (wiring trong Base ctor; InputPart đọc). */
  protected _statusDeps!: StatusDeps;
  protected _transcriptDeps!: TranscriptDeps;
  protected readonly env: EnvReader;
  protected readonly fs: FileSystemAdapter;
  protected readonly platform: PlatformAdapter;
  protected readonly themeApplier?: (name: string) => void | Promise<void>;
  protected readonly themeProvider?: () => ThemeLike | undefined;

  protected runtime!: AgentSessionRuntimeInterface;

  protected messages: ChatMessage[] = [];

  protected status!: RuntimeStatus;

  protected modal: ModalState = { type: 'none' };

  protected toasts: ToastItem[] = [];

  /**
   * Cache getTranscript(): messages không đổi thì trả về CÙNG MỘT tham chiếu
   * mảng — view so sánh bằng === nên React bail-out, không re-render,
   * không parse lại markdown toàn bộ transcript mỗi 50ms (nguyên nhân nháy
   * khi transcript dài, tham khảo pi-mono contentChanged flag).
   */
  protected transcriptCache: TranscriptItem[] | null = null;

  /**
   * Cache TranscriptItem theo VỊ TRÍ trong messages (push-only nên vị trí ổn định):
   * key theo id sẽ đụng độ khi có bug trùng id (hai bash cùng millisecond),
   * nên đối chiếu thêm id của message để từ chối cache lệch vị trí.
   */
  protected transcriptItemCache = new Map<string, TranscriptItem>();

  /** Các message id vừa bị mutate — chỉ những dòng này được rebuild. */
  protected dirtyMessageIds = new Set<string>();

  /** Cache getStatus(): không đổi thì trả về cùng tham chiếu (App không setStatus thừa). */
  protected statusCache: RuntimeStatus | null = null;

  protected onMessageCallback: ((messages: ChatMessage[]) => void) | null = null;

  protected onStatusChangeCallback: ((status: RuntimeStatus) => void) | null = null;

  protected onToastCallback: ((toast: ToastItem, removed?: boolean) => void) | null = null;

  protected onModalCallback: ((modal: ModalState) => void) | null = null;

  protected onShutdownCallback: (() => void) | undefined;

  protected onOverlayRequestCallback: ((request: OverlayRequest) => void) | null = null;

  protected onOverlayCloseCallback: (() => void) | null = null;

  protected onIndicatorCallback: ((state: IndicatorState) => void) | null = null;

  protected onEditorClear: (() => void) | undefined;

  protected onEditorRead: (() => string) | undefined;

  protected _unsub: (() => void) | undefined;

  /** Lịch sử tin nhắn đã gửi (mới nhất trước), dùng cho mũi tên lên/xuống. */
  protected history: string[] = [];

  /** id -> message đang stream, để cập nhật nội dung liên tục thay vì nhảy một lần. */
  protected streamingId: string | undefined;

  /** id -> tool execution đang chạy, hiển thị trong transcript. */
  protected pendingToolIds = new Set<string>();

  /**
   * Pha hiện tại của lượt chạy: 'working' (đang sinh text/tool) hay
   * 'reasoning' (đang nghĩ). Dẫn xuất từ các content block của
   * message_update; dùng để hiển thị trạng thái live trên status row.
   */
  protected phase: 'working' | 'reasoning' = 'working';

  /** Provider dữ liệu footer (git/extension/session) — backend-only. */
  protected readonly footerProvider = new DefaultFooterDataProvider();

  /** map id -> thinking để getTranscript() dựng lại đúng khối. */
  protected thinkingById = new Map<string, string>();

  /** Bộ đếm tăng đơn điệu: id phải duy nhất ngay cả trong cùng millisecond
   * (trùng key = React omit child = tin nhắn mất tích trên màn hình). */
  protected msgSeq = 0;

  protected lastSigintTime = 0;

  protected lastEscapeTime = 0;

  /** Phạm vi danh sách phiên (backend giữ trạng thái — UI không lọc cwd). */
  protected sessionScope: SessionScope = 'current';

  /** Lần đọc danh sách phiên gần nhất có lỗi không (tránh mở overlay rỗng). */
  protected lastSessionListFailed = false;

  protected toolsExpanded = false;

  protected bashMode = false;

  protected compactionQueue: Array<{ text: string; mode: 'steer' | 'followUp' }> = [];

  /**
   * Báo cáo trạng thái lên terminal qua OSC 7501 (pi-mono ProgramStatusReporter).
   * Terminal không hỗ trợ thì ghi bị bỏ qua, không ảnh hưởng luồng chính.
   */
  protected readonly programStatus = new ProgramStatusReporter(
    () => this.terminal,
    () => (this.runtime.sessionManager as { getSessionName?: () => string | undefined } | undefined)?.getSessionName?.(),
  );

  /** Terminal mà app (Ink/HTTP) gắn vào; mặc định là no-op fallback. */
  protected terminal: ControllerTerminal = fallbackTerminal;

  /** Mermaid markdown transformer (pi-mono style). */
  protected readonly mermaidMarkdownTransformer: MarkdownTransformer = createMermaidMarkdownTransformer({
    getMode: () => (this.runtime.session?.settingsManager?.getMermaidRenderingMode?.() ?? 'off'),
    theme: {
      border: currentTheme(this.themeProvider).fg('border', '│'),
      text: currentTheme(this.themeProvider).fg('text', 'text'),
      edge: currentTheme(this.themeProvider).fg('accent', 'edge'),
      title: currentTheme(this.themeProvider).bold(currentTheme(this.themeProvider).fg('mdHeading', 'title')),
    },
  });

  protected getEditorCursor?: () => number;

  /** Hook cho view: tạm dừng / tiếp tục đường vào terminal (Ctrl+Z). */
  onSuspend?: () => void;

  onResume?: () => void;

  /** Hook cho view: đặt/chèn text ô nhập, đọc vị trí con trỏ. */
  onEditorSetText?: (text: string) => void;

  onEditorInsert?: (text: string) => void;

  /** Ô nhập đang ở chế độ bash (dòng bắt đầu bằng "!"). */
  onBashModeChange?: (bash: boolean) => void;

  /** Hàng đợi đổi → view cập nhật dock. */
  onQueueChange?: (queue: { steering: string[]; followUp: string[] }) => void;

  /** Tool expansion state changed (Ctrl+T). */
  onToolsExpandedChange?: (expanded: boolean) => void;

  /** Thinking block visibility state changed. */
  onThinkingBlockChange?: (hidden: boolean) => void;

  constructor(deps: ControllerStatePartDeps) {
    this.env = deps.env;
    this.fs = deps.fs;
    this.platform = deps.platform;
    this.themeApplier = deps.themeApplier;
    this.themeProvider = deps.themeProvider;
  }

  /**
   * Nạp thông tin git cho footer. Backend đọc git (spawnSync) — Web UI không
   * cần và không được đụng Node trực tiếp.
   */
  protected initFooterData(): void {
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

  getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  getStatus(): RuntimeStatus {
    const next: RuntimeStatus = { ...this.status };
    const cached = this.statusCache;
    // Cùng nội dung → trả về cùng tham chiếu: App.setStatus() bail-out,
    // không re-render mỗi 50ms tick khi không có gì thay đổi.
    if (!cached || statusChanged(cached, next)) {
      this.statusCache = next;
      return next;
    }
    return cached;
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
  protected buildTranscriptItem(message: ChatMessage, index: number): TranscriptItem | null {
    const key = String(index);
    const cached = this.transcriptItemCache.get(key);
    if (cached && cached.id === message.id && !this.dirtyMessageIds.has(message.id)) return cached;
    const item = buildFreshTranscriptItem(message, index, this.thinkingById);
    if (!item) {
      this.transcriptItemCache.delete(key);
      this.dirtyMessageIds.delete(message.id);
      return null;
    }
    this.transcriptItemCache.set(key, item);
    this.dirtyMessageIds.delete(message.id);
    return item;
  }

  protected addToast(message: string, type: ToastItem['type'] = 'info'): void {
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
    }, toast.duration || TOAST_DEFAULT_DURATION_MS);
  }

  /** Copy text ra clipboard, báo kết quả (pi-mono handleCopyCommand). */
  protected async copyText(text: string, okMessage: string): Promise<void> {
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

  protected setModal(modal: ModalState): void {
    this.modal = modal;
    this.onModalCallback?.(this.modal);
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
  protected buildSettingRows(): SettingRow[] {
    return buildAllSettingRows(this.runtime.settings);
  }

  /** Registry mô hình (qua services hoặc runtime — tương thích cả 2 shape). */
  protected authRegistry(): any {
    return (this.runtime.services?.modelRegistry) ?? (this.runtime as any).modelRegistry;
  }

  dispose(): void {
    const unsub = this._unsub as (() => void) | undefined;
    if (typeof unsub === 'function') {
      unsub();
    }
    this._unsub = undefined;
  }

  /** Thoát an toàn: nhờ chủ app dừng terminal rồi mới exit.
   *
   * pi-mono dùng shutdownHandler của session thay vì thoát trần, để
   * terminal được khôi phục (raw mode tắt, con trỏ hiện lại) trước khi tiến
   * trình kết thúc. Nếu không có ai đăng ký (ví dụ test), dispose rồi exit.
   */
  protected async shutdown(): Promise<void> {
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

  /**
   * Gắn terminal thật để báo cáo trạng thái OSC 7501 hoạt động.
   * View (interactive-app) gọi một lần sau khi khởi tạo Terminal.
   *
   * Iteration 132 slice 7b: move verbatim từ Base — đặt cạnh field `terminal`
   * + `programStatus` mà nó mutate (cùng class cha, `this.X` giữ nguyên).
   */
  setTerminal(terminal: ControllerTerminal): void {
    this.terminal = terminal ?? fallbackTerminal;
    try {
      this.programStatus.report();
    } catch {
      // best-effort
    }
  }
}
