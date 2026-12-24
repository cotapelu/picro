// App - giao diện gốc của chế độ tương tác (tầng view)
/* eslint-disable no-control-regex */
// Bắt chước nguyên tắc pi-mono InteractiveMode + ChatViewport:
//   - Header cố định đầu màn hình
//   - Transcript chiếm toàn bộ không gian còn lại (grow 1, shrink 1, minSize 1)
//   - Dock nhập liệu cố định đáy (shrink 1, minSize 3 cho editor)
//   - Overlay (selector/dialog) thay cho ô nhập — editor bị thay bằng selector
//     đang mở, đúng như showSelector() của pi-mono
//   - Trạng thái (working/compaction/retry) nằm trong dock, ngay trên editor
//   - Cuộn transcript theo DÒNG HIỂN THỊ (không theo số tin nhắn), có follow-end
//   - Tool output mở rộng/thu gọn bằng Ctrl+T (như pi-mono setToolsExpanded)
// Port sang Ink TSX, khong copy code truc iep.
/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, max-nested-callbacks, no-magic-numbers, @typescript-eslint/no-unused-vars, @typescript-eslint/no-misused-promises, @typescript-eslint/unbound-method, @typescript-eslint/no-base-to-string, @typescript-eslint/no-explicit-any */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Static, Text, useWindowSize } from "ink";
import type { FooterData } from "../../modes/interactive/types.js";
import { getTheme, fg } from "./theme/index.js";
import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { InteractiveControllerLike, IndicatorState } from "./controller-bridge.js";
import { ChatViewport } from "./components/ChatViewport.js";
import { Header } from "./components/Header.js";
import { MessageInput } from "./components/MessageInput.js";
import { StatusBar } from "./components/StatusBar.js";
import { Toast } from "./components/Toast.js";
import { Modal } from "./components/Modal.js";
import { StatusIndicator } from "./components/StatusIndicator.js";
import { ModelSelector, type ModelItem } from "./components/ModelSelector.js";
import { SessionSelector, type SessionInfo } from "./components/SessionSelector.js";
import { SettingsSelector, type SettingRow } from "./components/SettingsSelector.js";
import { ThemeSelector } from "./components/ThemeSelector.js";
import { ThinkingSelector } from "./components/ThinkingSelector.js";
import { TreeSelector } from "./components/TreeSelector.js";
import { UserMessageSelector } from "./components/UserMessageSelector.js";
import { TrustSelector } from "./components/TrustSelector.js";
import { sliceTranscript, TranscriptRow, transcriptLineCount, type TranscriptItem } from "./components/Transcript.js";
import { SmoothTranscript } from "./components/SmoothTranscript.js";
import { HelpBody } from "./components/HelpBody.js";
import { LoginPanel } from "./components/LoginPanel.js";
import { AltScreenSearch, searchCorpus, buildCorpus } from "./components/AltScreenSearch.js";
import { MouseHandler, type MouseHandlerEvent } from "./components/MouseHandler.js";
import type { MarkdownTransformer } from "../../modes/interactive/renderers/markdown-transform.js";

export interface AppProps {
  runtime: AgentSessionRuntimeInterface;
  /** Cầu nối duy nhất tới logic app (xem controller-bridge.ts). */
  controller: InteractiveControllerLike;
  /** Tin nhắn ban đầu (từ CLI @file / prompt / messages). Gửi sau khi TUI mount. */
  initialMessages?: string[];
  /** Chế độ giao diện: "compact" hoặc "full". */
  layout?: "compact" | "full";
}

interface ToastItem {
  id: string;
  message: string;
  type: "info" | "success" | "error" | "warning";
  duration?: number;
  createdAt: number;
}

/** Cửa sổ phụ đang mở, thay thế ô nhập. */
export type OverlayKind =
  | "none"
  | "model"
  | "session"
  | "settings"
  | "theme"
  | "thinking"
  | "help"
  | "login"
  | "tree"
  | "fork"
  | "trust";

/** Số dòng chrome ước tính (header + dock nhập + status + footer + keybindings). */
// Tăng margin an toàn: status indicator (1) + pending messages (có thể nhiều) + footer (1) + header (1) + keybindings (1) + margin (3) = ~8-12.
// Dùng 12 thay vì 10 để tránh frame > terminal khi có pending messages/status khi streaming.
const CHROME_LINES = 12;
/** Số dòng cơ bản của ô nhập khi rỗng (dock trừ đi phần vượt mức này). */
const EDITOR_BASE_LINES = 1;
/** Chiều cao tối thiểu của vùng transcript. */
const MIN_TRANSCRIPT_LINES = 5;
/** Bước cuộn khi nhấn PageUp/PageDown. */
const PAGE_OVERLAP = 2;

/** Danh sách dự phòng khi runtime chưa nạp (tránh ô nhập không có gợi ý). */
/** Mảng rỗng ổn định: truyền `?? []` inline tạo reference mới mỗi render →
 * markdownTransformers đổi identity → AssistantMessage parse lại markdown mỗi frame. */
const NO_MARKDOWN_TRANSFORMERS: readonly MarkdownTransformer[] = [];

/**
 * Chia transcript thành phần đã hoàn tất (Static, vẽ một lần) và phần đang
 * thay đổi (live region). Quét ngược từ cuối: item "mutable" là tin assistant
 * chưa có stopReason (đang stream), tool chưa xong (toolPartial), hoặc bash
 * đang chạy. Chain mutable liên tiếp tại đuôi danh sách stays live để giữ
 * thứ tự hiển thị.
 */
/**
 * Marker banner one-shot: phần tử ĐẦU TIÊN của mảng committed để Header được
 * ghi vào scrollback MỘT LẦN cùng phiên. Trước đây Header nằm trong live
 * region → mỗi lần commit tin nhắn, Ink xóa/vẽ lại live region khi terminal
 * scroll để lại một bản "ghost" của Header trong scrollback — người dùng thấy
 * "câu mào đầu in đi in lại" suốt transcript.
 */
const BANNER_ITEM: TranscriptItem = Object.freeze({ id: "__banner__", kind: "system", index: -1, text: "" });

function splitTranscript(items: TranscriptItem[]): { committed: TranscriptItem[]; live: TranscriptItem[] } {
  // QUÉT THUẬNC từ đầu: item mutable ĐẦU TIÊN đánh dấu ranh giới. Bản quét
  // ngược dừng ở item bất biến cuối danh sách nên khi tin nhắn user chen vào
  // giữa lúc tool đang chạy (queue/steering), dòng tool không còn ở đuôi →
  // bị commit nhầm trạng thái "đang chạy" → Static vẽ một lần rồi đóng băng,
  // MẤT VĨNH VIỄN kết quả khi tool xong. Quét thuận đảm bảo:
  //   - committed = tiền tố hoàn toàn bất biến (an toàn cho Static append-only)
  //   - mọi item mutable (kể cả giữa danh sách) luôn nằm trong live region
  //   - ranh giới chỉ tiến về trước trong một lượt (item mutable không hồi quy)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const mutable =
      (it.kind === "assistant" && !it.stopReason) ||
      (it.kind === "tool" && it.toolPartial) ||
      (it.kind === "bash" && it.running === true);
    if (mutable) return { committed: items.slice(0, i), live: items.slice(i) };
  }
  return { committed: items, live: [] };
}

const DEFAULT_SLASH_COMMANDS: Array<{ name: string; description?: string }> = [
  { name: "help", description: "hiện trợ giúp" },
  { name: "model", description: "chọn mô hình" },
  { name: "thinking", description: "đặt cấp độ suy nghĩ" },
  { name: "settings", description: "bảng cài đặt" },
  { name: "theme", description: "đổi chủ đề" },
  { name: "compact", description: "nén ngữ cảnh" },
  { name: "sessions", description: "liệt kê/chuyển phiên" },
  { name: "new", description: "tạo phiên mới" },
  { name: "resume", description: "mở lại phiên cũ" },
  { name: "tree", description: "điều hướng cây phiên" },
  { name: "fork", description: "fork từ tin nhắn" },
  { name: "trust", description: "tin tưởng dự án" },
  { name: "login", description: "đăng nhập" },
  { name: "logout", description: "đăng xuất" },
  { name: "name", description: "đặt tên phiên" },
  { name: "hotkeys", description: "phím tắt" },
  { name: "export", description: "xuất phiên" },
  { name: "import", description: "nhập phiên" },
  { name: "reload", description: "nạp lại tài nguyên" },
  { name: "quit", description: "thoát" },
];

/**
 * Lấy danh sách lệnh slash cho autocomplete.
 * Đọc từ globalThis.__PICRO_SLASH_COMMANDS__ (được set trong main.ts trước khi render).
 * Phải là function để đọc giá trị MỚI NHẤT tại render time, không phải module load time.
 */
function getSlashCommands(): Array<{ name: string; description?: string; argumentHint?: string }> {
  return (
    (globalThis as { __PICRO_SLASH_COMMANDS__?: Array<{ name: string; description?: string; argumentHint?: string }> })
      .__PICRO_SLASH_COMMANDS__ ?? DEFAULT_SLASH_COMMANDS
  );
}

export const App: React.FC<AppProps> = ({
  runtime,
  controller,
  initialMessages,
  layout = "compact",
}) => {
  const [toasts, setToasts] = useState<ToastItem[]>(() => controller.getToasts());
  /** Số dòng đã cuộn lên so với đáy (0 = theo dõi cuối). */
  const [scrollLines, setScrollLines] = useState(0);
  const [indicator, setIndicator] = useState<IndicatorState>({ kind: "none" });
  const [overlay, setOverlay] = useState<OverlayKind>("none");
  const [overlayProps, setOverlayProps] = useState<Record<string, unknown>>({});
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

  /** Tìm kiếm trong transcript (Ctrl+Shift+F), kiểu alt-screen search của pi-mono. */
  const [search, setSearch] = useState<{ query: string; active: boolean }>({ query: "", active: false });
  /** Chỉ số kết quả đang chọn (-1 = chưa chọn). */
  const [searchIndex, setSearchIndex] = useState(-1);
  /** Số kết quả của truy vấn hiện tại — derived, xem dưới. */

  /** Ô nhập đang ở chế độ bash ("!" đầu dòng) → viền đổi màu (pi-mono). */
  const [bashMode, setBashMode] = useState(false);
  const [queue, setQueue] = useState<{ steering: string[]; followUp: string[] }>(() =>
    controller.getQueue ? controller.getQueue() : { steering: [], followUp: [] },
  );
  // Ref to track followingEnd without stale closure
  const followingEndRef = useRef(true);
  useEffect(() => { followingEndRef.current = true; }, []);
  /** Nhánh git của thư mục làm việc (dòng 1 của footer). */
  const [gitBranch, setGitBranch] = useState<string | undefined>(undefined);
  /** Dữ liệu footer từ backend qua contract (git, extension, session, custom). */
  const [footerData, setFooterData] = useState<FooterData>(
    () => controller.getFooterData?.() ?? { extensions: [], custom: {} },
  );
  const [cwd, setCwd] = useState<string>(runtime.cwd || ".");
  /**
   * Ctrl+V: đọc clipboard rồi giao cho controller quyết định chèn gì.
   *
   * Clipboard có file (ảnh chụm/toàn cửa sổ tệp) thì dán đường dẫn; không thì
   * dán text. Lỗi clipboard không được làm sập app.
   */
  const editorRef = useRef<{
    getText(): string;
    setText(text: string): void;
    insert(text: string): void;
    getCursor(): number;
    addToHistory(text: string): void;
  } | null>(null);

  const { columns, rows } = useWindowSize();
  const width = columns || 80;

  const [transcript, setTranscript] = useState<TranscriptItem[]>(() => controller.getTranscript());
  const [status, setStatus] = useState(() => controller.getStatus());
  /**
   * Chiều cao thực tế của ô nhập (Editor báo lên). CHROME_LINES chỉ tính editor
   * 1 dòng; khi người dùng gõ nhiều dòng hoặc popup autocomplete mở ra, dock
   * cao hơn → nếu không trừ đi, transcript slice giữ quá nhiều dòng → frame
   * cao hơn terminal → Ink bị terminal scroll (fragment kẹt, giãn cách).
   */
  const [editorLines, setEditorLines] = useState(1);
  const viewportHeight = useMemo(
    () =>
      Math.max(
        MIN_TRANSCRIPT_LINES,
        (rows || 24) - CHROME_LINES - Math.max(0, editorLines - EDITOR_BASE_LINES),
      ),
    [rows, editorLines],
  );

  /** Scroll state for transcript rendering (updated via onScroll from ScrollView). */
  const [follow, setFollow] = useState<"none" | "end">("end");
  const [scrollTop, setScrollTop] = useState(0);

  /** Đọc lại transcript + status từ controller. */
  const refresh = useCallback(() => {
    setTranscript(controller.getTranscript());
    setStatus(controller.getStatus());
    if (controller.getQueue) setQueue(controller.getQueue());
  }, [controller]);

  const handleChatViewportScroll = useCallback((newScrollTop: number, followingEnd: boolean) => {
    setScrollTop(newScrollTop);
    // follow KHÔNG được cập nhật ở đây để tránh feedback loop với ScrollView.
    // follow chỉ thay đổi qua hành động rõ ràng: submit ("end"), scroll up ("none"), jump ("none").
  }, []);

  // Total lines for scroll model (based on FULL transcript)
  const totalLines = useMemo(
    () => transcriptLineCount(transcript, width),
    [transcript, width],
  );

  // Max scrollTop: từ đầu (0) đến cuối (maxScroll)
  const maxScroll = useMemo(
    () => Math.max(0, totalLines - viewportHeight),
    [totalLines, viewportHeight],
  );

  /**
   * Kiến trúc chống nháy (bằng chứng từ node_modules/ink/build/ink.js):
   * Ink 7 xóa TOÀN BỘ màn hình (clearTerminal) và vẽ lại mọi thứ mỗi commit
   * khi frame cao hơn terminal (shouldClearTerminalForFrame: wasOverflowing ||
   * isOverflowing) → nháy tăng tỉ lệ với độ dài transcript.
   *
   * Giải pháp (nguyên tắc pi-mono TuiMainScreen: dòng không đổi không bao giờ
   * vẽ lại):
   *   - Item đã hoàn tất → <Static>: ghi vào scrollback MỘT LẦN, không bao giờ
   *     erase/vẽ lại. Lịch sử = scrollback terminal tự nhiên.
   *   - Chỉ phần đang thay đổi (tin đang stream, tool đang chạy) nằm trong live
   *     region — luôn nhỏ hơn màn hình → đường diff thông thường, không
   *     clearTerminal.
   */
  const { committed, live } = useMemo(() => splitTranscript(transcript), [transcript]);
  void follow;
  void scrollTop;

  /** Mảng Static: banner một lần + lịch sử đã xong. Reference ổn định khi
   * committed không đổi để Static không re-render thừa. */
  const staticItems = useMemo(
    () => (committed.length === 0 ? [BANNER_ITEM] : [BANNER_ITEM, ...committed]),
    [committed],
  );

  /**
   * Live region bị chặn theo chiều cao viewport: tin đang stream dài hơn màn
   * hình sẽ làm frame overflow → Ink clearTerminal mỗi commit → scrollback
   * tràn bản snapshot giữa các frame (timeline loạn, "in đi in lại"). Chỉ
   * hiển thị ĐUÔI cửa sổ viewport; toàn bộ message sẽ được ghi nguyên vẹn
   * vào scrollback khi commit (message_end).
   */
  const liveCapped = useMemo(() => {
    const lines = transcriptLineCount(live, width);
    if (lines <= viewportHeight) return live;
    return sliceTranscript(live, width, viewportHeight, lines - viewportHeight).items;
  }, [live, width, viewportHeight]);

  /**
   * KHÔNG remount Static khi reset phiên: Static của Ink tự xử lý co lại
   * (useLayoutEffect setIndex(items.length) — sau /clear index về 0, item mới
   * được render lại từ đầu). Bản remount bằng key gây hại thật sự: remount
   * trong cùng commit làm static output render trùng → Ink throttle gộp các
   * commit → hasStaticOutput cuối cùng rỗng → tin nhắn đầu tiên KHÔNG BAO GIỜ
   * được ghi ra màn hình (tái hiện bằng ink thật + stdout giả TTY).
   */

  /**
   * Các dòng văn bản thuần của transcript để tìm kiếm.
   * Làm phẳng mọi loại item thành text; AltScreenSearch dựng corpus + match.
   */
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
    if (!search.query.trim()) return [];
    return searchCorpus(buildCorpus(searchableLines), search.query);
  }, [search.query, searchableLines]);
  // Derived data: số kết quả tính TRỰC TIẾP (không state + useEffect).
  const searchCount = searchMatches.length;
  // Ref song hành: handler useInput của Editor giữ closure CŨ (bằng chứng:
  // onSearchSubmit từng chạy với count=0 đã stale → Enter không nhảy kết quả).
  // Mọi state đọc trong handler phím phải đi qua ref.
  const searchCountRef = useRef(0);
  searchCountRef.current = searchCount;

  /**
   * Nhảy tới kết quả đang chọn: cuộn transcript tới dòng khớp.
   * Khớp thứ i nằm ở dòng `segments[0].row` của `searchableLines`; đổi sang
   * toạ độ cuộn bằng cách đặt `scrollLines` và tắt follow-end.
   */
  useEffect(() => {
    if (!search.active || searchIndex < 0) return;
    const match = searchMatches[searchIndex];
    const row = match?.segments[0]?.row;
    if (row === undefined) return;
    // Đặt vị trí cuộn để dòng khớp nằm trong khung nhìn (cách mép trên 1/3).
    // scrollTop tính từ TOP, nên target = row - offset.
    const target = Math.max(0, Math.min(maxScroll, row - Math.floor(viewportHeight / 3)));
    setFollow("none");
    setScrollTop(target);
  }, [searchIndex, searchMatches, search.active, viewportHeight, maxScroll]);

  // Đăng ký callback của controller (một lần).
  useEffect(() => {
    // Throttle refresh during streaming to ~20fps (50ms) to prevent choppy re-renders
    let refreshScheduled = false;
    let lastRefresh = 0;
    const THROTTLE_MS = 50;
    
    const throttledRefresh = () => {
      const now = Date.now();
      if (now - lastRefresh >= THROTTLE_MS) {
        lastRefresh = now;
        refresh();
        if (followingEndRef.current) {
          setFollow("end");
          // Do NOT set scrollTop=0 here. When follow="end", ScrollView internally
          // keeps scrollTop at maxScroll. Setting 0 would make visibleTranscript
          // slice from TOP (showing "N dòng đã cuộn qua" placeholder).
          // The handleChatViewportScroll callback will receive the actual scrollTop.
        }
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
    controller.onStatusChange((next) => setStatus(next));
    controller.onIndicator((next) => setIndicator(next));
    // Hàng đợi (steering/follow-up) thay đổi → cập nhật dock. Controller giữ
    // các hook này dạng thuộc tính nên view GÁN vào (không phải gọi hàm đăng ký).
    controller.onQueueChange = (next) => setQueue(next);
    controller.onBashModeChange = (bash) => setBashMode(bash);
    controller.onSuspend = () => setBashMode(false);
    controller.onResume = () => refresh();

    controller.onEditorCallbacks?.({
      clear: () => editorRef.current?.setText(""),
      read: () => editorRef.current?.getText() ?? "",
      setText: (text: string) => editorRef.current?.setText(text),
      insert: (text: string) => editorRef.current?.insert(text),
      cursor: () => editorRef.current?.getCursor() ?? 0,
    });
    setCwd(runtime.cwd || ".");

    // Đăng ký callback toast từ controller
    controller.onToast((toast, removed) =>
      setToasts((prev) =>
        removed
          ? prev.filter((t) => t.id !== toast.id)
          : [...prev.filter((t) => t.id !== toast.id), toast],
      ),
    );
    controller.onOverlayRequest((request) => {
      setOverlay(request.kind);
      setOverlayProps(request.props ?? {});
      refresh();
    });
    controller.onOverlayClose(() => {
      setOverlay("none");
      refresh();
    });

    // Gửi tin nhắn ban đầu (từ CLI @file / prompt / messages) sau khi TUI đã mount.
    // Điều này cho phép controller hiển thị overlay model/login nếu thiếu,
    // thay vì lỗi lặng trước khi UI hiển thị.
    if (initialMessages?.length) {
      for (const msg of initialMessages) {
        void controller.sendMessage(msg);
      }
    }

    // Footer data do BACKEND sinh (contract) — UI chỉ subscribe, không đọc git.
    const unsubscribeFooter = controller.onFooterDataChange?.((data) => {
      setGitBranch(data.git?.branch);
      setFooterData(data);
    });
    return unsubscribeFooter;
  }, [controller]);

  const handleScroll = useCallback(
    (direction: "up" | "down", page: boolean) => {
      const step = page ? Math.max(1, viewportHeight - PAGE_OVERLAP) : 1;
      setFollow("none");
      setScrollTop((prev) => {
        // scrollTop: 0 = top of content, maxScroll = bottom of content
        // PageUp (direction="up"): move towards top = DECREASE scrollTop
        // PageDown (direction="down"): move towards bottom = INCREASE scrollTop
        const delta = direction === "up" ? -step : step;
        const next = Math.max(0, Math.min(maxScroll, prev + delta));
        if (next >= maxScroll) setFollow("end");
        return next;
      });
    },
    [maxScroll, viewportHeight],
  );
  const handleSubmit = useCallback(
    (text: string) => {
      void controller.sendMessage(text);
      setFollow("end");
      // Do NOT set scrollTop=0 when follow="end". 
      // ScrollView auto-scrolls to bottom; handleChatViewportScroll will sync actual position.
      setQueue({ steering: [], followUp: [] });
    },
    [controller],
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

  /**
   * Hành động ứng dụng theo phím (pi-mono onAction("app.*")).
   *
   * Ctrl+C/D/Z/Esc trước đây chết vì controller không có phương thức này và
   * Ink lại tự exit ở Ctrl+C; Ctrl+G/Ctrl+V/Ctrl+P/N chưa từng được gắn.
   */
  const handleAppAction = useCallback(
    (action: string) => {
      switch (action) {
        case "clear":
          controller.handleCtrlC?.();
          break;
        case "exit":
          controller.handleCtrlD?.();
          break;
        case "suspend":
          controller.handleCtrlZ?.();
          break;
        case "escape":
          controller.handleEscape?.();
          break;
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
        case "dequeue":
          controller.restoreQueue?.();
          break;
        case "copyMessage":
          void controller.runCommand?.("copy");
          break;
        case "toggleThinkingBlock":
           controller.toggleThinkingBlock?.();
          break;
        case "thinkingCycleForward":
           controller.cycleThinkingLevel?.('forward');
          break;
        case "thinkingCycleBackward":
           controller.cycleThinkingLevel?.('backward');
          break;
        case "transcriptSearch":
          // Ctrl+Shift+F: mở/tắt tìm kiếm transcript.
          setSearch((prev) =>
            prev.active ? { query: "", active: false } : { query: "", active: true },
          );
          setSearchIndex(-1);
          break;
        default:
          break;
      }
      refresh();
    },
    [controller, refresh],
  );

  /**
   * Cập nhật truy vấn tìm kiếm. Được gọi từ hộp tìm kiếm; mỗi lần gõ reset
   * chỉ số về -1 để không nhảy loạn giữa các kết quả.
   */
  const handleSearchChange = useCallback((query: string) => {
    setSearch((prev) => ({ ...prev, query }));
    setSearchIndex(-1);
  }, []);

  const closeOverlay = useCallback(() => setOverlay("none"), []);

  const overlayNode = useMemo(
    () =>
      renderOverlay({
        kind: overlay,
        props: overlayProps,
        controller,
        runtime,
        width,
        onClose: closeOverlay,
      }),
    [overlay, overlayProps, width, closeOverlay, refresh],
  );

  return (
    <MouseHandler onMouse={handleMouse}>
      <Box flexDirection="column" width={width}>
        {/**
         * Toast nằm TRÊN vùng hội thoại chứ không phải dưới footer: pi-mono đặt
       * lỗi/cảnh báo (showError/showWarning) vào chatContainer nên người dùng
       * thấy chúng ngay trên ô nhập. Để sau footer thì chúng nằm dưới hàng phím
       * tắt và không ai chú ý.
       */}
      <Toast toasts={toasts} />
      {search.active ? (
        <Box flexDirection="column" width={width}>
          <AltScreenSearch
            lines={searchableLines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""))}
            query={search.query}
            resultLabel={
              search.query.trim()
                ? `${Math.min(searchIndex + 1, searchCount)}/${searchCount}`
                : "gõ để tìm"
            }
          />
          <SearchBox
            query={search.query}
            onChange={handleSearchChange}
            onSubmit={() => setSearchIndex((i) => (i + 1 < searchCount ? i + 1 : i))}
            onCancel={() => setSearch({ query: "", active: false })}
            width={width}
          />
        </Box>
      ) : null}
      {/**
       * Lịch sử đã hoàn tất: <Static> ghi vào scrollback MỘT LẦN — Ink không
       * bao giờ erase/vẽ lại phần này. BANNER_ITEM (Header) là phần tử đầu,
       * cũng chỉ vẽ một lần. /clear //new: Static tự reset index khi mảng co
       * lại (setIndex(items.length) trong layout effect của Ink) — banner cũ
       * vẫn nằm trong scrollback, không nhân bản.
       */}
      <Static items={staticItems}>
        {(item, i) =>
          item === BANNER_ITEM ? (
            <Header key="banner" title="picro" cwd={cwd} expanded={layout === "full"} />
          ) : (
            <TranscriptRow
              key={item.id ?? `static-${i}`}
              item={item}
              width={width}
              toolsExpanded={toolsExpanded}
              hideThinkingBlock={hideThinkingBlock}
              markdownTransformers={controller.getMarkdownTransformers?.() ?? NO_MARKDOWN_TRANSFORMERS}
            />
          )
        }
      </Static>
      <ChatViewport
        width={width}
        transcript={
          /**
           * Live region: chỉ chứa item đang thay đổi (stream/tool chạy) —
           * luôn nhỏ hơn màn hình nên Ink dùng đường diff thường, không
           * clearTerminal. totalLines/viewportHeight không truyền: ScrollView
           * đo từ chính vùng live.
           */
          <SmoothTranscript
            items={liveCapped}
            width={width}
            toolsExpanded={toolsExpanded}
            hideThinkingBlock={hideThinkingBlock}
            markdownTransformers={controller.getMarkdownTransformers?.() ?? NO_MARKDOWN_TRANSFORMERS}
          />
        }
        initialFollow="end"
        onScroll={handleChatViewportScroll}
        pendingMessages={
          queue.steering.length > 0 || queue.followUp.length > 0 ? (
            <PendingQueue queue={queue} width={width} />
          ) : null
        }
        editor={
          overlay === "none" ? (
            <MessageInput
              ref={editorRef}
              onSubmit={handleSubmit}
              onQueue={handleQueue}
              onAppAction={handleAppAction}
              onToggleExpand={() => controller.toggleToolExpansion?.()}
              disabled={status.isProcessing}
              onHeightChange={setEditorLines}
              onScroll={handleScroll}
              width={width}
              bashMode={bashMode}
              searchActive={search.active}
              onSearchChange={handleSearchChange}
              onSearchSubmit={() =>
                setSearchIndex((i) => {
                  const count = searchCountRef.current;
                  if (count === 0) return i;
                  return i + 1 < count ? i + 1 : i;
                })
              }
              onSearchCancel={() => setSearch({ query: "", active: false })}
              history={controller.getHistory()}
              slashCommands={getSlashCommands()}
              promptTemplates={controller.getPromptTemplates?.() ?? []}
              extensionCommands={controller.getExtensionCommands?.() ?? []}
              skillCommands={controller.getSkillCommands?.() ?? []}
              pathSuggestions={(_base, prefix) =>
                // PathSuggestionSource nhận (baseDir, prefix) — base do
                // MessageInput tính từ getCwd; prefix mới là query cần hỏi.
                controller.getPathSuggestions?.(prefix) ?? Promise.resolve([])
              }
              getCwd={controller.getCwd}
            />
          ) : (
            <Box flexDirection="column" width={width}>
              {overlayNode ?? <Text>Cửa sổ này chưa khả dụng.</Text>}
            </Box>
          )
        }
        status={
          indicator.kind === "working" ? (
            <StatusIndicator kind="working" message={indicator.message} embedded />
          ) : indicator.kind === "reasoning" ? (
            <StatusIndicator kind="reasoning" message={indicator.message || "Reasoning"} embedded />
          ) : indicator.kind === "compaction" ? (
            <StatusIndicator
              kind="compaction"
              message={indicator.reason === "manual" ? "Đang nén ngữ cảnh… (Esc để hủy)" : "Tự động nén ngữ cảnh…"}
              embedded
            />
          ) : indicator.kind === "retry" ? (
            <StatusIndicator
              kind="retry"
              message={`Thử lại ${indicator.attempt}/${indicator.maxAttempts}…`}
              countdownMs={indicator.delayMs}
              embedded
            />
          ) : (
            <Text>
              {fg("success", "●")} {fg("dim", "Ready")}
            </Text>
          )
        }
        footer={
          <StatusBar
            model={status.model}
            tokens={status.tokens}
            footer={footerData}
            cwd={cwd}
            gitBranch={gitBranch}
            contextPercent={status.contextPercent}
            isProcessing={status.isProcessing}
            thinkingLevel={status.thinkingLevel}
            routedModel={status.routedModel}
            usage={status.usage}
            toolsExpanded={toolsExpanded}
          />
        }
      />
      <Modal modal={{ type: "none" }} width={width} />
    </Box>
    </MouseHandler>
  );
};

/**
 * Xử lý sự kiện chuột từ terminal (qua MouseHandler).
 * Hiện tại chỉ log, có thể mở rộng để xử lý click chọn session, model, v.v.
 */
const handleMouse = (event: MouseHandlerEvent): void => {
  // TODO: Xử lý click chuột vào các mục trong transcript, selector, v.v.
  // Ví dụ: click vào model trong ModelSelector, click vào session trong SessionSelector
};

const SearchBox: React.FC<{
  query: string;
  onChange: (query: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  width: number;
}> = ({ query }) => {
  // Lưu ý: component này KHÔNG gọi useInput vì Ink chỉ cho một component nhận
  // phím. Phím được route từ MessageInput -> onAppAction -> controller -> App.
  const t = getTheme();
  return (
    <Box flexDirection="row">
      <Text>{t.fg("accent", "/")}</Text>
      <Text>{t.fg("text", query)}</Text>
      <Text>{t.fg("accent", "_")}</Text>
      <Text>{t.fg("dim", "  Enter: kết quả tiếp · Esc: đóng")}</Text>
    </Box>
  );
};

/** Hàng đợi hiển thị trong dock nhập liệu (pi-mono updatePendingMessagesDisplay). */
const PendingQueue: React.FC<{
  queue: { steering: string[]; followUp: string[] };
  width: number;
}> = ({ queue, width }) => {
  const t = getTheme();
  return (
    <Box flexDirection="column">
      {queue.steering.map((text, i) => (
        <Text key={`st-${i}`}>{truncateLine(t.fg("dim", `Steering: ${text}`), width)}</Text>
      ))}
      {queue.followUp.map((text, i) => (
        <Text key={`fu-${i}`}>{truncateLine(t.fg("dim", `Follow-up: ${text}`), width)}</Text>
      ))}
      <Text>{t.fg("dim", "↳ đang chờ agent xử lý")}</Text>
    </Box>
  );
};

/** Cắt một dòng theo chiều rộng khung nhìn (bỏ qua escape). */
function truncateLine(text: string, width: number): string {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  if (plain.length <= width) return text;
  return text.slice(0, Math.max(0, width - 1)) + "…";
}

/**
 * Đọc clipboard để dán (Ctrl+V).
 *
 * Trả về { files, text }: file paths khi clipboard chứa danh sách tệp (mỗi
 * dòng một đường dẫn tồn tại), ngược lại là text. Mọi lỗi đều im lặng để một
 * máy không có clipboard helper không làm hỏng luồng gõ phím.
 */
async function readClipboardForPaste(controller: InteractiveControllerLike): Promise<void> {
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

/** Cửa sổ phụ (overlay) đang mở do controller yêu cầu. */
function renderOverlay(options: {
  kind: OverlayKind;
  props: Record<string, unknown>;
  controller: InteractiveControllerLike;
  runtime: AgentSessionRuntimeInterface;
  width: number;
  onClose: () => void;
}): React.ReactNode {
  const { kind, props, controller, runtime, width, onClose } = options;

  switch (kind) {
    case "model": {
      const all = ((runtime as any).services?.modelRegistry?.getAll?.() ?? []) as Array<{
        id: string;
        provider: string;
        name?: string;
      }>;
      const models: ModelItem[] = all.map((m) => ({ id: m.id, provider: m.provider, name: m.name }));
      // Scoped models của phiên — cùng nguồn với lệnh /scoped-models của
      // controller. Trước đây App KHÔNG truyền ⇒ ModelSelector luôn nhận
      // scopedModels=[] ⇒ Tab đổi phạm vi all↔scoped là tính năng chết.
      const session = (runtime as any).session;
      const scoped: any[] = session?._scopedModels ?? session?.scopedModels ?? [];
      const scopedModels = scoped.map((m: any) => ({ id: m.id, provider: m.provider, name: m.name }));
      return (
        <ModelSelector
          models={models}
          scopedModels={scopedModels}
          currentModel={String(props.current ?? "")}
          onSelect={(model) => {
            void controller.runCommand("model", `${model.provider}/${model.id}`);
            onClose();
          }}
          onCancel={onClose}
          width={width}
        />
      );
    }
    case "session": {
      const sessions = (props.sessions as SessionInfo[] | undefined) ?? [];
      return (
        <SessionSelector
          sessions={sessions}
          onSelect={(sessionId) => {
            void controller.runCommand("sessions", sessionId);
            onClose();
          }}
          onCancel={onClose}
          onScopeToggle={(all) => {
            void controller.setSessionScope?.(all ? "all" : "current");
          }}
          width={width}
        />
      );
    }
    case "settings": {
      const rows = (props.settings as SettingRow[] | undefined) ?? [];
      return (
        <SettingsSelector
          settings={rows}
          onChange={(id, value) => controller.updateSetting?.(id, value)}
          onCancel={onClose}
          width={width}
        />
      );
    }
    case "theme": {
      const themes = (props.themes as string[] | undefined) ?? ["dark", "light"];
      return (
        <ThemeSelector
          themes={themes}
          currentTheme={String(props.current ?? "dark")}
          onSelect={(name) => {
            void controller.runCommand("theme", name);
            onClose();
          }}
          onCancel={onClose}
          width={width}
        />
      );
    }
    case "thinking": {
      const levels = (props.levels as string[] | undefined) ?? ["off", "minimal", "low", "medium", "high", "xhigh"];
      return (
        <ThinkingSelector
          currentLevel={String(props.current ?? "off")}
          availableLevels={levels}
          onSelect={(level) => {
            void controller.runCommand("thinking", level);
            onClose();
          }}
          onCancel={onClose}
          width={width}
        />
      );
    }
    case "help":
      return (
        <Box flexDirection="column" width={width}>
          <HelpBody onClose={onClose} />
        </Box>
      );
    case "login": {
      const providers = (props.providers as Array<{ id: string; name: string; hasKey: boolean }>) ?? [];
      return (
        <LoginPanel
          providers={providers}
          mode={props.mode as string | undefined}
          onSetKey={(provider, apiKey) => void controller.setApiKey?.(provider, apiKey)}
          onRemoveKey={(provider) => void controller.removeApiKey?.(provider)}
          onCancel={onClose}
          width={width}
        />
      );
    }
    case "tree": {
      const tree = (props.tree as never[]) ?? [];
      return (
        <TreeSelector
          tree={tree}
          currentLeafId={(props.currentLeafId as string | null) ?? null}
          onSelect={(entryId) => {
            const rt = runtime as unknown as {
              navigateTree(id: string): Promise<{ cancelled: boolean }>;
            };
            void rt.navigateTree(entryId).then((result: { cancelled: boolean }) => {
              if (!result.cancelled) {
                controller.loadTranscript?.();
                onClose();
              }
            });
          }}
          onCancel={onClose}
          width={width}
        />
      );
    }
    case "fork": {
      const messages = (props.messages as Array<{ entryId: string; text: string }> | undefined) ?? [];
      return (
        <UserMessageSelector
          messages={messages.map((m) => ({ id: m.entryId, text: m.text }))}
          initialSelectedId={props.initialSelectedId as string | undefined}
          onSelect={async (id) => {
            const result = await runtime.fork(id);
            if (!result.cancelled) {
              controller.loadTranscript?.();
              onClose();
            }
          }}
          onCancel={onClose}
          width={width}
        />
      );
    }
    case "trust":
      return (
        <TrustSelector
          cwd={String(props.cwd ?? runtime.cwd ?? ".")}
          savedDecision={(props.savedDecision as null | undefined) ?? null}
          projectTrusted={props.projectTrusted === true}
          trustOptions={(props.trustOptions as never[]) ?? []}
          onSelect={() => onClose()}
          onCancel={onClose}
          width={width}
        />
      );
    default:
      return null;
  }
}

export default App;
