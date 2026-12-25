// PlatformAdapter — các hành vi phụ thuộc NỀN TẢNG mà controller cần:
// thoát, tạm dừng ra nền, clipboard, editor ngoài, áp theme, đọc env/cwd.
//
// File này chỉ chứa INTERFACE + impl Node mặc định (được phép import node vì nó
// là impl) — KHÔNG import lớp UI (Ink): theme/RenderBus/ExternalEditor thuộc tầng
// UI, nên impl mặc định để chúng là no-op; Ink entry (main.ts) inject hành vi
// thật qua options.platform + options.themeApplier. Web/test có thể thay toàn bộ.

/** Tín hiệu hệ điều hành (dạng chuỗi để trung tính; Node nhận NodeJS.Signals). */
type OSSignal = string;

/** Kết quả mở editor ngoài. */
export interface ExternalEditorResult {
  /** true = editor chốt nội dung mới, áp dụng `content`. */
  ok: boolean;
  /** Nội dung sau khi editor đóng (chỉ khi ok). */
  content?: string;
  /** Thông báo thân thiện khi người dùng huỷ / editor thoát khác 0 (info toast). */
  message?: string;
  /** Lỗi nội bộ (impl ném hoặc tính năng không khả dụng). */
  error?: string;
}

export interface PlatformAdapter {
  /** Thư mục làm việc hiện tại. */
  cwd(): string;
  /** Đọc biến môi trường. */
  env(key: string): string | undefined;
  /** Thoát tiến trình với mã lỗi (shutdown()). */
  exit(code: number): void;
  /** Treo tiến trình ra nền (Ctrl+Z). Web = no-op. */
  suspend(): void;
  /** false khi nền tảng không hỗ trợ tạm dừng (Windows, Web). Mặc định = hỗ trợ. */
  supportsSuspend?(): boolean;
  /** Đăng ký handler tín hiệu (bt. SIGINT trong lúc treo). */
  onSignal(signal: OSSignal, listener: () => void): void;
  /** Đăng ký handler tín hiệu một lần (bt. SIGCONT khi tiếp tục). */
  onceSignal(signal: OSSignal, listener: () => void): void;
  /** Gỡ handler tín hiệu. */
  offSignal(signal: OSSignal, listener: () => void): void;
  /** Copy text ra clipboard; false nếu clipboard không khả dụng. */
  copyToClipboard(text: string): Promise<boolean>;
  /**
   * Xác nhận một hành động phá hủy dữ liệu (vd. xóa session). Trả về true nếu
   * người dùng đồng ý. Node impl dùng readline; Web impl có thể dùng confirm().
   */
  confirm(message: string): Promise<boolean>;
  /**
   * Mở editor ngoài với nội dung. `command` do caller resolve sẵn từ env.
   * Impl mặc định (Node) KHÔNG sở hữu logic editor Ink — trả lỗi; Ink entry
   * inject bản thật (editInExternalEditor) để giữ nguyên hành vi.
   */
  openExternalEditor(
    content: string,
    opts: { command?: string },
  ): Promise<ExternalEditorResult>;
  /** Áp chủ đề. Impl Node mặc định = no-op; Ink wiring dùng options.themeApplier. */
  applyTheme(name: string): void;
}

/** Copy text qua clipboard tiện ích sẵn có (không thuộc tầng UI/Ink). */
async function nodeCopyToClipboard(text: string): Promise<boolean> {
  const { writeClipboardText } = await import("../../../utils/clipboard.js");
  if (await writeClipboardText(text)) return true;
  // Fallback OSC52 cho terminal hỗ trợ (ví dụ Ink TUI trên terminal hiện đại).
  const { writeClipboardTextOSC52 } = await import("../../../utils/clipboard.js");
  return writeClipboardTextOSC52(text);
}

/** Impl mặc định cho Node (test/headless; Ink override phần editor/theme). */
export const nodePlatform: PlatformAdapter = {
  cwd: () => process.cwd(),
  env: (key) => process.env[key],
  exit: (code) => {
    process.exit(code);
  },
  suspend: () => {
    process.kill(0, "SIGTSTP");
  },
  supportsSuspend: () => process.platform !== "win32",
  onSignal: (signal, listener) => {
    process.on(signal as NodeJS.Signals, listener);
  },
  onceSignal: (signal, listener) => {
    process.once(signal as NodeJS.Signals, listener);
  },
  offSignal: (signal, listener) => {
    process.removeListener(signal as NodeJS.Signals, listener);
  },
  copyToClipboard: nodeCopyToClipboard,
  confirm: async (message: string): Promise<boolean> => {
    const { createInterface } = await import("node:readline");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const ans = await new Promise<string>((resolve) => {
        rl.question(`${message} (y/N): `, (ans: string) => {
          rl.close();
          resolve(ans.trim().toLowerCase());
        });
      });
      return ans === "y" || ans === "yes";
    } catch {
      return false;
    }
  },
  // Editor Ink thuộc tầng UI: impl trung tính không sở hữu, trả lỗi rõ ràng.
  // main.ts inject openExternalEditor thật (editInExternalEditor).
  openExternalEditor: async (_content, opts) => ({
    ok: false,
    error: `Editor ngoài không khả dụng ở nền tảng mặc định${opts.command ? ` (${opts.command})` : ""}.`,
  }),
  applyTheme: () => {
    // Theme/Ink do options.themeApplier ở tầng UI xử lý; mặc định no-op.
  },
};