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
      <StatusIndicator kind="working" message={`Đang chạy… ${(elapsedMs / 1000).toFixed(1)}s`} />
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
      {images.map((img, i) => (
        <Box key={`img-${i}`} flexDirection="column" paddingLeft={outputPad + 2}>
          <Image base64Data={img.data!} mimeType={img.mimeType!} maxWidthCells={60} />
        </Box>
      ))}
    </>
  );
}

function PreviewManager({
  outputText,
  width,
  expanded,
  theme,
  onPreviewRendered,
}: {
  outputText: string;
  width: number;
  expanded: boolean;
  theme: ReturnType<typeof getTheme>;
  onPreviewRendered: (lines: string[]) => void;
}) {
  const preview = useMemo(
    () =>
      new VisualLinePreview({
        text: "",
        maxVisualLines: TOOL_EXECUTION_FALLBACK_PREVIEW_LINES,
        keep: "end",
        formatHint: (hidden) => theme.fg("muted", `… (+${hidden} dòng, Ctrl+T để mở rộng)`),
        expanded,
      }),
    [theme, expanded],
  );

  useEffect(() => {
    preview.setText(outputText);
    preview.invalidate();
    const rendered = preview.render(width);
    onPreviewRendered(rendered);
  }, [outputText, width, expanded, preview, onPreviewRendered]);

  return null;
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
): { outputText: string; images: Array<{ type: string; data?: string; mimeType?: string }>; resultBody: string | undefined } {
  const outputText = textOf(result);
  const images = filterImages(result);
  const resultBody = buildResultBody(result, expanded, previewRendered, outputText, renderers, context, theme);
  return { outputText, images, resultBody };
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
  const [previewRendered, setPreviewRendered] = useState<string[]>([]);
  const context = buildMainContext(toolName, toolCallId, args, renderers, result, executionStarted, argsComplete, expanded, showImages, outputPad);
  const { outputText, images, resultBody } = computeMainValues(result, expanded, previewRendered, renderers, context, t);

  return (
    <Box flexDirection="column">
      <PreviewManager
        outputText={outputText}
        width={width}
        expanded={expanded}
        theme={t}
        onPreviewRendered={setPreviewRendered}
      />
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