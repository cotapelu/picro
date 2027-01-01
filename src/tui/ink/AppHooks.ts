// AppHooks - state + handlers của App (tách từ App.tsx, Iteration 104).
// useAppState ghép các hook nhỏ thành AppStateBundle cho AppView; hành vi
// giữ nguyên: sync effects, refresh, throttle bindings, search derived.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { FooterData } from "../../modes/interactive/types.js";
import type { InteractiveControllerLike, IndicatorState } from "./controller-bridge.js";
import { searchCorpus, buildCorpus } from "./components/AltScreenSearch.js";
import type { TranscriptItem } from "./components/Transcript.js";
import {
  type AppStateBundle,
  type AppStatus,
  type ControllerBindingsContext,
  type EditorHandle,
  type QueueState,
  type SearchState,
  type ToastItem,
  BANNER_ITEM,
  NO_MARKDOWN_TRANSFORMERS,
  dispatchAppAction,
  splitTranscript,
  useControllerBindings,
} from "./AppBindings.js";
import type { OverlayKind } from "./AppOverlays.js";

/** toolsExpanded + hideThinkingBlock: sync từ controller qua hook onXChange. */
function useControllerSyncState(controller: InteractiveControllerLike) {
  const [toolsExpanded, setToolsExpanded] = useState(() => controller.getToolsExpanded?.() ?? false);

  // Sync toolsExpanded from controller
  useEffect(() => {
    controller.onToolsExpandedChange = (expanded: boolean) => setToolsExpanded(expanded);
    return () => { controller.onToolsExpandedChange = undefined; };
  }, [controller]);

  const [hideThinkingBlock, setHideThinkingBlock] = useState(() => controller.getThinkingBlockHidden?.() ?? false);

  // Sync hideThinkingBlock from controller
  useEffect(() => {
    controller.onThinkingBlockChange = (hidden: boolean) => setHideThinkingBlock(hidden);
    return () => { controller.onThinkingBlockChange = undefined; };
  }, [controller]);

  return { toolsExpanded, setToolsExpanded, hideThinkingBlock, setHideThinkingBlock };
}

/** Toàn bộ view state (controller → React) + refresh. */
function useAppViewState(controller: InteractiveControllerLike, runtime: AgentSessionRuntimeInterface) {
  const [toasts, setToasts] = useState<ToastItem[]>(() => controller.getToasts());
  const [indicator, setIndicator] = useState<IndicatorState>({ kind: "none" });
  const [overlay, setOverlay] = useState<OverlayKind>("none");
  const [overlayProps, setOverlayProps] = useState<Record<string, unknown>>({});
  /** Tìm kiếm trong transcript (Ctrl+Shift+F), kiểu alt-screen search của pi-mono. */
  const [search, setSearch] = useState<SearchState>({ query: "", active: false });
  /** Chỉ số kết quả đang chọn (-1 = chưa chọn). */
  const [searchIndex, setSearchIndex] = useState(-1);
  /** Ô nhập đang ở chế độ bash ("!" đầu dòng) → viền đổi màu (pi-mono). */
  const [bashMode, setBashMode] = useState(false);
  const [queue, setQueue] = useState<QueueState>(() =>
    controller.getQueue ? controller.getQueue() : { steering: [], followUp: [] },
  );
  /** Nhánh git của thư mục làm việc (dòng 1 của footer). */
  const [gitBranch, setGitBranch] = useState<string | undefined>(undefined);
  /** Dữ liệu footer từ backend qua contract (git, extension, session, custom). */
  const [footerData, setFooterData] = useState<FooterData>(
    () => controller.getFooterData?.() ?? { extensions: [], custom: {} },
  );
  const [cwd, setCwd] = useState<string>(runtime.cwd || ".");
  const [transcript, setTranscript] = useState<TranscriptItem[]>(() => controller.getTranscript());
  const [status, setStatus] = useState<AppStatus>(() => controller.getStatus());
  /**
   * Chiều cao thực tế của ô nhập (Editor báo lên). CHROME_LINES chỉ tính editor
   * 1 dòng; khi người dùng gõ nhiều dòng hoặc popup autocomplete mở ra, dock
   * cao hơn → nếu không trừ đi, transcript slice giữ quá nhiều dòng → frame
   * cao hơn terminal → Ink bị terminal scroll (fragment kẹt, giãn cách).
   */
  const [editorLines, setEditorLines] = useState(1);
  const editorRef = useRef<EditorHandle | null>(null);

  /** Đọc lại transcript + status từ controller. */
  const refresh = useCallback(() => {
    setTranscript(controller.getTranscript());
    setStatus(controller.getStatus());
    if (controller.getQueue) setQueue(controller.getQueue());
  }, [controller]);

  return {
    toasts, setToasts, indicator, setIndicator, overlay, setOverlay, overlayProps, setOverlayProps,
    search, setSearch, searchIndex, setSearchIndex, bashMode, setBashMode, queue, setQueue,
    gitBranch, setGitBranch, footerData, setFooterData, cwd, setCwd, transcript, status, setStatus,
    editorLines, setEditorLines, editorRef, refresh,
  };
}

/**
 * Các dòng văn bản thuần của transcript để tìm kiếm + kết quả truy vấn hiện tại.
 * Làm phẳng mọi loại item thành text; AltScreenSearch dựng corpus + match.
 */
function useTranscriptSearch(transcript: TranscriptItem[], query: string) {
  const searchableLines = useMemo(() => {
    const lines: string[] = [];
    for (const item of transcript) {
      const parts: string[] = [];
      if (item.text) parts.push(item.text);
      if (item.thinking) parts.push(item.thinking);
      if (item.summary) parts.push(item.summary);
      if (item.label) parts.push(item.label);
      if (item.toolName) parts.push(item.toolName);
      if (item.command) parts.push(item.command);
      if (item.output) parts.push(item.output);
      const toolText = item.toolResult?.content
        ?.filter((c) => c.type === "text" && c.text)
        .map((c) => c.text)
        .join("\n");
      if (toolText) parts.push(toolText);
      const text = parts.filter(Boolean).join("\n");
      for (const line of text.split("\n")) lines.push(line);
    }
    return lines;
  }, [transcript]);

  /** Tổng số kết quả của truy vấn hiện tại (cho nhãn "i/n"). */
  const searchMatches = useMemo(() => {
    if (!query.trim()) return [];
    return searchCorpus(buildCorpus(searchableLines), query);
  }, [query, searchableLines]);
  // Derived data: số kết quả tính TRỰC TIẾP (không state + useEffect).
  const searchCount = searchMatches.length;
  // Ref song hành: handler useInput của Editor giữ closure CŨ (bằng chứng:
  // onSearchSubmit từng chạy với count=0 đã stale → Enter không nhảy kết quả).
  // Mọi state đọc trong handler phím phải đi qua ref.
  const searchCountRef = useRef(0);
  searchCountRef.current = searchCount;

  return { searchableLines, searchCount, searchCountRef };
}

/** Handlers gửi tin / xếp hàng / action phím / tìm kiếm. */
function useAppHandlers(
  controller: InteractiveControllerLike,
  refresh: () => void,
  setQueue: React.Dispatch<React.SetStateAction<QueueState>>,
  setSearch: React.Dispatch<React.SetStateAction<SearchState>>,
  setSearchIndex: React.Dispatch<React.SetStateAction<number>>,
  searchCountRef: React.MutableRefObject<number>,
) {
  const handleSubmit = useCallback(
    (text: string) => {
      void controller.sendMessage(text);
      setQueue({ steering: [], followUp: [] });
    },
    [controller, setQueue],
  );

  /**
   * Alt/Shift+Enter: xếp hàng thay vì gửi ngay.
   *
   * Gọi qua `controller.queueFollowUp(text)`: tách method ra biến cục bộ làm mất
   * `this` (strict mode của ESM) và mọi lần nhấn đều ném TypeError.
   */
  const handleQueue = useCallback(
    (text: string) => {
      if (!controller.queueFollowUp) return;
      void controller.queueFollowUp(text).then(() => refresh());
    },
    [controller, refresh],
  );

  /** Hành động ứng dụng theo phím (pi-mono onAction("app.*")). */
  const handleAppAction = useCallback(
    (action: string) => {
      dispatchAppAction(action, controller, setSearch, setSearchIndex);
      refresh();
    },
    [controller, refresh, setSearch, setSearchIndex],
  );

  return { handleSubmit, handleQueue, handleAppAction, ...useSearchHandlers(setSearch, setSearchIndex, searchCountRef) };
}

/** Handlers tìm kiếm transcript (thay đổi truy vấn / nhảy kết quả / hủy). */
function useSearchHandlers(
  setSearch: React.Dispatch<React.SetStateAction<SearchState>>,
  setSearchIndex: React.Dispatch<React.SetStateAction<number>>,
  searchCountRef: React.MutableRefObject<number>,
) {
  /**
   * Cập nhật truy vấn tìm kiếm. Được gọi từ hộp tìm kiếm; mỗi lần gõ reset
   * chỉ số về -1 để không nhảy loạn giữa các kết quả.
   */
  const handleSearchChange = useCallback((query: string) => {
    setSearch((prev) => ({ ...prev, query }));
    setSearchIndex(-1);
  }, [setSearch, setSearchIndex]);

  const handleSearchSubmit = useCallback(() => {
    setSearchIndex((i) => {
      const count = searchCountRef.current;
      if (count === 0) return i;
      return i + 1 < count ? i + 1 : i;
    });
  }, [setSearchIndex, searchCountRef]);

  const handleSearchCancel = useCallback(
    () => setSearch({ query: "", active: false }),
    [setSearch],
  );

  return { handleSearchChange, handleSearchSubmit, handleSearchCancel };
}

/** Ghép toàn bộ: state + sync + search + handlers + controller bindings + memo. */
export function useAppState(
  controller: InteractiveControllerLike,
  runtime: AgentSessionRuntimeInterface,
  initialMessages?: string[],
): AppStateBundle {
  const sync = useControllerSyncState(controller);
  const view = useAppViewState(controller, runtime);
  const searchCalc = useTranscriptSearch(view.transcript, view.search.query);
  const handlers = useAppHandlers(
    controller, view.refresh, view.setQueue, view.setSearch, view.setSearchIndex, searchCalc.searchCountRef,
  );

  const bindingsCtx = buildBindingsContext(view, runtime, initialMessages);
  useControllerBindings(controller, bindingsCtx);

  const { committed, live } = useMemo(() => splitTranscript(view.transcript), [view.transcript]);

  /** Mảng Static: banner một lần + lịch sử đã xong. Reference ổn định khi
   * committed không đổi để Static không re-render thừa. */
  const staticItems = useMemo(
    () => (committed.length === 0 ? [BANNER_ITEM] : [BANNER_ITEM, ...committed]),
    [committed],
  );

  const closeOverlay = useCallback(() => view.setOverlay("none"), [view.setOverlay]);

  return {
    controller,
    toasts: view.toasts, indicator: view.indicator, overlay: view.overlay, overlayProps: view.overlayProps,
    toolsExpanded: sync.toolsExpanded, hideThinkingBlock: sync.hideThinkingBlock,
    search: view.search, searchIndex: view.searchIndex,
    searchCountRef: searchCalc.searchCountRef, searchCount: searchCalc.searchCount,
    bashMode: view.bashMode, queue: view.queue, gitBranch: view.gitBranch, footerData: view.footerData, cwd: view.cwd,
    transcript: view.transcript, status: view.status,
    editorLines: view.editorLines, setEditorLines: view.setEditorLines,
    editorRef: view.editorRef, refresh: view.refresh,
    staticItems, live, searchableLines: searchCalc.searchableLines,
    markdownTransformers: controller.getMarkdownTransformers?.() ?? NO_MARKDOWN_TRANSFORMERS,
    ...handlers, closeOverlay,
    setSearchIndex: view.setSearchIndex, setSearch: view.setSearch,
  };
}

function buildBindingsContext(
  view: ReturnType<typeof useAppViewState>,
  runtime: AgentSessionRuntimeInterface,
  initialMessages: string[] | undefined,
): ControllerBindingsContext & { runtimeCwd: string; initialMessages?: string[] } {
  return { ...view, runtimeCwd: runtime.cwd || ".", initialMessages };
}