// InteractiveMode - bộ điều phối chế độ tương tác (LOGIC THUẬN, không JSX)
/**
 * @deprecated Sử dụng `InteractiveController` (`src/modes/interactive/interactive-controller.ts`) thay thế.
 * File này giữ nguyên vì quy dự án cấm xóa code; không còn được import/maintain mới.
 */

// Bắt chước nguyên tắc pi-mono modes/interactive/interactive-mode.ts:
//   - Giữ runtimeHost, terminal, reporter; các container do tầng view giữ
//   - init(): bật terminal (raw mode + Kitty + paste), đăng ký sự kiện phiên
//   - run(): vòng lặp chính getUserInput -> session.prompt
//   - handleEvent(): agent_start/message_*/tool_*/compaction_*/agent_settled
//   - showStatus/showError/showWarning: hàng trạng thái gộp liền kề
//   - Hủy: Ctrl+C hai lần, Ctrl+D khi rỗng, /quit, SIGTERM/SIGHUP,
//     terminal chết (EIO/EPIPE/ENOTCONN/ENOTTY)
// Tầng view (Ink) nằm ở src/tui/ink; file này không chứa JSX.
// Port sang TS thuần, khong copy code truc iep.

const DOUBLE_CTRL_C_WINDOW_MS = 500;
const KEEP_ALIVE_INTERVAL_EXPONENT = 30;
const KEEP_ALIVE_INTERVAL_MS = 2 ** KEEP_ALIVE_INTERVAL_EXPONENT;
const DRAIN_INPUT_TIMEOUT_MS = 1000;
const EXIT_CODE_STREAM_ERROR = 129;

import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { Model } from "../../llm/types.js";
import { createAgentSessionRuntime, type CreateAgentSessionRuntimeFactory } from "../../runtime/agent-session-runtime.js";
import { getAgentDir } from "../../config.js";
import { InteractiveController } from "./interactive-controller.js";
import { ProgramStatusReporter } from "../../tui/ink/core/ProgramStatusReporter.js";
import { ProcessTerminal } from "../../tui/ink/core/Terminal.js";
import { refreshModelCatalogs } from "../../tui/ink/core/ModelCatalogRefresh.js";
import { requestRenderBus } from "../../tui/ink/core/RenderBus.js";
import { getLogger } from '../../observability/logger.js';
const logger = getLogger('picro');

export interface InteractiveModeOptions {
  cwd?: string;
  agentDir?: string;
  model?: Model | string;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  createRuntime?: CreateAgentSessionRuntimeFactory;
  title?: string;
  initialMessage?: string;
  verbose?: boolean;
  /** Chế độ giao diện: "compact" (mặc định) hoặc "full". */
  layout?: "compact" | "full";
}

/** Dòng trạng thái chờ render, do tầng view đọc qua drainStatus(). */
export interface StatusEntry {
  id: string;
  message: string;
  kind: "status" | "error" | "warning";
}

export class InteractiveMode {
  private runtime!: AgentSessionRuntimeInterface;
  private controller!: InteractiveController;
  private readonly terminal: ProcessTerminal;
  private readonly programStatus: ProgramStatusReporter;
  private options: InteractiveModeOptions;

  private isInitialized = false;
  private lastSigintTime = 0;
  private pendingStatus: StatusEntry[] = [];
  private onInputCallback: ((text: string) => void) | undefined;
  private pendingUserInputs: string[] = [];
  private unsubscribe: (() => void) | undefined;
  private shutdownRequested = false;

  constructor(options: InteractiveModeOptions = {}) {
    this.options = options;
    this.terminal = new ProcessTerminal("");
    this.programStatus = new ProgramStatusReporter(
      () => this.terminal,
      () => undefined,
    );
  }

  // ==========================================================================
  // Vòng đời
  // ==========================================================================

  async start(): Promise<void> {
    const cwd = this.options.cwd || process.cwd();
    const agentDir = this.options.agentDir || getAgentDir();
    // Trước đây ở đây có factory mặc định trả { session: null, services: null } —
    // chỉ để qua type và không ai đọc (createAgentSessionRuntime chỉ merge
    // result.diagnostics). optional param + guard sẵn có cho kết quả giống hệt.
    this.runtime = await createAgentSessionRuntime(this.options.createRuntime, {
      cwd,
      agentDir,
      model: this.options.model,
      thinkingLevel: this.options.thinkingLevel,
    });
    this.controller = new InteractiveController({ runtime: this.runtime });
  }

  /** Bật terminal, đăng ký sự kiện, sẵn sàng nhận phím. */
  async init(): Promise<void> {
    if (this.isInitialized) return;
    this.registerSignalHandlers();

    this.terminal.start(
      (data: string) => this.handleTerminalInput(data),
      () => requestRenderBus.publish(),
    );
    this.subscribeToSession();
    this.isInitialized = true;
    requestRenderBus.publish();
  }

  /** Điểm vào chính: chạy UI rồi lặp chờ người dùng nhập. */
  async run(): Promise<void> {
    await this.init();

    if (this.options.initialMessage) {
      try {
        await this.controller.sendMessage(this.options.initialMessage);
      } catch (error: unknown) {
        this.showError(error instanceof Error ? error.message : String(error));
      }
    }

    while (true) {
      const userInput = await this.getUserInput();
      try {
        await this.controller.sendMessage(userInput);
      } catch (error: unknown) {
        this.showError(error instanceof Error ? error.message : String(error));
      }
    }
  }

  /** Chờ người dùng nhập; input hàng đợi được ưu tiên. */
  getUserInput(): Promise<string> {
    const queued = this.pendingUserInputs.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise<string>((resolve) => {
      this.onInputCallback = (text: string) => {
        this.onInputCallback = undefined;
        resolve(text);
      };
    });
  }

  /** Nhận văn bản từ ô nhập (tầng view gọi vào đây). */
  handleSubmit(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (this.onInputCallback) {
      this.onInputCallback(trimmed);
      return;
    }
    this.pendingUserInputs.push(trimmed);
  }

  /**
   * Ctrl+C: lần đầu XÓA ô nhập, hai lần liên tiếp thì thoát.
   *
   * Bản cũ không làm gì ở lần đầu ngoài xin render lại — người dùng nhấn Ctrl+C
   * không thấy phản hồi nào (pi-mono gọi clearEditor() và cập nhật trạng thái).
   */
  handleCtrlC(): void {
    const now = Date.now();
    if (now - this.lastSigintTime < DOUBLE_CTRL_C_WINDOW_MS) {
      void this.shutdown();
      return;
    }
    this.lastSigintTime = now;
    this.clearEditor();
  }

  /** Xóa nội dung ô nhập (controller giữ state editor). */
  private clearEditor(): void {
    this.controller.clearEditor?.();
    requestRenderBus.publish();
  }

  /** Ctrl+D: chỉ thoát khi ô nhập rỗng (CustomEditor của pi-mono bắt buộc vậy). */
  handleCtrlD(): void {
    if ((this.controller.getEditorText?.() ?? "").trim().length === 0) {
      void this.shutdown();
    }
  }

  /** Ctrl+Z: tạm dừng tiến trình ra nền, khôi phục terminal khi tiếp tục. */
  handleCtrlZ(): void {
    if (process.platform === "win32") {
      this.showStatus("Tạm dừng ra nền không hỗ trợ trên Windows");
      return;
    }
    // Keep-alive giữ Node event loop sống trong lúc tiến trình bị treo (SIGTSTP);
    // ignoreSigint chặn Ctrl+C đến khi SIGCONT nhận lại tiến trình.
    const keepAlive = setInterval(() => { /* keep Node event loop alive while suspended */ }, KEEP_ALIVE_INTERVAL_MS);
    const ignoreSigint = () => { /* intentional: block SIGINT while suspended */ };
    process.on("SIGINT", ignoreSigint);
    process.once("SIGCONT", () => {
      clearInterval(keepAlive);
      process.removeListener("SIGINT", ignoreSigint);
      requestRenderBus.publish();
    });
    try {
      this.stop();
      process.kill(0, "SIGTSTP");
    } catch {
      clearInterval(keepAlive);
      process.removeListener("SIGINT", ignoreSigint);
      throw new Error("Không tạm dừng được tiến trình");
    }
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.programStatus.report();
    this.terminal.stop();
    // Sau khi tắt raw mode, dữ liệu còn trong buffer stdin (ví dụ Ctrl+D người
    // dùng vừa gõ) sẽ bị shell đọc lại và có thể đóng phiên shell cha — pi-mono
    // chủ động pause stdin để chặn race này.
    try {
      process.stdin.pause();
    } catch {
      // stdin có thể đã đóng.
    }
  }

  async shutdown(): Promise<void> {
    await this.terminal.drainInput(DRAIN_INPUT_TIMEOUT_MS);
    this.stop();
    process.exit(0);
  }

  // ==========================================================================
  // Sự kiện phiên
  // ==========================================================================

  private subscribeToSession(): void {
    this.unsubscribe = this.controller.subscribeEvents((event: unknown) => this.handleEvent(event as { type: string; [key: string]: unknown }));
  }

  handleEvent(event: { type: string; [key: string]: unknown }): void {
    this.programStatus.handleEvent(event);
    this.handleSessionEvent(event);
  }

  private handleSessionEvent(event: { type: string; [key: string]: unknown }): void {
    if (this.isRenderEvent(event.type)) {
      requestRenderBus.publish();
      if (event.type === "agent_settled") void this.checkShutdownRequested();
      return;
    }
    if (event.type === "error") {
      const message = typeof event['message'] === "string" ? event['message'] : "Lỗi";
      this.showError(message);
    }
  }

  private isRenderEvent(type: string): boolean {
    return [
      "agent_start", "message_start", "message_update", "message_end",
      "tool_execution_start", "tool_execution_update", "tool_execution_end",
      "queue_update", "compaction_start", "compaction_end",
      "agent_end", "agent_settled",
    ].includes(type);
  }

  private handleTerminalInput(data: string): void {
    // Tầng view (MessageInput) nhận phím trực tiếp; đây chỉ nhận dữ liệu
    // không thuộc về component đang focus, ví dụ trả lời màu terminal.
    if (data.startsWith("\x1b]10;") || data.startsWith("\x1b]11;")) {
      requestRenderBus.publish();
    }
  }

  // ==========================================================================
  // Hàng trạng thái
  // ==========================================================================

  private showStatus(message: string): void {
    this.pendingStatus.push({ id: `st-${Date.now()}`, message, kind: "status" });
    requestRenderBus.publish();
  }

  private showError(message: string): void {
    this.pendingStatus.push({ id: `er-${Date.now()}`, message, kind: "error" });
    requestRenderBus.publish();
  }

  /** Lấy và xóa các dòng trạng thái chờ render. */
  drainStatus(): StatusEntry[] {
    const drained = [...this.pendingStatus];
    this.pendingStatus = [];
    return drained;
  }

  /** Làm mới danh mục mô hình (gộp các lần gọi đồng thời). */
  refreshCatalogs(signal: AbortSignal): Promise<unknown> {
    const runtime = this.runtime as unknown as {
      services?: { modelRuntime?: Parameters<typeof refreshModelCatalogs>[0] };
    };
    const modelRuntime = runtime.services?.modelRuntime;
    if (!modelRuntime) return Promise.resolve(undefined);
    return refreshModelCatalogs(modelRuntime, signal);
  }

  // ==========================================================================
  // Hủy ứng dụng
  // ==========================================================================

  private async checkShutdownRequested(): Promise<void> {
    if (this.shutdownRequested) await this.shutdown();
  }

  private registerSignalHandlers(): void {
    const onSignal = () => {
      void this.shutdown();
    };
    process.prependListener("SIGTERM", onSignal);
    if (process.platform !== "win32") process.prependListener("SIGHUP", onSignal);

    // Terminal chết không phải crash: khôi phục rồi thoát.
    const onStreamError = (error: Error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EIO" || code === "EPIPE" || code === "ENOTCONN" || code === "ENOTTY") {
        process.exit(EXIT_CODE_STREAM_ERROR);
      }
    };
    process.stdin.on("error", onStreamError);
    process.stdout.on("error", onStreamError);
    process.stderr.on("error", onStreamError);

    const onUncaught = (error: Error) => {
      try {
        this.stop();
      } catch {
        // Bỏ qua lỗi khôi phục.
      }
      logger.error("picro thoát do lỗi không bắt được:", { error: error });
      process.exit(1);
    };
    process.prependListener("uncaughtException", onUncaught);
  }
}

/** Chạy chế độ tương tác trực tiếp (không cần App). */
export async function runInteractiveMode(options: InteractiveModeOptions = {}): Promise<void> {
  const mode = new InteractiveMode(options);
  await mode.start();
}
