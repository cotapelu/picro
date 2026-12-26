// Types dùng chung cho CẢ HAI UI (Ink + Web) và backend.
// Nằm ở chỗ trung tính: không import React/Ink/node — cả 2 tầng view đều
// import được mà không kéo theo phụ thuộc của nhau.

/** Tin nhắn hiển thị trong transcript (dạng đã trích, sẵn sàng render). */
export interface ChatMessageLike {
  id: string;
  /** "bash" là lệnh chạy trực tiếp từ chế độ tương tác ("!ls"). */
  role: "user" | "assistant" | "system" | "tool" | "bash";
  content: string;
  timestamp: number;
}

/** Thông báo tạm (toast). */
export interface ToastLike {
  id: string;
  message: string;
  type: "info" | "success" | "error" | "warning";
  duration?: number;
  createdAt: number;
}

/** Một mục trong transcript. */
export interface TranscriptItem {
  id: string;
  kind:
    | "user"
    | "assistant"
    | "tool"
    | "bash"
    | "custom"
    | "skill"
    | "compaction"
    | "branch"
    | "system";
  /** Nội dung text (đã trích) cho user/assistant/system. */
  text?: string;
  /** Khối thinking của assistant. */
  thinking?: string;
  /** Trạng thái kết thúc của assistant. */
  stopReason?: string;
  errorMessage?: string;
  /** Tool call. */
  toolName?: string;
  toolArgs?: unknown;
  toolResult?: {
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    isError: boolean;
    durationMs?: number;
  };
  toolPartial?: boolean;
  toolExpanded?: boolean;
  /** Bash execution. */
  command?: string;
  output?: string;
  exitCode?: number;
  running?: boolean;
  cancelled?: boolean;
  excludeFromContext?: boolean;
  /** Custom/summary. */
  customType?: string;
  label?: string;
  summary?: string;
  tokensBefore?: number;
  expanded?: boolean;
  /** Thứ tự trong mảng (giữ ổn định key). */
  index: number;
}

/** Trạng thái hiển thị tối thiểu mà view cần. */
export interface ControllerStatus {
  model: string;
  tokens: string;
  cwd: string;
  isProcessing: boolean;
  /** Phần trăm ngữ cảnh đã dùng, ví dụ "42%". */
  contextPercent?: string;
  /** Cấp độ suy nghĩ đang dùng. */
  thinkingLevel?: string;
  /** Model thực sự được route tới (virtual model). */
  routedModel?: string;
  /** Tên phiên. */
  sessionName?: string;
  /** Thống kê token/cache/cost cho footer đầy đủ. */
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: number;
    cacheHitPercent?: number;
  };
}

/** Chỉ báo trạng thái cho dock nhập liệu (working / reasoning / compaction / retry). */
export type IndicatorState =
  | { kind: "none" }
  | { kind: "working"; message: string }
  | { kind: "reasoning"; message: string }
  | { kind: "compaction"; reason?: string }
  | { kind: "retry"; attempt: number; maxAttempts: number; delayMs: number };

/** Cửa sổ phụ yêu cầu mở (model/session/settings/theme/thinking/help/login/tree/fork/trust). */
export interface OverlayRequest {
  kind:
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
  props?: Record<string, unknown>;
}

/** Một hàng trong bảng cài đặt (view chỉ render, controller sinh). */
export interface SettingRow {
  id: string;
  label: string;
  value: string;
  description?: string;
  /** Danh sách giá trị để xoay vòng; bỏ trống = chỉ hiển thị. */
  values?: string[];
}

/** Giao diện chủ đề tối thiểu controller cần để tô màu (không phụ thuộc tui/ink). */
export interface ThemeLike {
  fg(token: string, text: string): string;
  bg(token: string, text: string): string;
  bold(text: string): string;
  getThinkingBorderColor(level: string): (text: string) => string;
  getBashModeBorderColor(): (text: string) => string;
  appearance: "dark" | "light";
}

/** Trạng thái chương trình báo lên terminal qua OSC 7501 (không phụ thuộc tui/ink). */
export interface ProgramStatus {
  state: "idle" | "working" | "blocked" | "done" | "error" | "clear";
  app?: string;
  kind?: "permission" | "question" | "auth";
  message?: string;
}

/** Trạng thái hộp thoại chờ (blocked). */
export type BlockedStatus = { kind: NonNullable<ProgramStatus["kind"]>; message: string };

/** Sự kiện phiên tối thiểu cần cho báo cáo trạng thái. */
export interface StatusEvent {
  type: string;
  message?: { role?: string; stopReason?: string; errorMessage?: string };
  aborted?: boolean;
  errorMessage?: string;
  reason?: string;
}

/**
 * Terminal tối thiểu mà controller cần — chỉ để báo cáo trạng thái OSC 7501.
 * Không tham chiếu tui/ink: cả terminal thật (Ink) lẫn no-op (test/headless/Web)
 * đều thoả interface này.
 */
export interface ControllerTerminal {
  setProgramStatus(status: unknown): void;
}
/** Thông tin git cho footer. */
export interface GitInfo {
  /** Current branch name */
  branch: string;
  /** Whether there are uncommitted changes */
  dirty: boolean;
  /** Number of commits ahead of remote */
  ahead?: number;
  /** Number of commits behind remote */
  behind?: number;
}

/** Trạng thái extension hiện ở footer. */
export interface ExtensionStatus {
  /** Extension name */
  name: string;
  /** Whether extension is active */
  active: boolean;
  /** Optional status message */
  status?: string;
}

/** Snapshot dữ liệu footer — backend sinh, cả 2 UI chỉ render. */
export interface FooterData {
  /** Current git info (if in git repo) */
  git?: GitInfo;
  /** Active extensions */
  extensions: ExtensionStatus[];
  /** Session info */
  session?: {
    id: string;
    model: string;
    turns: number;
  };
  /** Custom key-value pairs */
  custom: Record<string, string>;
}

/** Thông tin phiên cho danh sách chọn phiên (backend sinh, UI chỉ render). */
export interface SessionInfo {
  id: string;
  name?: string;
  cwd?: string;
  /** Thời điểm sửa đổi gần nhất (ms). */
  modified?: number;
  /** Đường dẫn file phiên. */
  path?: string;
  /** Đường dẫn phiên cha (cho threaded view). */
  parentSessionPath?: string;
  /** Số lượng tin nhắn. */
  messageCount?: number;
  /** Tin nhắn đầu tiên (dùng làm preview). */
  firstMessage?: string;
}

/** Phạm vi danh sách phiên: thư mục hiện tại hoặc tất cả. */
export type SessionScope = "current" | "all";

/** Chế độ sắp xếp phiên. */
export type SessionSortMode = "threaded" | "recent" | "relevance";

/** Bộ lọc tên phiên. */
export type SessionNameFilter = "all" | "named";

/** Nút cây phiên cho hiển thị phân cấp. */
export interface SessionTreeNode {
  session: SessionInfo;
  children: SessionTreeNode[];
  latestActivity: number;
}

/** Nút làm phẳng để hiển thị với thông tin cấu trúc cây. */
export interface FlatSessionNode {
  session: SessionInfo;
  depth: number;
  isLast: boolean;
  /** Với mỗi cấp tổ tiên, có thêm anh chị em sau không. */
  ancestorContinues: boolean[];
}

/** Kết quả cây phiên cho UI hiển thị. */
export interface SessionTreeResult {
  /** Các nút gốc của cây (đã sắp xếp theo hoạt động gần nhất). */
  roots: SessionTreeNode[];
  /** Danh sách làm phẳng cho render (threaded mode). */
  flatNodes: FlatSessionNode[];
}
