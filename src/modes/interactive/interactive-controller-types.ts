// SPDX-License-Identifier: Apache-2.0

/**
 * Shared controller types (ChatMessage/RuntimeStatus/ToastItem/ModalState/
 * InteractiveControllerOptions) extracted from interactive-controller-base.ts
 * (iteration 131 slice 6 — God Object split). interactive-controller-base.ts
 * re-exports these so existing `import type { X } from '...-base.js'` consumers
 * keep working unchanged (type-only — erased at runtime, no import cycle).
 */
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { EnvReader } from './utils/env.js';
import type { FileSystemAdapter } from './utils/fs.js';
import type { PlatformAdapter } from './utils/platform.js';
import type { ThemeLike } from './types.js';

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
