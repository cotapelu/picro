// ControllerBridge - CẦU NỐI DUY NHẤT giữa tầng view (Ink/Web) và logic app.
// Tầng view chỉ cần biết "controller có thể làm gì", không cần biết lớp cụ thể.
// File này nằm ở chỗ trung tính (modes/interactive) để CẢ HAI UI đều import được:
//   - Ink dùng impl InteractiveController (cùng tiến trình)
//   - Web dùng impl HttpControllerBridge (qua HTTP/WS)
// src/tui/ink/controller-bridge.ts chỉ còn re-export từ đây (tương thích ngược).
// Bắt chước vai trò của AgentSession/InteractiveMode bridge trong pi-mono.

import type { ChatMessageLike, ControllerStatus, FooterData, IndicatorState, OverlayRequest, SessionInfo, SessionScope, ToastLike, SessionTreeResult, SessionSortMode, SessionNameFilter, SessionTreeNode, FlatSessionNode } from "./types.js";
import type { TranscriptItem } from "./types.js";
import type { MarkdownTransformer } from "./renderers/markdown-transform.js";

export type { ChatMessageLike, ControllerStatus, FooterData, IndicatorState, OverlayRequest, SessionInfo, SessionScope, SessionTreeResult, SessionSortMode, SessionNameFilter, ToastLike, TranscriptItem, SessionTreeNode, FlatSessionNode };

/** Giao diện view cần từ controller — không phụ thuộc lớp cụ thể bên app. */
export interface InteractiveControllerLike {
  /** Lấy tin nhắn hiện tại (để render lần đầu). */
  getMessages(): ChatMessageLike[];
  /** Lấy trạng thái hiện tại. */
  getStatus(): ControllerStatus;
  /** Lấy thông báo tạm hiện có. */
  getToasts(): ToastLike[];

  /** Đăng ký nghe tin nhắn thay đổi. */
  onMessage(callback: (messages: ChatMessageLike[]) => void): void;
  /** Đăng ký nghe trạng thái thay đổi. */
  onStatusChange(callback: (status: ControllerStatus) => void): void;
  /** Đăng ký nghe thông báo tạm mới.
   *  `removed` đánh dấu lần phát ra khi thông báo vừa hết hạn bị gỡ, để view
   *  xoá đúng phần tử thay vì chỉ biết cách thêm. */
  onToast(callback: (toast: ToastLike, removed?: boolean) => void): void;

  /**
   * Transcript đầy đủ cho tầng view: mỗi tin nhắn kèm kind (user / assistant +
   * thinking / tool / bash / summary) để render đúng kiểu.
   */
  getTranscript(): TranscriptItem[];
  /** Báo cho view rằng transcript đã thay đổi (chuyển phiên, fork, nén…). */
  loadTranscript?(): void;
  /** Tin nhắn đang chờ (steering + follow-up), hiển thị trong dock nhập liệu. */
  getQueue?(): { steering: string[]; followUp: string[] };
  /** Đưa nội dung ô nhập vào hàng đợi follow-up (Alt+Enter). */
  queueFollowUp?(text: string): Promise<void>;
  /** Khôi phục toàn bộ hàng đợi về ô nhập. */
  restoreQueue?(): number;
  /** Gửi tin nhắn của người dùng. */
  sendMessage(text: string): Promise<void>;
  /** Chạy một lệnh slash theo id (vd "model", "thinking", "quit"). */
  runCommand(commandId: string, args?: string): Promise<void>;
  /** Cập nhật một cài đặt theo id (dùng cho bảng settings). */
  updateSetting?(id: string, value: string): void;
  /** Lịch sử tin nhắn đã gửi để editor duyệt bằng mũi tên lên/xuống. */
  getHistory(): readonly string[];

  /** Yêu cầu view mở một cửa sổ phụ (thay thế ô nhập). */
  onOverlayRequest(callback: (request: OverlayRequest) => void): void;
  /** Yêu cầu view đóng cửa sổ phụ đang mở. */
  onOverlayClose(callback: () => void): void;
  /** Đăng ký hook thoát để /quit khôi phục terminal trước khi exit. */
  onShutdown?(callback: () => void): void;
  /** Báo trạng thái đang chạy để dock hiển thị chỉ báo. */
  onIndicator(callback: (state: IndicatorState) => void): void;
  /** Đăng ký nghe sự kiện phiên (cho orchestrator). */
  subscribeEvents(listener: (event: unknown) => void): () => void;
  /** Hủy đăng ký sự kiện khi TUI đóng (tránh rò rỉ listener). */
  dispose?(): void;
  /** Xóa nội dung ô nhập (Ctrl+C lần đầu). */
  clearEditor?(): void;
  /** Đọc nội dung ô nhập (Ctrl+D chỉ thoát khi rỗng). */
  getEditorText?(): string;
  /** View đăng ký hook để controller xóa/đọc/đặt/chèn ô nhập. */
  onEditorCallbacks?(hooks: {
    clear: () => void;
    read: () => string;
    setText?: (text: string) => void;
    insert?: (text: string) => void;
    cursor?: () => number;
  }): void;
  /** Ctrl+T đang bật hay tắt (view đọc lần đầu). */
  getToolsExpanded?(): boolean;
  /** Hàng đợi thay đổi (view cập nhật dock). */
  onQueueChange?:(queue: { steering: string[]; followUp: string[] }) => void;
  /** Ô nhập vào/ra chế độ bash (view đổi màu viền). */
  onBashModeChange?:(bash: boolean) => void;
  /** Ctrl+Z: view tạm dừng/khôi phục đường vào terminal. */
  onSuspend?:() => void;
  onResume?:() => void;

  // --- Hành động ứng dụng (pi-mono `onAction("app.*")`) -------------------
  /** Ctrl+C: lần đầu xóa ô nhập, hai lần liên tiếp thì thoát. */
  handleCtrlC?(): void;
  /** Ctrl+D: chỉ thoát khi ô nhập rỗng. */
  handleCtrlD?(): void;
  /** Ctrl+Z: tạm dừng ra nền, khôi phục khi tiếp tục. */
  handleCtrlZ?(): void;
  /** Esc: huỷ đang chạy / thoát bash mode / mở tree hoặc fork khi ô rỗng. */
  handleEscape?(): void;
  /** Ctrl+G: mở editor ngoài. */
  openExternalEditor?(): Promise<void>;
  /** Ctrl+V: dán từ clipboard (file / ảnh / text). */
  pasteFromClipboard?(files: string[], text: string): void;
  /** Ctrl+P/Ctrl+N: đổi model. */
  cycleModel?(direction: "forward" | "backward"): Promise<void>;
  /** Đổi cấp độ suy nghĩ. */
  cycleThinkingLevel?(): void;
  /** Ctrl+T: mở rộng/thu gọn toàn bộ đầu ra tool. */
  toggleToolExpansion?(): void;
  /** Tool expansion state changed (Ctrl+T). */
  onToolsExpandedChange?: (expanded: boolean) => void;
  /** Toggle thinking block visibility. */
  toggleThinkingBlock?(): void;
  /** Thinking block visibility state changed. */
  onThinkingBlockChange?: (hidden: boolean) => void;
  /** Get current thinking block hidden state. */
  getThinkingBlockHidden?(): boolean;
  /** Cycle thinking level forward/backward. */
  cycleThinkingLevel?(direction: 'forward' | 'backward'): void;
  /** Đang có tin nhắn nào trong hàng đợi không (dùng cho trạng thái phím). */
  hasQueuedMessages?(): boolean;
  /** Thoát qua hook của view (khôi phục terminal trước khi exit). */
  shutdownViaHook?(): Promise<void>;
  /** Lấy danh sách markdown transformers (mermaid + extensions). */
  getMarkdownTransformers?(): readonly MarkdownTransformer[];
  /**
   * Metadata transformer cho transport (function không serialize qua HTTP):
   * Web tự dựng transformer tương đương từ metadata này (Rào cản 2).
   */
  getMarkdownTransformerMetadata?(): Array<{ type: string }>;
  /** Lấy prompt templates cho autocomplete. */
  getPromptTemplates?(): Array<{ name: string; description?: string; argumentHint?: string }>;
  /** Lấy extension commands cho autocomplete. */
  getExtensionCommands?(): Array<{ name: string; description?: string; argumentHint?: string; getArgumentCompletions?: (prefix: string) => any }>;
  /** Lấy skill commands cho autocomplete (kiểu `skill:<name>`). */
  getSkillCommands?(): Array<{ name: string; description?: string }>;
  /** Gắn terminal thật để báo cáo trạng thái OSC 7501. */
  setTerminal?(terminal: unknown): void;
  /** Điều hướng tới một nhánh trong cây phiên (overlay tree). */
  navigateTree?(entryId: string): Promise<void>;
  /** Fork phiên tại một tin nhắn (overlay fork). */
  fork?(entryId: string): Promise<void>;
  /** Nhà cung cấp + trạng thái API key (overlay login — cả 2 UI dùng). */
  getAuthProviders?(): Array<{ id: string; name: string; hasKey: boolean }>;
  /** Lưu API key cho provider (backend ghi auth storage + registry). */
  setApiKey?(provider: string, apiKey: string): Promise<void>;
  /** Xoá API key của provider. */
  removeApiKey?(provider: string): Promise<void>;
  /** Snapshot dữ liệu footer (git/extension/session) — backend sinh, UI chỉ render. */
  getFooterData?(): FooterData;
  /** Đăng ký nghe footer thay đổi; trả về hàm hủy đăng ký. */
  onFooterDataChange?(callback: (data: FooterData) => void): () => void;
  /**
   * Danh sách phiên theo phạm vi — BACKEND lọc theo cwd (Web không đọc
   * process.cwd). `modified` là ms số (Date đã được chuẩn hóa) để JSON-serializable.
   */
  getSessions?(scope: SessionScope): Promise<SessionInfo[]>;
  /** Đổi phạm vi danh sách phiên và mở lại selector với dữ liệu mới. */
  setSessionScope?(scope: SessionScope): Promise<void>;
  /**
   * Gợi ý đường dẫn cho autocomplete — BACKEND quét fs (Web không đọc đĩa).
   * Không có impl = không có gợi ý đường dẫn.
   */
  getPathSuggestions?(prefix: string): Promise<Array<{ value: string; label: string }>>;
  /**
   * Lấy cây phiên đã xử lý sẵn cho UI (threaded mode).
   * Backend lo toàn bộ: build tree, flatten, filter, sort.
   */
  getSessionTree?(
    scope: SessionScope,
    query?: string,
    sortMode?: SessionSortMode,
    nameFilter?: SessionNameFilter,
  ): Promise<SessionTreeResult>;
  /**
   * Lấy cwd hiện tại cho autocomplete basePath (Web không có process.cwd).
   */
  getCwd?(): string;
  /**
   * View chạy một lần trước khi mount lần đầu — chờ dữ liệu sẵn sàng.
   * Ink (cùng tiến trình): Promise.resolve(). Web (HTTP bridge): pre-fetch
   * snapshot GET /api/state. Không bắt buộc: impl cũ không cần thêm.
   */
  ready?(): Promise<void>;
}