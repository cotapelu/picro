// Interactive transcript builders — pure functions, không phụ thuộc instance state.
// Chuyển đổi ChatMessage thành TranscriptItem cho tầng view render.
import type { ChatMessage } from './interactive-controller.js';
import type { TranscriptItem } from './types.js';

/** Tách một dòng tool "⚙ name: detail" / "✓ …" / "✗ …" thành struct. */
export function parseToolLine(
  content: string,
): { name: string; detail: string; isError: boolean; durationMs?: number } | undefined {
  if (
    !content.startsWith("⚙") &&
    !content.startsWith("✓") &&
    !content.startsWith("✗")
  )
    return undefined;
  const isError = content.startsWith("✗");
  let text = content.slice(1).trim();
  let durationMs: number | undefined;
  const durationMatch = /\((\d+)ms\)\s*$/.exec(text);
  if (durationMatch) {
    const durationRaw = durationMatch[1];
    if (durationRaw !== undefined) {
      durationMs = Number.parseInt(durationRaw, 10);
    }
    text = text.slice(0, durationMatch.index).trim();
  }
  const colon = text.indexOf(":");
  if (colon === -1) return { name: text || "tool", detail: "", isError, durationMs };
  return {
    name: text.slice(0, colon).trim(),
    detail: text.slice(colon + 1).trim(),
    isError,
    durationMs,
  };
}

/** Dựng TranscriptItem mới từ message (không cache). */
export function buildFreshTranscriptItem(
  message: ChatMessage,
  index: number,
  thinkingById: Map<string, string>,
): TranscriptItem | null {
  const base: TranscriptItem = { id: message.id, kind: "system", index, text: message.content };
  if (message.role === "user") return buildUserItem(base);
  if (message.role === "tool" || message.tool) return buildToolItem(base, message);
  if (message.role === "bash" && message.bash) return buildBashItem(base, message);
  if (message.role === "assistant") return buildAssistantItem(base, message, thinkingById);
  return base;
}

export function buildUserItem(base: TranscriptItem): TranscriptItem {
  return { ...base, kind: "user" };
}

export function buildToolItem(base: TranscriptItem, message: ChatMessage): TranscriptItem {
  const tool = message.tool;
  if (tool) {
    return {
      ...base,
      kind: "tool",
      text: tool.output ?? "",
      toolName: tool.name,
      toolArgs: tool.args ?? {},
      toolResult:
        tool.output !== undefined
          ? {
              content: [{ type: "text", text: tool.output }],
              isError: tool.isError ?? false,
              durationMs: tool.durationMs,
            }
          : undefined,
      toolPartial: tool.partial ?? false,
    };
  }
  const toolInfo = parseToolLine(message.content);
  if (toolInfo) {
    return {
      ...base,
      kind: "tool",
      text: toolInfo.detail,
      toolName: toolInfo.name,
      toolArgs: {},
      toolResult: {
        content: [{ type: "text", text: toolInfo.detail }],
        isError: toolInfo.isError,
        durationMs: toolInfo.durationMs,
      },
      toolPartial: false,
    };
  }
  return base;
}

export function buildBashItem(base: TranscriptItem, message: ChatMessage): TranscriptItem {
  if (!message.bash) return base;
  return {
    ...base,
    kind: "bash",
    command: message.bash.command,
    output: message.bash.output,
    exitCode: message.bash.exitCode,
    excludeFromContext: message.bash.excludeFromContext,
  };
}

export function buildAssistantItem(
  base: TranscriptItem,
  message: ChatMessage,
  thinkingById: Map<string, string>,
): TranscriptItem | null {
  const thinking = message.thinking ?? thinkingById.get(message.id);
  const hasContent = (message.content && message.content.trim()) || thinking;
  if (!hasContent) return null;
  return {
    ...base,
    kind: "assistant",
    thinking,
    text: message.content,
    stopReason: message.stopReason,
  };
}
