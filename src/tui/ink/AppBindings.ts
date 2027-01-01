// AppBindings - cầu nối controller → view state (tách từ App.tsx, Iteration 104).
// Toast/action/overlay registrations + useControllerBindings hook. Hành vi giữ
// nguyên từng dòng so với effect cũ (throttle 100ms, editor callbacks, footer
// unsubscribe, initial messages).
/* eslint-disable complexity */

import React, { useEffect } from "react";
import type { FooterData } from "../../modes/interactive/types.js";
import type { InteractiveControllerLike, IndicatorState } from "./controller-bridge.js";
import type { OverlayKind } from "./AppOverlays.js";
import type { TranscriptItem } from "./components/Transcript.js";
import type { MarkdownTransformer } from "../../modes/interactive/renderers/markdown-transform.js";

export interface ToastItem {
  id: string;
  message: string;
  type: "info" | "success" | "error" | "warning";
  duration?: number;
  createdAt: number;
}

export type AppStatus = ReturnType<InteractiveControllerLike["getStatus"]>;

export interface SearchState {
  query: string;
  active: boolean;
}

export interface QueueState {
  steering: string[];
  followUp: string[];
}

/** Handle của Editor (MessageInput ref) — App đọc/ghi qua editorRef. */
export interface EditorHandle {
  getText(): string;
  setText(text: string): void;
  insert(text: string): void;
  getCursor(): number;
  addToHistory(text: string): void;
}

export function updateToasts(prev: ToastItem[], toast: ToastItem, removed: boolean): ToastItem[] {
  if (removed) {
    return prev.filter((t) => t.id !== toast.id);
  }
  return [...prev.filter((t) => t.id !== toast.id), toast];
}

/** Mở/tắt trạng thái tìm kiếm transcript (Ctrl+Shift+F). */
export function toggleTranscriptSearch(
  setSearch: React.Dispatch<React.SetStateAction<SearchState>>,
  setSearchIndex: React.Dispatch<React.SetStateAction<number>>,
) {
  setSearch((prev) =>
    prev.active ? { query: "", active: false } : { query: "", active: true },
  );
  setSearchIndex(-1);
}

/**
 * Đọc clipboard để dán (Ctrl+V).
 *
 * Trả về { files, text }: file paths khi clipboard chứa danh sách tệp (mỗi
 * dòng một đường dẫn tồn tại), ngược lại là text. Mọi lỗi đều im lặng để một
 * máy không có clipboard helper không làm hỏng luồng gõ phím.
 */
export async function readClipboardForPaste(controller: InteractiveControllerLike): Promise<void> {
  let text: string;
  try {
    const { readClipboardText } = await import("../../utils/clipboard.js");
    text = (await readClipboardText()) ?? "";
  } catch {
    return; // Không đọc được clipboard: bỏ qua như pi-mono (silent).
  }
  if (!text) return;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const lookLikePaths =
    lines.length > 0 && lines.every((line) => !/\s/.test(line) && (line.startsWith("/") || line.startsWith("./") || line.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(line)));
  const files = lookLikePaths ? lines : [];
  controller.pasteFromClipboard?.(files, lookLikePaths ? "" : text);
}

/**
 * Hành động ứng dụng theo phím (pi-mono onAction("app.*")).
 *
 * Ctrl+C/D/Z/Esc trước đây chết vì controller không có phương thức này và
 * Ink lại tự exit ở Ctrl+C; Ctrl+G/Ctrl+V/Ctrl+P/N chưa từng được gắn.
 */
export function dispatchAppAction(
  action: string,
  controller: InteractiveControllerLike,
  setSearch: React.Dispatch<React.SetStateAction<SearchState>>,
  setSearchIndex: React.Dispatch<React.SetStateAction<number>>,
): void {
  switch (action) {
    case "clear": controller.handleCtrlC?.(); break;
    case "exit": controller.handleCtrlD?.(); break;
    case "suspend": controller.handleCtrlZ?.(); break;
    case "escape": controller.handleEscape?.(); break;
    case "externalEditor":
      void controller.openExternalEditor?.();
      break;
    case "clipboardPaste":
      void readClipboardForPaste(controller);
      break;
    case "modelCycleForward":
      void controller.cycleModel?.("forward");
      break;
    case "modelCycleBackward":
      void controller.cycleModel?.("backward");
      break;
    case "dequeue": controller.restoreQueue?.(); break;
    case "copyMessage": void controller.runCommand?.("copy"); break;
    case "toggleThinkingBlock": controller.toggleThinkingBlock?.(); break;
    case "thinkingCycleForward": controller.cycleThinkingLevel?.('forward'); break;
    case "thinkingCycleBackward": controller.cycleThinkingLevel?.('backward'); break;
    case "transcriptSearch":
      // Ctrl+Shift+F: mở/tắt tìm kiếm transcript.
      toggleTranscriptSearch(setSearch, setSearchIndex);
      break;
    default:
      break;
  }
}

/** Context setter mà các registration helper dùng để cập nhật view state. */
export interface ControllerBindingsContext {
  refresh: () => void;
  setStatus: (next: AppStatus) => void;
  setIndicator: (next: IndicatorState) => void;
  setQueue: (next: QueueState) => void;
  setBashMode: (bash: boolean) => void;
  setToasts: React.Dispatch<React.SetStateAction<ToastItem[]>>;
  setOverlay: (kind: OverlayKind) => void;
  setOverlayProps: (props: Record<string, unknown>) => void;
  setGitBranch: (branch: string | undefined) => void;
  setFooterData: (data: FooterData) => void;
  setCwd: (cwd: string) => void;
  editorRef: React.RefObject<EditorHandle | null>;
}

/** Stream/status/indicator/queue/bash-mode/suspend/resume bindings + throttle 10fps. */
export function registerStreamBindings(
  controller: InteractiveControllerLike,
  ctx: ControllerBindingsContext,
): void {
  // Throttle refresh during streaming to ~10fps (100ms) to prevent choppy re-renders
  let refreshScheduled = false;
  let lastRefresh = 0;
  const THROTTLE_MS = 100;

  const throttledRefresh = () => {
    const now = Date.now();
    if (now - lastRefresh >= THROTTLE_MS) {
      lastRefresh = now;
      ctx.refresh();
    } else if (!refreshScheduled) {
      refreshScheduled = true;
      setTimeout(() => {
        refreshScheduled = false;
        throttledRefresh();
      }, THROTTLE_MS - (now - lastRefresh));
    }
  };

  controller.onMessage((_messages) => {
    throttledRefresh();
  });
  controller.onStatusChange((next) => ctx.setStatus(next));
  controller.onIndicator((next) => ctx.setIndicator(next));
  // Hàng đợi (steering/follow-up) thay đổi → cập nhật dock. Controller giữ
  // các hook này dạng thuộc tính nên view GÁN vào (không phải gọi hàm đăng ký).
  controller.onQueueChange = (next) => ctx.setQueue(next);
  controller.onBashModeChange = (bash) => ctx.setBashMode(bash);
  controller.onSuspend = () => ctx.setBashMode(false);
  controller.onResume = () => ctx.refresh();
}

/** Editor callbacks (backend gọi ngược view qua contract) + setCwd ban đầu. */
export function registerEditorBindings(
  controller: InteractiveControllerLike,
  ctx: ControllerBindingsContext,
  runtimeCwd: string,
): void {
  controller.onEditorCallbacks?.({
    clear: () => ctx.editorRef.current?.setText(""),
    read: () => ctx.editorRef.current?.getText() ?? "",
    setText: (text: string) => ctx.editorRef.current?.setText(text),
    insert: (text: string) => ctx.editorRef.current?.insert(text),
    cursor: () => ctx.editorRef.current?.getCursor() ?? 0,
  });
  ctx.setCwd(runtimeCwd);
}

/** Toast + overlay request/close bindings (refresh sau mỗi lần đổi overlay). */
export function registerToastAndOverlayBindings(
  controller: InteractiveControllerLike,
  ctx: ControllerBindingsContext,
): void {
  // Đăng ký callback toast từ controller
  controller.onToast((toast, removed) => {
    ctx.setToasts((prev) => updateToasts(prev, toast, removed ?? false));
  });
  controller.onOverlayRequest((request) => {
    ctx.setOverlay(request.kind);
    ctx.setOverlayProps(request.props ?? {});
    ctx.refresh();
  });
  controller.onOverlayClose(() => {
    ctx.setOverlay("none");
    ctx.refresh();
  });
}

/**
 * Gửi tin nhắn ban đầu (từ CLI @file / prompt / messages) sau khi TUI đã mount.
 * Điều này cho phép controller hiển thị overlay model/login nếu thiếu,
 * thay vì lỗi lặng trước khi UI hiển thị.
 */
export function sendInitialMessages(
  controller: InteractiveControllerLike,
  initialMessages: string[] | undefined,
): void {
  if (!initialMessages?.length) return;
  for (const msg of initialMessages) {
    void controller.sendMessage(msg);
  }
}

/** Footer data do BACKEND sinh (contract) — UI chỉ subscribe; trả unsubscribe. */
export function registerFooterBinding(
  controller: InteractiveControllerLike,
  ctx: ControllerBindingsContext,
): (() => void) | undefined {
  return controller.onFooterDataChange?.((data) => {
    ctx.setGitBranch(data.git?.branch);
    ctx.setFooterData(data);
  });
}

/** Effect đăng ký toàn bộ bindings của controller (một lần theo controller). */
export function useControllerBindings(
  controller: InteractiveControllerLike,
  ctx: ControllerBindingsContext & { runtimeCwd: string; initialMessages?: string[] },
): void {
  useEffect(() => {
    registerStreamBindings(controller, ctx);
    registerEditorBindings(controller, ctx, ctx.runtimeCwd);
    registerToastAndOverlayBindings(controller, ctx);
    sendInitialMessages(controller, ctx.initialMessages);
    const unsubscribeFooter = registerFooterBinding(controller, ctx);
    return unsubscribeFooter;
  }, [controller]);
}
/** Mảng rỗng ổn định: truyền `?? []` inline tạo reference mới mỗi render →
 * markdownTransformers đổi identity → AssistantMessage parse lại markdown mỗi frame. */
export const NO_MARKDOWN_TRANSFORMERS: readonly MarkdownTransformer[] = [];

/**
 * Marker banner one-shot: phần tử ĐẦU TIÊN của mảng committed để Header được
 * ghi vào scrollback MỘT LẦN cùng phiên. Trước đây Header nằm trong live
 * region → mỗi lần commit tin nhắn, Ink xóa/vẽ lại live region khi terminal
 * scroll để lại một bản "ghost" của Header trong scrollback — người dùng thấy
 * "câu mào đầu in đi in lại" suốt transcript.
 */
export const BANNER_ITEM: TranscriptItem = Object.freeze({ id: "__banner__", kind: "system", index: -1, text: "" });

/**
 * Chia transcript thành phần đã hoàn tất (Static, vẽ một lần) và phần đang
 * thay đổi (live region). Quét thuận từ đầu: item mutable ĐẦU TIÊN đánh dấu
 * ranh giới; mọi item mutable (kể cả giữa danh sách) luôn nằm trong live region.
 */
export function splitTranscript(items: TranscriptItem[]): { committed: TranscriptItem[]; live: TranscriptItem[] } {
  // QUÉT THUẬNC từ đầu: item mutable ĐẦU TIÊN đánh dấu ranh giới. Bản quét
  // ngược dừng ở item bất biến cuối danh sách nên khi tin nhắn user chen vào
  // giữa lúc tool đang chạy (queue/steering), dòng tool không còn ở đuôi →
  // bị commit nhầm trạng thái "đang chạy" → Static vẽ một lần rồi đóng băng,
  // MẤT VĨNH VIỄN kết quả khi tool xong. Quét thuận đảm bảo:
  //   - committed = tiền tố hoàn toàn bất biến (an toàn cho Static append-only)
  //   - mọi item mutable (kể cả giữa danh sách) luôn nằm trong live region
  //   - ranh giới chỉ tiến về trước trong một lượt (item mutable không hồi quy)
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it === undefined) break;
    const mutable =
      (it.kind === "assistant" && !it.stopReason) ||
      (it.kind === "tool" && it.toolPartial) ||
      (it.kind === "bash" && it.running === true);
    if (mutable) return { committed: items.slice(0, i), live: items.slice(i) };
  }
  return { committed: items, live: [] };
}

/** Toàn bộ state + handlers + memo cho AppView (useAppState trả về). */
export interface AppStateBundle {
  controller: InteractiveControllerLike;
  toasts: ToastItem[];
  indicator: IndicatorState;
  overlay: OverlayKind;
  overlayProps: Record<string, unknown>;
  toolsExpanded: boolean;
  hideThinkingBlock: boolean;
  search: SearchState;
  searchIndex: number;
  searchCountRef: React.MutableRefObject<number>;
  searchCount: number;
  bashMode: boolean;
  queue: QueueState;
  gitBranch: string | undefined;
  footerData: FooterData;
  cwd: string;
  transcript: TranscriptItem[];
  status: AppStatus;
  editorLines: number;
  setEditorLines: React.Dispatch<React.SetStateAction<number>>;
  editorRef: React.RefObject<EditorHandle | null>;
  refresh: () => void;
  staticItems: TranscriptItem[];
  live: TranscriptItem[];
  searchableLines: string[];
  markdownTransformers: readonly MarkdownTransformer[];
  handleSubmit: (text: string) => void;
  handleQueue: (text: string) => void;
  handleAppAction: (action: string) => void;
  handleSearchChange: (query: string) => void;
  handleSearchSubmit: () => void;
  handleSearchCancel: () => void;
  closeOverlay: () => void;
  setSearchIndex: React.Dispatch<React.SetStateAction<number>>;
  setSearch: React.Dispatch<React.SetStateAction<SearchState>>;
}
