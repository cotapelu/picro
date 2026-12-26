// SPDX-License-Identifier: Apache-2.0
/**
 * Pure helpers for AgentLoop execution.
 * Extracted from agent-loop.ts to reduce God Object size.
 * All functions are side-effect free and do not depend on class instance state.
 */

import type {
  ContentBlock,
  ConversationTurn,
  ImageBlock,
  TextBlock,
  ToolResult,
} from "./types.js";

/**
 * Combine multiple AbortSignals into one. If any input signal aborts, the
 * returned signal aborts. Returns a fresh signal when no valid inputs.
 */
export function combineSignals(
  ...signals: (AbortSignal | undefined)[]
): AbortSignal {
  const validSignals = signals.filter((s): s is AbortSignal => Boolean(s));
  if (validSignals.length === 0) {
    const controller = new AbortController();
    return controller.signal;
  }
  if (validSignals.length === 1) {
    return validSignals[0];
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const s of validSignals) {
    if (s.aborted) {
      controller.abort();
      break;
    }
    s.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}

/** Extract plain text from a ToolResult (error message or text blocks). */
export function getResultText(result: ToolResult): string {
  if ("error" in result) return result.error;
  const successful = result;
  if (typeof successful.content === "string") return successful.content;
  return successful.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/** Convert conversation turns to plain text (text blocks only). */
export function turnsToText(turns: readonly ConversationTurn[]): string {
  const parts: string[] = [];
  for (const turn of turns) {
    for (const block of turn.content) {
      if (block.type === "text") {
        parts.push(block.text);
      }
    }
  }
  return parts.join("\n");
}

/** Build assistant content blocks from an LLM response object. */
export function buildAssistantContent(response: any): ContentBlock[] {
  const rawContent = response?.content;
  const contentBlocks: ContentBlock[] = buildContentBlocksFromRaw(rawContent);
  appendToolCallBlocks(contentBlocks, response?.toolCalls);
  return contentBlocks;
}

/** Build content blocks from raw array content. */
function buildContentBlocksFromRaw(rawContent: any): ContentBlock[] {
  if (!Array.isArray(rawContent)) {
    return buildContentBlocksFromScalar(rawContent);
  }
  const contentBlocks: ContentBlock[] = [];
  for (const block of rawContent) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      const textBlock = buildTextBlock(block);
      if (textBlock) contentBlocks.push(textBlock);
    } else if (block.type === 'thinking') {
      const thinkingBlock = buildThinkingBlock(block);
      if (thinkingBlock) contentBlocks.push(thinkingBlock);
    } else if (block.type === 'toolCall') {
      const toolCallBlock = buildToolCallBlock(block);
      if (toolCallBlock) contentBlocks.push(toolCallBlock);
    }
  }
  return contentBlocks;
}

/** Build content blocks from scalar/string/unknown raw content. */
function buildContentBlocksFromScalar(rawContent: any): ContentBlock[] {
  if (typeof rawContent === 'string' && rawContent.length > 0) {
    return [{ type: 'text', text: rawContent }];
  }
  if (rawContent !== undefined && rawContent !== null && typeof rawContent !== 'string') {
    return [{ type: 'text', text: String(rawContent) }];
  }
  return [];
}

/** Build a text content block from a raw block. Returns null if empty. */
function buildTextBlock(block: any): ContentBlock | null {
  const text = typeof block.text === 'string' ? block.text : String(block.text ?? '');
  return text.length > 0 ? { type: 'text', text } : null;
}

/** Build a thinking content block from a raw block. Returns null if empty. */
function buildThinkingBlock(block: any): ContentBlock | null {
  const thinking = typeof block.thinking === 'string' ? block.thinking : String(block.thinking ?? '');
  return thinking.length > 0 ? { type: 'thinking', thinking } : null;
}

/** Build a toolCall content block from a raw block. Returns null if invalid. */
function buildToolCallBlock(block: any): ContentBlock | null {
  if (!block.id || !block.name) return null;
  return {
    type: 'toolCall',
    id: block.id,
    name: block.name,
    arguments: block.arguments ?? {},
  };
}

/** Append toolCall blocks from response.toolCalls into contentBlocks. */
function appendToolCallBlocks(
  contentBlocks: ContentBlock[],
  toolCalls: any
): void {
  if (!Array.isArray(toolCalls)) return;
  for (const tc of toolCalls) {
    if (!tc || !tc.id || !tc.name) continue;
    let args: Record<string, unknown> = tc.arguments ?? {};
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args) as Record<string, unknown>;
      } catch {
        args = {};
      }
    }
    contentBlocks.push({
      type: 'toolCall',
      id: tc.id,
      name: tc.name,
      arguments: args,
    });
  }
}

/** Build tool result content blocks from a ToolResult. */
export function buildToolContent(result: ToolResult): (TextBlock | ImageBlock)[] {
  const isError = "error" in result;
  if (isError) {
    return [{ type: "text", text: result.error }];
  }
  const successful = result;
  if (typeof successful.content === "string") {
    return [{ type: "text", text: successful.content }];
  } else if (Array.isArray(successful.content)) {
    return successful.content;
  } else {
    const json = JSON.stringify(successful.content, null, 2);
    return [{ type: "text", text: json }];
  }
}
