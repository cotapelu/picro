// Interactive App - Ink UI entry point

// Chỉ chứa React/Ink UI, không chứa backend logic.
// Nhận runtime và controller từ bên ngoài.
// Bắt chước nguyên tắc pi-mono InteractiveMode: chạy TUI fullscreen,
// fallback sang readline khi stdin không phải raw-mode TTY.

import readline from "node:readline";
import { render } from "ink";
import { App } from "./App.js";
import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { InteractiveControllerLike } from "./controller-bridge.js";
import { formatProgramStatus } from "./core/ProgramStatus.js";
import { getLogger } from '../../observability/logger.js';
const logger = getLogger('picro');

export interface InteractiveAppProps {
  runtime: AgentSessionRuntimeInterface;
  /** Cầu nối duy nhất tới logic app (xem controller-bridge.ts). */
  controller: InteractiveControllerLike;
  /** Tin nhắn ban đầu (từ CLI @file / prompt / messages). Gửi sau khi TUI mount. */
  initialMessages?: string[];
}

/** Đảm bảo các method tuỳ chọn của seam luôn gọi được (test/mock có thể thiếu). */
function withOptionalMethods(controller: InteractiveControllerLike): InteractiveControllerLike {
  const c = controller as InteractiveControllerLike & Record<string, unknown>;
  const noop = (): void => { /* intentional no-op: optional controller method not implemented in fallback mode */ };
  const defaults: Record<string, () => unknown> = {
    getQueue: () => ({ steering: [], followUp: [] }),
    queueFollowUp: async () => { /* no-op: fallback mode has no queue */ },
    restoreQueue: () => 0,
    loadTranscript: noop,
    updateSetting: noop,
    getHistory: () => [],
    getTranscript: () => [],
    runCommand: async () => { /* no-op: fallback mode cannot run commands */ },
    onOverlayRequest: noop,
    onOverlayClose: noop,
    onIndicator: noop,
    onShutdown: noop,
    onEditorCallbacks: noop,
    onMessage: noop,
    onStatusChange: noop,
    setTerminal: noop,
    dispose: noop,
  };
  for (const [key, fn] of Object.entries(defaults)) {
    if (typeof c[key] !== "function") c[key] = fn;
  }
  return controller;
}

/**
 * Adapter terminal tối thiểu cho báo cáo trạng thái OSC 7501.
 *
 * Ink tự lo phần render nên không có ProcessTerminal; reporter chỉ cần đúng một
 * method `setProgramStatus`, và `formatProgramStatus` trả về chuỗi escape để
 * ghi thẳng ra stdout. Terminal không hỗ trợ thì bỏ qua êm (không crash).
 */
function createStatusTerminal(): { setProgramStatus: (status: unknown) => void } {
  return {
    setProgramStatus: (status: unknown) => {
      try {
        process.stdout.write(formatProgramStatus(status as Parameters<typeof formatProgramStatus>[0]));
      } catch {
        // Terminal đã đóng hoặc không nhận escape: bỏ qua.
      }
    },
  };
}

/**
 * Chế độ nhập liệu đơn giản (readline) khi stdin không phải raw-mode TTY.
 * Ink không khởi động được, nên dùng readline thuần để người dùng vẫn nhập liệu.
 * Gõ xong nhấn Enter để gửi tin nhắn.
 */
function createFallbackRepl(): ReturnType<typeof readline.createInterface> {
  return readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "> ",
  });
}

function handleFallbackMessage(
  controller: InteractiveControllerLike,
  printedCountRef: { current: number },
): void {
  controller.onMessage((msgs) => {
    const fresh = msgs.slice(printedCountRef.current);
    printedCountRef.current = msgs.length;
    for (const message of fresh) {
      if (message.role === "assistant" && message.content.trim()) {
        logger.info(`\nAssistant: ${message.content}\n`);
      }
    }
  });
}

async function sendInitialMessages(
  controller: InteractiveControllerLike,
  initialMessages: string[] | undefined,
): Promise<void> {
  if (initialMessages?.length) {
    for (const msg of initialMessages) {
      await controller.sendMessage(msg).catch((error: unknown) => {
        logger.error(`\nLỗi: ${error instanceof Error ? error.message : String(error)}\n`);
      });
    }
  }
}

function handleFallbackLine(
  controller: InteractiveControllerLike,
  rl: ReturnType<typeof readline.createInterface>,
  line: string,
): void {
  const text = line.trim();
  if (text === "") {
    rl.prompt();
    return;
  }
  if (text === "exit" || text === "quit") {
    rl.close();
    return;
  }
  void controller.sendMessage(text).catch((error: unknown) => {
    logger.error(`\nLỗi: ${error instanceof Error ? error.message : String(error)}\n`);
  });
  rl.prompt();
}

function handleFallbackClose(controller: InteractiveControllerLike): void {
  logger.info("\nTạm biệt!");
  controller.dispose?.();
  process.exit(0);
}

function startFallbackRepl(props: InteractiveAppProps): void {
  const { controller } = props;

  const rl = createFallbackRepl();
  const printedCountRef = { current: 0 };

  handleFallbackMessage(controller, printedCountRef);
  void sendInitialMessages(controller, props.initialMessages);

  rl.prompt();

  rl.on("line", (line: string) => {
    handleFallbackLine(controller, rl, line);
  });

  rl.on("close", () => {
    handleFallbackClose(controller);
  });
}

function createInteractiveAppInstance(props: InteractiveAppProps): ReturnType<typeof render> {
  const controller = withOptionalMethods(props.controller);
  controller.setTerminal?.(createStatusTerminal());
  return render(
    <App
      runtime={props.runtime}
      controller={controller}
      initialMessages={props.initialMessages}
    />,
    {
      exitOnCtrlC: false,
      stdout: process.stdout,
      incrementalRendering: true,
    }
  );
}

function setupShutdownHandler(controller: InteractiveControllerLike, instance: ReturnType<typeof render>): void {
  if (!controller.onShutdown) return;
  controller.onShutdown(() => {
    try {
      instance.unmount();
    } catch {
      // unmount có thể throw nếu render đã hỏng.
    }
    try {
      controller.dispose?.();
    } catch {
      // dispose là best-effort.
    }
    process.exit(0);
  });
}

function setupProcessExitHandlers(stop: () => void): void {
  process.once("exit", stop);
  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      stop();
      process.exit(0);
    });
  }
}

export function startInteractiveApp(props: InteractiveAppProps): void {
  // Ink yêu cầu stdin là raw-mode TTY. Nếu không, fallback sang readline REPL
  // thay vì crash lặng (giống pi-mono xử lý dead terminal).
  if (!process.stdin.isTTY) {
    startFallbackRepl(props);
    return;
  }

  try {
    const instance = createInteractiveAppInstance(props);
    const controller = withOptionalMethods(props.controller);

    setupShutdownHandler(controller, instance);

    const stop = () => {
      try {
        instance.unmount();
      } catch {
        // unmount có thể throw nếu render đã hỏng.
      }
      try {
        controller.dispose?.();
      } catch {
        // dispose là best-effort.
      }
    };
    setupProcessExitHandlers(stop);
  } catch (err: any) {
    logger.error(`\nKhông khởi động được Ink UI: ${err?.message || err}\n`);
    logger.error("Chuyển sang chế độ nhập liệu đơn giản (readline)...\n");
    startFallbackRepl(props);
  }
}
