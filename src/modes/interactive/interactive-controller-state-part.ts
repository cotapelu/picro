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
import type { ControllerTerminal, ThemeLike, IndicatorState, SessionScope, TranscriptItem, OverlayRequest } from './types.js';
// Type-only import (erased at runtime — no value cycle): ChatMessage/RuntimeStatus/
// ModalState/ToastItem are defined+exported by interactive-controller-base.ts.
import type { ChatMessage, RuntimeStatus, ModalState, ToastItem } from './interactive-controller-base.js';
import { DefaultFooterDataProvider } from '../../runtime/footer-data-provider.js';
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

export interface ControllerStatePartDeps {
  env: EnvReader;
  fs: FileSystemAdapter;
  platform: PlatformAdapter;
  themeApplier?: (name: string) => void | Promise<void>;
  themeProvider?: () => ThemeLike | undefined;
}

export class InteractiveControllerStatePart {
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
}
