// HTTP server — action dispatch + body/JSON helpers (tách từ http-server.ts,
// Iteration 116, phương án collaborator). dispatchAction* thuần: chỉ dùng
// controller được truyền vào, không giữ state server.
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import http from "http";
import type { InteractiveControllerLike } from "../interactive/controller-bridge.js";

const KILOBYTE = 1024;
/** Hard cap on request bodies: unbounded accumulation let any client OOM the agent process. */
export const MAX_BODY_BYTES = 10 * KILOBYTE * KILOBYTE; // 10MB

export function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

export function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;
    let aborted = false;
    req.on("data", (chunk: string) => {
      if (aborted) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY_BYTES) {
        aborted = true;
        reject(new Error(`Request body too large (limit ${MAX_BODY_BYTES} bytes)`));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (!aborted) resolve(body);
    });
    req.on("error", (err: Error) => {
      if (!aborted) reject(err);
    });
  });
}

/** Dispatch một hành động contract từ body {action, ...args}. */
export async function dispatchAction(c: InteractiveControllerLike, body: any): Promise<unknown> {
  const action = String(body?.action || "");

  for (const handler of [dispatchSimpleAction, dispatchEditorAction, dispatchSessionAction]) {
    // Lưu ý: KHÔNG dùng `??` — handler trả `null` cho action hợp lệ,
    // `??` sẽ coi null là chưa xử lý và rơi sang handler kế tiếp.
    const handled = await handler(c, action, body);
    if (handled !== undefined) return handled;
  }

  switch (action) {
    case "navigateTree":
      await c.navigateTree?.(String(body.entryId ?? ""));
      return null;
    case "fork":
      await c.fork?.(String(body.entryId ?? ""));
      return null;
    case "shutdown":
      await c.shutdownViaHook?.();
      return null;
    default: {
      const err = new Error(`Unknown action: ${action}`);
      (err as any).statusCode = 400;
      throw err;
    }
  }
}

/** Dispatch các hành động đơn giản (không cần return phức tạp). */
export async function dispatchSimpleAction(
  c: InteractiveControllerLike,
  action: string,
  body: any,
): Promise<unknown | undefined> {
  switch (action) {
    case "sendMessage":
      await c.sendMessage(String(body.text ?? ""));
      return null;
    case "runCommand":
      await c.runCommand(String(body.commandId ?? ""), body.args);
      return null;
    case "queueFollowUp":
      await c.queueFollowUp?.(String(body.text ?? ""));
      return null;
    case "restoreQueue":
      return c.restoreQueue?.() ?? 0;
    case "updateSetting":
      c.updateSetting?.(String(body.id ?? ""), String(body.value ?? ""));
      return null;
    case "handleCtrlC":
      c.handleCtrlC?.();
      return null;
    case "handleCtrlD":
      c.handleCtrlD?.();
      return null;
    case "handleCtrlZ":
      c.handleCtrlZ?.();
      return null;
    case "handleEscape":
      c.handleEscape?.();
      return null;
    case "cycleModel":
      await c.cycleModel?.(body.direction === "backward" ? "backward" : "forward");
      return null;
    default:
      return undefined;
  }
}

/** Dispatch các hành động liên quan trình chỉnh sửa và suy nghĩ. */
export async function dispatchEditorAction(
  c: InteractiveControllerLike,
  action: string,
  body: any,
): Promise<unknown | undefined> {
  switch (action) {
    case "cycleThinkingLevel":
      c.cycleThinkingLevel?.();
      return null;
    case "toggleToolExpansion":
      c.toggleToolExpansion?.();
      return null;
    case "toggleThinkingBlock":
      c.toggleThinkingBlock?.();
      return null;
    case "openExternalEditor":
      await c.openExternalEditor?.();
      return null;
    case "pasteFromClipboard":
      c.pasteFromClipboard?.(Array.isArray(body.files) ? body.files : [], String(body.text ?? ""));
      return null;
    default:
      return undefined;
  }
}

/** Dispatch các hành động liên quan phiên và API key. */
export async function dispatchSessionAction(
  c: InteractiveControllerLike,
  action: string,
  body: any,
): Promise<unknown | undefined> {
  switch (action) {
    case "setSessionScope":
      await c.setSessionScope?.(body.scope === "all" ? "all" : "current");
      return null;
    case "setApiKey":
      await c.setApiKey?.(String(body.provider ?? ""), String(body.apiKey ?? ""));
      return null;
    case "removeApiKey":
      await c.removeApiKey?.(String(body.provider ?? ""));
      return null;
    default:
      return undefined;
  }
}