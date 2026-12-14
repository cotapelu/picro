// BashExecution - hiển thị lệnh bash và đầu ra dạng stream (gọn, không viền)
// Bắt chước nguyên tắc pi-mono (bash-execution.ts):
//   - Một dòng header: trạng thái + lệnh ($ <command>)
//   - Output preview thụt lề, tối đa PREVIEW_LINES dòng khi thu gọn (Ctrl+T mở rộng)
//   - Đang chạy: spinner + thời gian; xong: exit code; lỗi: gợi ý khắc phục
// Port sang Ink TSX.

import React, { useEffect, useMemo, useState } from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { StatusIndicator } from "./StatusIndicator.js";
import { VisualLinePreview } from "./visual-truncate.js";
import { useElapsedMs } from "./use-elapsed-ms.js";

const PREVIEW_LINES = 20;
const MAX_LINES = 2000;
const MAX_BYTES = 51200;

export interface TruncationResult {
  truncated: boolean;
  content?: string;
}

export interface BashExecutionProps {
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
  if (lines.length <= MAX_LINES && Buffer.byteLength(text) <= MAX_BYTES) return { content: text, truncated: false };
  const kept = lines.slice(-MAX_LINES);
  let content = kept.join("\n");
  while (Buffer.byteLength(content) > MAX_BYTES && kept.length > 1) {
    kept.shift();
    content = kept.join("\n");
  }
  return { content, truncated: true };
}

export const BashExecution: React.FC<BashExecutionProps> = ({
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
  width = 80,
}) => {
  const t = getTheme();
  const [outputLines, setOutputLines] = useState<string[]>([]);
  const [previewRendered, setPreviewRendered] = useState<string[]>([]);
  const elapsedMs = useElapsedMs(running);
  // excludeFromContext: dim toàn dòng lệnh (pi-mono dùng dim cho `!!`).
  const commandColor = excludeFromContext ? "dim" : "bashMode";
  const pad = " ".repeat(outputPad);

  useEffect(() => {
    if (output === undefined) return;
    setOutputLines((prev) => (prev.join("\n") === output ? prev : output.split("\n")));
  }, [output]);

  const view = useMemo(() => {
    const full = outputLines.join("\n");
    const { content, truncated: ctxTruncated } = truncateTail(full);
    const available = content ? content.split("\n") : [];
    const preview = available.slice(-PREVIEW_LINES);
    const hidden = available.length - preview.length;
    return { available, preview, hidden, ctxTruncated };
  }, [outputLines]);

  const status: "cancelled" | "running" | "error" | "complete" = cancelled
    ? "cancelled"
    : running
      ? "running"
      : exitCode !== undefined && exitCode !== 0
        ? "error"
        : "complete";

  const previewText = `${view.preview.map((line) => t.fg("muted", line.replace(/[\x00-\x1f]/g, ""))).join("\n")}`;
  const preview = useMemo(
    () =>
      new VisualLinePreview({
        text: "",
        maxVisualLines: PREVIEW_LINES,
        keep: "end",
        formatHint: (hidden) => t.fg("muted", `… (+${hidden} dòng, Ctrl+T để mở rộng)`),
        expanded,
      }),
    [t, expanded],
  );
  // Đẩy text vào preview qua effect (không đẩy trong render để tránh side effect React).
  useEffect(() => {
    preview.setText(previewText);
    preview.invalidate();
    setPreviewRendered(preview.render(width));
  }, [previewText, width, expanded, preview]);

  const outputLinesToShow = expanded ? view.available : previewRendered;
  const icon = status === "running" ? "⠋" : status === "cancelled" ? "○" : status === "error" ? "✗" : "✓";
  const iconColor = status === "running" ? "warning" : status === "cancelled" ? "muted" : status === "error" ? "error" : "success";

  return (
    <Box flexDirection="column">
      <Text>{" "}</Text>
      {/* Header: trạng thái + lệnh */}
      <Text>{`${pad}${t.fg(iconColor as never, icon)} ${t.fg(commandColor as never, t.bold(`$ ${command}`))}`}</Text>
      {/* Đầu ra */}
      {outputLinesToShow.map((line, i) => (
        <Text key={`out-${i}`}>{`${pad}  ${t.fg("muted", line)}`}</Text>
      ))}
      {/* Dòng trạng thái / gợi ý */}
      {status === "running" ? (
        <Box flexDirection="row" paddingLeft={outputPad + 2}>
          <StatusIndicator kind="working" message={`Đang chạy… ${(elapsedMs / 1000).toFixed(1)}s`} />
        </Box>
      ) : null}
      {status !== "running" ? (
        <>
          {view.hidden > 0 ? (
            <Text>{`${pad}  ${t.fg("muted", expanded ? "(Ctrl+T để thu gọn)" : `… (+${view.hidden} dòng, Ctrl+T để mở rộng)`)}`}</Text>
          ) : null}
          {status === "cancelled" ? <Text>{`${pad}  ${t.fg("warning", "○ Đã hủy")}`}</Text> : null}
          {status === "error" ? (
            <Text>{`${pad}  ${t.fg("error", `✗ Lệnh thất bại (exit ${exitCode}) — xem output phía trên để biết nguyên nhân`)}`}</Text>
          ) : null}
          {status === "complete" ? <Text>{`${pad}  ${t.fg("dim", "✓ xong")}`}</Text> : null}
          {(truncated?.truncated || view.ctxTruncated) && fullOutputPath ? (
            <Text>{`${pad}  ${t.fg("warning", `Đầu ra bị cắt. Toàn bộ: ${fullOutputPath}`)}`}</Text>
          ) : null}
        </>
      ) : null}
    </Box>
  );
};

export interface BashExecutionHandle {
  append(chunk: string): void;
}

export function createBashExecutionHandle(
  setter: React.Dispatch<React.SetStateAction<string[]>>,
): BashExecutionHandle {
  return {
    append(chunk: string) {
      setter((prev) => [...prev, ...chunk.split("\n")]);
    },
  };
}
