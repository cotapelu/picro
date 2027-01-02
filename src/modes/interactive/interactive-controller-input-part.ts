// SPDX-License-Identifier: Apache-2.0

/**
 * InteractiveControllerInputPart — keyboard/input handling, queue access and
 * UI callback registration, extracted from interactive-controller-base.ts
 * (iteration 131 slice 3 — God Object split, base-class pattern iter 128/130:
 * InteractiveControllerBase extends InteractiveControllerInputPart extends
 * InteractiveControllerStatePart).
 *
 * Bodies verbatim — inheritance means `this.X` keeps working (fields/methods
 * on StatePart), so NO deps-bag conversion is needed (unlike the flat-module
 * slices). handleEscape + queueFollowUp deliberately stay in Base: they call
 * runCommand / sendMessage which remain Base-only until slices 4-5.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
// no-empty-function: ignoreSigint + fallback handlers là no-op CỐ Ý (verbatim
// từ base — khớp interface / bỏ qua sự kiện có chủ đích).
/* eslint-disable no-empty-function */

import type { ExternalEditorResult } from "./utils/platform.js";
import type { OverlayRequest, IndicatorState } from "./types.js";
// Type-only imports (erased at runtime — no value cycle): these types are
// defined+exported by interactive-controller-base.ts.
import type { ChatMessage, RuntimeStatus, ToastItem, ModalState } from "./interactive-controller-base.js";
import { InteractiveControllerStatePart } from "./interactive-controller-state-part.js";
import { refreshStatusFromSession } from "./interactive-status.js";
import { loadTranscriptFromSession } from "./interactive-transcript-ops.js";

const CTRL_C_DOUBLE_TAP_MS = 500;

const KEEP_ALIVE_INTERVAL_MS = 2 ** 30;


/** Bao quanh tham số shell nếu cần (dùng khi dán đường dẫn ở bash mode). */
function quoteShellArg(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export class InteractiveControllerInputPart extends InteractiveControllerStatePart {
  /**
   * Phiên đang stream?
   *
   * Runtime bọc session; có runtime chỉ để `isStreaming` trên session nên đọc cả
   * hai để cả app thật lẫn test/runtime tối giản đều đúng.
   */
  protected isStreaming(): boolean {
    const runtimeStreaming = (this.runtime as { isStreaming?: boolean }).isStreaming;
    if (typeof runtimeStreaming === 'boolean') return runtimeStreaming;
    return Boolean((this.runtime.session as { isStreaming?: boolean })?.isStreaming);
  }

  /** Ctrl+C: lần đầu xóa ô nhập, hai lần trong 500ms thì thoát. */
  handleCtrlC(): void {
    const now = Date.now();
    if (this.isStreaming()) {
      // Đang stream: huỷ agent (giống Esc) thay vì chỉ xóa ô nhập.
      const restored = this.restoreQueue();
      (this.runtime as any).abort?.();
      if (restored > 0) this.addToast(`Đã huỷ agent, khôi phục ${restored} tin nhắn về ô nhập`, 'info');
      return;
    }
    if (now - this.lastSigintTime < CTRL_C_DOUBLE_TAP_MS) {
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
    const keepAlive = setInterval(() => {}, KEEP_ALIVE_INTERVAL_MS);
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

  /** Ctrl+G: mở editor ngoài với nội dung ô nhập. */
  async openExternalEditor(): Promise<void> {
    const command =
      this.env.get('PICRO_EDITOR') ?? this.env.get('VISUAL') ?? this.env.get('EDITOR') ?? 'vi';
    try {
      const result = await this.platform.openExternalEditor(this.getEditorText(), { command });
      this.handleExternalEditorResult(result);
    } catch (error) {
      this.addToast(`Không mở được editor ngoài: ${(error as Error)?.message ?? 'lỗi'}`, 'error');
    }
  }

  /** Xử lý kết quả mở editor ngoài (tách khỏi openExternalEditor để giảm complexity). */
  private handleExternalEditorResult(result: ExternalEditorResult): void {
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
      refreshStatusFromSession(this._statusDeps);
      this.announceModelCycle(result);
    } catch (error: any) {
      this.addToast(error?.message || 'Không đổi được mô hình', 'error');
    }
  }

  /** Báo thông báo đổi model (tách khỏi cycleModel để giảm complexity). */
  private announceModelCycle(result: any): void {
    const model = result.model ?? {};
    const name = model.name || model.id || 'model';
    const thinking =
      model.reasoning && result.thinkingLevel && result.thinkingLevel !== 'off'
        ? ` (thinking: ${result.thinkingLevel})`
        : '';
    this.addToast(`Đã đổi sang ${name}${thinking}`, 'success');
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
    refreshStatusFromSession(this._statusDeps);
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
    refreshStatusFromSession(this._statusDeps);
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
    loadTranscriptFromSession(this._transcriptDeps);
    refreshStatusFromSession(this._statusDeps);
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
   *
   * Iteration 132 slice 7b: move verbatim từ Base (protected thay private —
   * Base vẫn gọi this.applyTheme qua inheritance, không đổi API bên ngoài).
   */
  protected async applyTheme(themeName: string): Promise<void> {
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
}
