// ToolExecution - hiển thị lời gọi và kết quả công cụ (gọn, không viền)
// Bắt chước nguyên tắc pi-mono (bash-execution.ts / tool-execution.ts):
//   - Một dòng header: trạng thái + tên tool + args
//   - Output preview thụt lề, tối đa FALLBACK_PREVIEW_LINES dòng khi thu gọn
//   - Ctrl+T để mở rộng; lỗi hiện rõ với icon và gợi ý khắc phục
// Port sang Ink TSX.

import React, { useMemo } from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { VisualLinePreview } from "../../../ui-shared/text/visual-truncate.js";
import { truncateToWidth } from "../core/index.js";
import { Image } from "./Image.js";
import { StatusIndicator } from "./StatusIndicator.js";
import { useElapsedMs } from "./use-elapsed-ms.js";
import { TOOL_EXECUTION_DEFAULT_WIDTH, TOOL_EXECUTION_FALLBACK_PREVIEW_LINES } from "../../../ui-shared/constants.js";
import {
  ToolExecutionProps,
  ToolRenderContext,
  ToolRenderers,
  type ToolCallFormatTheme,
  textOf,
  buildRenderContext,
  buildCallBody,
  buildStatusIcon,
  buildResultBody,
  filterImages,
  getFormatTheme,
} from "./ToolExecutionHelpers.js";

const MS_PER_SECOND = 1000;

export * from "./ToolExecutionHelpers.js";

interface HeaderLineProps {
  toolName: string;
  args: unknown;
  context: ToolRenderContext;
  renderers: ToolRenderers | undefined;
  formatTheme: ToolCallFormatTheme;
  expanded: boolean;
  width: number;
  outputPad: number;
}

function HeaderLine({
  toolName,
  args,
  context,
  renderers,
  formatTheme,
  expanded,
  width,
  outputPad,
}: HeaderLineProps) {
  const t = getTheme();
  const callBody = buildCallBody(toolName, args, context, renderers, formatTheme, expanded);
  const { icon, color } = buildStatusIcon(context.isPartial, context.executionStarted, context.isError);
  const statusIcon = t.fg(color, icon);
  const headerLine = truncateToWidth(callBody, Math.max(10, width - outputPad * 2 - 2), "…");
  const durationText =
    !context.isPartial && context.durationMs !== undefined ? ` ${t.fg("dim", `(${context.durationMs}ms)`)}` : "";
  return <Text>{`${t.fg("dim", " ".repeat(outputPad))}${statusIcon} ${headerLine}${durationText}`}</Text>;
}

interface SpinnerProps {
  isRunning: boolean;
  elapsedMs: number;
  outputPad: number;
}

function Spinner({ isRunning, elapsedMs, outputPad }: SpinnerProps) {
  if (!isRunning) return null;
  return (
    <Box flexDirection="row" paddingLeft={outputPad + 2}>
      <StatusIndicator kind="working" message={`Đang chạy… ${(elapsedMs / MS_PER_SECOND).toFixed(1)}s`} />
    </Box>
  );
}

interface OutputLinesProps {
  resultBody: string | undefined;
  outputPad: number;
}

function OutputLines({ resultBody, outputPad }: OutputLinesProps) {
  if (!resultBody) return null;
  return (
    <>
      {resultBody.split("\n").map((line, i) => (
        <Text key={`out-${i}`}>{`${" ".repeat(outputPad + 2)}${getTheme().fg("toolOutput", line)}`}</Text>
      ))}
    </>
  );
}

interface ErrorMessageProps {
  isError: boolean;
  outputPad: number;
}

function ErrorMessage({ isError, outputPad }: ErrorMessageProps) {
  if (!isError) return null;
  return (
    <Text>{`${" ".repeat(outputPad + 2)}${getTheme().fg("error", "✗ Thất bại — xem output phía trên để biết nguyên nhân và cách khắc phục")}`}</Text>
  );
}

interface ImagesProps {
  images: Array<{ type: string; data?: string; mimeType?: string }>;
  outputPad: number;
  showImages: boolean;
}

function Images({ images, outputPad, showImages }: ImagesProps) {
  if (!showImages) return null;
  return (
    <>
      {images.map((img, i) => {
        if (img.data === undefined || img.mimeType === undefined) return null;
        return (
          <Box key={`img-${i}`} flexDirection="column" paddingLeft={outputPad + 2}>
            <Image base64Data={img.data} mimeType={img.mimeType} maxWidthCells={60} />
          </Box>
        );
      })}
    </>
  );
}

/**
 * Đo preview ĐỒNG BỘ trong render (useMemo), không qua effect + setState.
 * Lý do: <Static> của Ink flush output ngay commit đầu rồi unmount — một
 * đường đo 2-pass sẽ mất dòng output trên lần ghi đầu tiên (nội dung tool
 * biến mất khỏi transcript). Đồng bộ cũng bỏ được một nhịp render thừa.
 */
function usePreviewLines(outputText: string, width: number, expanded: boolean): string[] {
  const t = getTheme();
  return useMemo(() => {
    const preview = new VisualLinePreview({
      text: outputText,
      maxVisualLines: TOOL_EXECUTION_FALLBACK_PREVIEW_LINES,
      keep: "end",
      formatHint: (hidden) => t.fg("muted", `… (+${hidden} dòng, Ctrl+T để mở rộng)`),
      expanded,
    });
    return preview.render(width);
  }, [outputText, width, expanded, t]);
}

interface ToolExecutionMainProps {
  toolName: string;
  toolCallId: string;
  args: unknown;
  renderers: ToolRenderers | undefined;
  result: ToolExecutionProps["result"];
  executionStarted: boolean;
  argsComplete: boolean;
  expanded: boolean;
  showImages: boolean;
  outputPad: number;
  width: number;
}

function buildMainContext(
  toolName: string,
  toolCallId: string,
  args: unknown,
  renderers: ToolRenderers | undefined,
  result: ToolExecutionProps["result"],
  executionStarted: boolean,
  argsComplete: boolean,
  expanded: boolean,
  showImages: boolean,
  outputPad: number,
): ToolRenderContext {
  return buildRenderContext({
    toolName,
    toolCallId,
    args,
    renderers,
    result,
    executionStarted,
    argsComplete,
    expanded,
    showImages,
    outputPad,
  });
}

function computeMainValues(
  result: ToolExecutionProps["result"],
  expanded: boolean,
  previewRendered: string[],
  renderers: ToolRenderers | undefined,
  context: ToolRenderContext,
  theme: ReturnType<typeof getTheme>,
): { images: Array<{ type: string; data?: string; mimeType?: string }>; resultBody: string | undefined } {
  const outputText = textOf(result);
  const images = filterImages(result);
  const resultBody = buildResultBody(result, expanded, previewRendered, outputText, renderers, context, theme);
  return { images, resultBody };
}

function ToolExecutionMain({
  toolName,
  toolCallId,
  args,
  renderers,
  result,
  executionStarted,
  argsComplete,
  expanded,
  showImages,
  outputPad,
  width,
}: ToolExecutionMainProps) {
  const t = getTheme();
  const isPartial = result === undefined;
  const isError = result?.isError ?? false;
  const isRunning = isPartial && executionStarted;
  const elapsedMs = useElapsedMs(isRunning);
  const formatTheme = useMemo(() => getFormatTheme(), []);
  const outputText = textOf(result);
  const previewRendered = usePreviewLines(outputText, width, expanded);
  const context = buildMainContext(toolName, toolCallId, args, renderers, result, executionStarted, argsComplete, expanded, showImages, outputPad);
  const { images, resultBody } = computeMainValues(result, expanded, previewRendered, renderers, context, t);

  return (
    <Box flexDirection="column">
      <HeaderLine
        toolName={toolName}
        args={args}
        context={context}
        renderers={renderers}
        formatTheme={formatTheme}
        expanded={expanded}
        width={width}
        outputPad={outputPad}
      />
      <Spinner isRunning={isRunning} elapsedMs={elapsedMs} outputPad={outputPad} />
      <OutputLines resultBody={resultBody} outputPad={outputPad} />
      <ErrorMessage isError={isError} outputPad={outputPad} />
      <Images images={images} outputPad={outputPad} showImages={showImages} />
    </Box>
  );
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
  width = TOOL_EXECUTION_DEFAULT_WIDTH,
}) => {
  return (
    <ToolExecutionMain
      toolName={toolName}
      toolCallId={toolCallId}
      args={args}
      renderers={renderers}
      result={result}
      executionStarted={executionStarted}
      argsComplete={argsComplete}
      expanded={expanded}
      showImages={showImages}
      outputPad={outputPad}
      width={width}
    />
  );
};

export default ToolExecution;