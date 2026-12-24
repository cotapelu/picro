// ToolExecution - Helper functions
// Pure logic extracted from ToolExecution.tsx

import { getTheme } from "../theme/index.js";
import { getToolRenderers } from "../../../ui-shared/tool-render/tool-renderers.js";
import { formatToolCallWithArgs, type ToolCallFormatTheme } from "../../../ui-shared/tool-render/tool-call-format.js";
export type { ToolCallFormatTheme } from "../../../ui-shared/tool-render/tool-call-format.js";

export interface ToolRenderContext {
  args: unknown;
  toolCallId: string;
  executionStarted: boolean;
  argsComplete: boolean;
  isPartial: boolean;
  expanded: boolean;
  showImages: boolean;
  isError: boolean;
  durationMs?: number;
  outputPad: number;
}

export interface ToolRenderers {
  renderCall?: (args: unknown, theme: unknown, context: ToolRenderContext, toolName?: string) => string;
  renderResult?: (
    result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; details?: unknown },
    options: { expanded: boolean; isPartial: boolean },
    theme: unknown,
    context: ToolRenderContext,
  ) => string;
}

export interface ToolExecutionProps {
  toolName: string;
  toolCallId: string;
  args: unknown;
  renderers?: ToolRenderers;
  result?: {
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    details?: unknown;
    isError: boolean;
    durationMs?: number;
  };
  executionStarted?: boolean;
  argsComplete?: boolean;
  expanded?: boolean;
  showImages?: boolean;
  outputPad?: number;
  cwd?: string;
  width?: number;
}

/** Theme adapter cho formatToolCallWithArgs (kiểu Ink: fg(token, text)). */
function makeFormatTheme(): ToolCallFormatTheme {
  const t = getTheme();
  return {
    fg: (token, text) => t.fg(token as never, text),
    bold: (text) => t.bold(text),
  };
}

/** Lấy phần text thuần từ kết quả. */
export function textOf(result: ToolExecutionProps["result"]): string {
  if (!result) return "";
  return result.content
    .filter((c) => c.type === "text" && c.text)
    .map((c) => c.text ?? "")
    .join("\n");
}

export function buildRenderContext(props: ToolExecutionProps): ToolRenderContext {
  return {
    args: props.args,
    toolCallId: props.toolCallId,
    executionStarted: props.executionStarted ?? false,
    argsComplete: props.argsComplete ?? false,
    isPartial: props.result === undefined,
    expanded: props.expanded ?? false,
    showImages: props.showImages ?? true,
    isError: props.result?.isError ?? false,
    durationMs: props.result?.durationMs,
    outputPad: props.outputPad ?? 1,
  };
}

export function buildCallBody(
  toolName: string,
  args: unknown,
  context: ToolRenderContext,
  renderers: ToolRenderers | undefined,
  formatTheme: ToolCallFormatTheme,
  expanded: boolean,
): string {
  try {
    if (renderers?.renderCall) {
      return renderers.renderCall(args, undefined, context, toolName);
    }
    const specific = getToolRenderers(toolName);
    if (specific?.renderCall) {
      return specific.renderCall(args, undefined, context, toolName);
    }
  } catch {
    // renderer lỗi -> fallback chung
  }
  return formatToolCallWithArgs(toolName, args, formatTheme, expanded);
}

export function buildStatusIcon(isPartial: boolean, executionStarted: boolean, isError: boolean): { icon: string; color: "warning" | "error" | "success" } {
  if (isPartial) return { icon: executionStarted ? "⠋" : "○", color: "warning" };
  return isError ? { icon: "✗", color: "error" } : { icon: "✓", color: "success" };
}

export function buildResultBody(
  result: ToolExecutionProps["result"],
  expanded: boolean,
  previewRendered: string[],
  outputText: string,
  renderers: ToolRenderers | undefined,
  context: ToolRenderContext,
  theme: ReturnType<typeof getTheme>,
): string | undefined {
  if (!result) return undefined;
  if (renderers?.renderResult) {
    try {
      return renderers.renderResult(
        { content: result.content, details: result.details },
        { expanded, isPartial: false },
        theme,
        context,
      );
    } catch {
      // rơi về dự phòng bên dưới
    }
  }
  if (!outputText) return undefined;
  return expanded ? outputText : previewRendered.join("\n");
}

export function filterImages(result: ToolExecutionProps["result"]): Array<{ type: string; data?: string; mimeType?: string }> {
  if (!result) return [];
  return result.content.filter((c) => c.type === "image" && c.data && c.mimeType);
}

export function getFormatTheme(): ToolCallFormatTheme {
  return makeFormatTheme();
}
