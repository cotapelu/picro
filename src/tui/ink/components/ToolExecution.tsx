// ToolExecution - hiển thị lời gọi và kết quả công cụ (gọn, không viền)
// Bắt chước nguyên tắc pi-mono (bash-execution.ts / tool-execution.ts):
//   - Một dòng header: trạng thái + tên tool + args
//   - Output preview thụt lề, tối đa FALLBACK_PREVIEW_LINES dòng khi thu gọn
//   - Ctrl+T để mở rộng; lỗi hiện rõ với icon và gợi ý khắc phục
// Port sang Ink TSX.

import React, { useEffect, useMemo, useState } from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { VisualLinePreview } from "../../../ui-shared/text/visual-truncate.js";
import { truncateToWidth } from "../core/index.js";
import { getToolRenderers } from "../../../ui-shared/tool-render/tool-renderers.js";
import { formatToolCallWithArgs, type ToolCallFormatTheme } from "../../../ui-shared/tool-render/tool-call-format.js";
import { Image } from "./Image.js";
import { StatusIndicator } from "./StatusIndicator.js";
import { useElapsedMs } from "./use-elapsed-ms.js";

const FALLBACK_PREVIEW_LINES = 10;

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
  renderCall?: (args: unknown, theme: unknown, context: ToolRenderContext) => string;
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
function textOf(result: ToolExecutionProps["result"]): string {
  if (!result) return "";
  return result.content
    .filter((c) => c.type === "text" && c.text)
    .map((c) => c.text ?? "")
    .join("\n");
}

export const ToolExecution: React.FC<ToolExecutionProps> = ({
  toolName,
  toolCallId,
  args,
  renderers,
  result,
  executionStarted = false,
  argsComplete = false,
  expanded = false,
  showImages = true,
  outputPad = 1,
  width = 80,
}) => {
  const t = getTheme();
  const isPartial = result === undefined;
  const isError = result?.isError ?? false;
  const isRunning = isPartial && executionStarted;
  const elapsedMs = useElapsedMs(isRunning);
  const formatTheme = useMemo(() => makeFormatTheme(), []);
  const [previewRendered, setPreviewRendered] = useState<string[]>([]);

  const context: ToolRenderContext = {
    args,
    toolCallId,
    executionStarted,
    argsComplete,
    isPartial,
    expanded,
    showImages,
    isError,
    durationMs: result?.durationMs,
    outputPad,
  };

  const outputText = textOf(result);
  const preview = useMemo(
    () =>
      new VisualLinePreview({
        text: "",
        maxVisualLines: FALLBACK_PREVIEW_LINES,
        keep: "end",
        formatHint: (hidden) => t.fg("muted", `… (+${hidden} dòng, Ctrl+T để mở rộng)`),
        expanded,
      }),
    [t, expanded],
  );
  // Đẩy text vào preview qua effect (không đẩy trong render để tránh side effect React).
  useEffect(() => {
    preview.setText(outputText);
    preview.invalidate();
    setPreviewRendered(preview.render(width));
  }, [outputText, width, expanded, preview]);

  // --- Header line (status icon + tool name + args) ---
  const callBody = (() => {
    try {
      if (renderers?.renderCall) {
        return renderers.renderCall(args, undefined, context);
      }
      const specific = getToolRenderers(toolName);
      if (specific?.renderCall) {
        return specific.renderCall(args, undefined, context);
      }
    } catch {
      // renderer lỗi -> fallback chung
    }
    return formatToolCallWithArgs(toolName, args, formatTheme, expanded);
  })();

  const statusIcon = isPartial ? (executionStarted ? "⠋" : "○") : isError ? "✗" : "✓";
  const statusColor = isPartial ? "warning" : isError ? "error" : "success";
  const icon = t.fg(statusColor as never, statusIcon);
  const headerLine = truncateToWidth(callBody, Math.max(10, width - outputPad * 2 - 2), "…");

  const durationText =
    !isPartial && result?.durationMs !== undefined ? ` ${t.fg("dim", `(${result.durationMs}ms)`)}` : "";

  // --- Result body ---
  const resultBody = (() => {
    if (!result) return undefined;
    if (renderers?.renderResult) {
      try {
        return renderers.renderResult(
          { content: result.content, details: result.details },
          { expanded, isPartial },
          t,
          context,
        );
      } catch {
        // rơi về dự phòng bên dưới
      }
    }
    if (!outputText) return undefined;
    return expanded ? outputText : previewRendered.join("\n");
  })();

  const images = result?.content.filter((c) => c.type === "image" && c.data && c.mimeType) ?? [];

  return (
    <Box flexDirection="column">
      {/* Header: trạng thái + tool name + args */}
      <Text>{`${t.fg("dim", " ".repeat(outputPad))}${icon} ${headerLine}${durationText}`}</Text>
      {/* Spinner + thời gian khi tool đang chạy */}
      {isRunning ? (
        <Box flexDirection="row" paddingLeft={outputPad + 2}>
          <StatusIndicator kind="working" message={`Đang chạy… ${(elapsedMs / 1000).toFixed(1)}s`} />
        </Box>
      ) : null}
      {/* Output (preview hoặc full) */}
      {resultBody
        ? resultBody.split("\n").map((line, i) => (
            <Text key={`out-${i}`}>{`${" ".repeat(outputPad + 2)}${t.fg("toolOutput", line)}`}</Text>
          ))
        : null}
      {/* Thông báo lỗi rõ ràng, actionable */}
      {isError ? (
        <Text>{`${" ".repeat(outputPad + 2)}${t.fg("error", "✗ Thất bại — xem output phía trên để biết nguyên nhân và cách khắc phục")}`}</Text>
      ) : null}
      {showImages
        ? images.map((img, i) => (
            <Box key={`img-${i}`} flexDirection="column" paddingLeft={outputPad + 2}>
              <Image base64Data={img.data!} mimeType={img.mimeType!} maxWidthCells={60} />
            </Box>
          ))
        : null}
    </Box>
  );
};
