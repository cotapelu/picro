// CMDInappExecution - hiển thị lệnh bash chạy trong app (!cmd / !!cmd) và đầu ra dạng stream (gọn, không viền)
// Bắt chước nguyên tắc pi-mono (bash-execution.ts):
//   - Một dòng header: trạng thái + lệnh ($ <command>)
//   - Output preview thụt lề, tối đa PREVIEW_LINES dòng khi thu gọn (Ctrl+T mở rộng)
//   - Đang chạy: spinner + thời gian; xong: exit code; lỗi: gợi ý khắc phục
// Port sang Ink TSX.
// CHỈ dùng cho !cmd / !!cmd từ ô nhập TUI. Khi LLM gọi tool `bash` thì dùng ToolExecution (không phải file này).

import React, { useMemo, memo } from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import type { ThemeColor } from "../theme/theme-tokens.js";
import { StatusIndicator } from "./StatusIndicator.js";
import { VisualLinePreview } from "../../../ui-shared/text/visual-truncate.js";
import { useElapsedMs } from "./use-elapsed-ms.js";
import {
  CMD_INAPP_EXECUTION_DEFAULT_WIDTH,
  CMD_INAPP_EXECUTION_PREVIEW_LINES,
  CMD_INAPP_EXECUTION_MAX_LINES,
  CMD_INAPP_EXECUTION_MAX_BYTES,
} from "../../../ui-shared/constants.js";

export interface TruncationResult {
  truncated: boolean;
  content?: string;
}

export interface CMDInappExecutionProps {
  command: string;
  /** Lệnh "!!" — đầu ra loại khỏi ngữ cảnh mô hình. */
  excludeFromContext?: boolean;
  outputPad?: number;
  expanded?: boolean;
  /** Đang chạy: hiện spinner. */
  running?: boolean;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: TruncationResult;
  /** Đầu ra đã có (phiên được phát lại) để hiển thị ngay, không chỉ qua append(). */
  output?: string;
  fullOutputPath?: string;
  width?: number;
}

/** Cắt đuôi đầu ra theo giới hạn dòng và byte. */
function truncateTail(text: string): { content: string; truncated: boolean } {
  const lines = text.split("\n");
  if (lines.length <= CMD_INAPP_EXECUTION_MAX_LINES && Buffer.byteLength(text) <= CMD_INAPP_EXECUTION_MAX_BYTES) {
    return { content: text, truncated: false };
  }
  const kept = lines.slice(-CMD_INAPP_EXECUTION_MAX_LINES);
  let content = kept.join("\n");
  while (Buffer.byteLength(content) > CMD_INAPP_EXECUTION_MAX_BYTES && kept.length > 1) {
    kept.shift();
    content = kept.join("\n");
  }
  return { content, truncated: true };
}

function computeView(outputLines: string[], theme: ReturnType<typeof getTheme>) {
  const full = outputLines.join("\n");
  const { content, truncated: ctxTruncated } = truncateTail(full);
  const available = content ? content.split("\n") : [];
  const preview = available.slice(-CMD_INAPP_EXECUTION_PREVIEW_LINES);
  const hidden = available.length - preview.length;
  const previewText = `${preview.map((line) => theme.fg("muted", line.replace(/[\x00-\x1f]/g, ""))).join("\n")}`; // eslint-disable-line no-control-regex
  return { available, preview, previewText, hidden, ctxTruncated };
}

function getStatus(running: boolean, cancelled: boolean, exitCode: number | undefined): "cancelled" | "running" | "error" | "complete" {
  if (cancelled) return "cancelled";
  if (running) return "running";
  if (exitCode !== undefined && exitCode !== 0) return "error";
  return "complete";
}

function getIconAndColor(status: "cancelled" | "running" | "error" | "complete"): { icon: string; color: ThemeColor } {
  switch (status) {
    case "running":
      return { icon: "⠋", color: "warning" };
    case "cancelled":
      return { icon: "○", color: "muted" };
    case "error":
      return { icon: "✗", color: "error" };
    default:
      return { icon: "✓", color: "success" };
  }
}

function buildPreview(theme: ReturnType<typeof getTheme>, expanded: boolean) {
  return new VisualLinePreview({
    text: "",
    maxVisualLines: CMD_INAPP_EXECUTION_PREVIEW_LINES,
    keep: "end",
    formatHint: (hidden) => theme.fg("muted", `… (+${hidden} dòng, Ctrl+T để mở rộng)`),
    expanded,
  });
}

interface HeaderProps {
  command: string;
  excludeFromContext: boolean;
  outputPad: number;
  status: "cancelled" | "running" | "error" | "complete";
  theme: ReturnType<typeof getTheme>;
}

function Header({ command, excludeFromContext, outputPad, status, theme }: HeaderProps) {
  const pad = " ".repeat(outputPad);
  const commandColor = excludeFromContext ? "dim" : "bashMode";
  const { icon, color } = getIconAndColor(status);
  return <Text>{`${pad}${theme.fg(color, icon)} ${theme.fg(commandColor, theme.bold(`$ ${command}`))}`}</Text>;
}

interface OutputLinesProps {
  lines: string[];
  outputPad: number;
  theme: ReturnType<typeof getTheme>;
}

function OutputLines({ lines, outputPad, theme }: OutputLinesProps) {
  return (
    <>
      {lines.map((line, i) => (
        <Text key={`out-${i}`}>{`${" ".repeat(outputPad + 2)}${theme.fg("muted", line)}`}</Text>
      ))}
    </>
  );
}

interface SpinnerProps {
  elapsedMs: number;
  outputPad: number;
}

function Spinner({ elapsedMs, outputPad }: SpinnerProps) {
  return (
    <Box flexDirection="row" paddingLeft={outputPad + 2}>
      <StatusIndicator kind="working" message={`Đang chạy… ${(elapsedMs / 1000).toFixed(1)}s`} />
    </Box>
  );
}

interface StatusMessageProps {
  status: "cancelled" | "running" | "error" | "complete";
  view: { hidden: number; ctxTruncated: boolean };
  exitCode: number | undefined;
  truncated: TruncationResult | undefined;
  fullOutputPath: string | undefined;
  expanded: boolean;
  outputPad: number;
  theme: ReturnType<typeof getTheme>;
}

function StatusMessage({ status, view, exitCode, truncated, fullOutputPath, expanded, outputPad, theme }: StatusMessageProps) {
  const pad = " ".repeat(outputPad);
  if (status === "cancelled") return <Text>{`${pad}  ${theme.fg("warning", "○ Đã hủy")}`}</Text>;
  if (status === "error") return <Text>{`${pad}  ${theme.fg("error", `✗ Lệnh thất bại (exit ${exitCode}) — xem output phía trên để biết nguyên nhân`)}`}</Text>;
  if (status === "complete") return <Text>{`${pad}  ${theme.fg("dim", "✓ xong")}`}</Text>;
  if (status === "running") return null;
  return renderHiddenAndTruncated({ view, expanded, outputPad, theme, truncated, fullOutputPath });
}

function renderHiddenAndTruncated({
  view,
  expanded,
  outputPad,
  theme,
  truncated,
  fullOutputPath,
}: Omit<StatusMessageProps, "status" | "exitCode">) {
  const pad = " ".repeat(outputPad);
  const parts: React.ReactNode[] = [];
  if (view.hidden > 0) {
    parts.push(<Text key="hidden">{`${pad}  ${theme.fg("muted", expanded ? "(Ctrl+T để thu gọn)" : `… (+${view.hidden} dòng, Ctrl+T để mở rộng)`)}`}</Text>);
  }
  const isTruncated = (truncated?.truncated ?? false) || view.ctxTruncated;
  if (isTruncated && fullOutputPath !== undefined && fullOutputPath !== "") {
    parts.push(<Text key="truncated">{`${pad}  ${theme.fg("warning", `Đầu ra bị cắt. Toàn bộ: ${fullOutputPath}`)}`}</Text>);
  }
  return <>{parts}</>;
}

const CMDInappExecutionInner: React.FC<CMDInappExecutionProps> = ({
  command,
  excludeFromContext = false,
  outputPad = 1,
  expanded = false,
  running = false,
  exitCode,
  cancelled = false,
  truncated,
  output,
  fullOutputPath,
  width = CMD_INAPP_EXECUTION_DEFAULT_WIDTH,
}) => {
  const t = getTheme();
  const elapsedMs = useElapsedMs(running);

  const outputLines = useMemo(() => (output === undefined ? [] : output.split("\n")), [output]);
  const view = useMemo(() => computeView(outputLines, t), [outputLines, t]);
  const status = getStatus(running, cancelled, exitCode);
  const previewText = view.previewText;

  // Đo đồng bộ trong render (như ToolExecution): <Static> flush output ngay
  // commit đầu — effect 2-pass sẽ mất dòng output trên lần ghi đầu tiên.
  const previewRendered = useMemo(() => {
    const preview = buildPreview(t, expanded);
    preview.setText(previewText);
    preview.invalidate();
    return preview.render(width);
  }, [previewText, width, expanded, t]);

  const outputLinesToShow = expanded ? view.available : previewRendered;
  return (
    <Box flexDirection="column">
      <Header command={command} excludeFromContext={excludeFromContext} outputPad={outputPad} status={status} theme={t} />
      <OutputLines lines={outputLinesToShow} outputPad={outputPad} theme={t} />
      {status === "running" ? <Spinner elapsedMs={elapsedMs} outputPad={outputPad} /> : null}
      <StatusMessage status={status} view={view} exitCode={exitCode} truncated={truncated} fullOutputPath={fullOutputPath} expanded={expanded} outputPad={outputPad} theme={t} />
    </Box>
  );
};

export interface CMDInappExecutionHandle {
  append(chunk: string): void;
}

export function createCMDInappExecutionHandle(
  setter: React.Dispatch<React.SetStateAction<string[]>>,
): CMDInappExecutionHandle {
  return {
    append(chunk: string) {
      setter((prev) => [...prev, ...chunk.split("\n")]);
    },
  };
}

const CMDInappExecutionMemo = memo(CMDInappExecutionInner);
export default CMDInappExecutionMemo;
export { CMDInappExecutionInner, CMDInappExecutionMemo as CMDInappExecution };