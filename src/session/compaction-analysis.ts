// SPDX-License-Identifier: Apache-2.0
/**
 * Compaction analysis: file-ops tracking + token/usage estimation
 * (tách từ compaction.ts — Iteration 112, file-level max-lines).
 * Re-export qua compaction.js giữ contract.
 */
/* eslint-disable @typescript-eslint/no-explicit-any, complexity */

import type { AgentMessage, AssistantMessage } from "./agent-types.js";

export type Usage = AssistantMessage["usage"];

export const COMPACTION_CHUNK = 4800;
export const COMPACTION_MAX_CHARS = 30000;

export interface FileOperations {
  read: Set<string>;
  written: Set<string>;
  edited: Set<string>;
}

export function createFileOps(): FileOperations {
  return {
    read: new Set(),
    written: new Set(),
    edited: new Set(),
  };
}

export function extractFileOpsFromMessage(message: AgentMessage, fileOps: FileOperations): void {
  if (message.role !== "assistant") return;
  const content = message.content as any[];
  for (const block of content) {
    if (block.type === "toolCall") {
      const args = block.arguments as Record<string, unknown> | undefined;
      if (!args) continue;
      const path = typeof args['path'] === "string" ? args['path'] : undefined;
      if (!path) continue;
      switch (block.name) {
        case "read":
          fileOps.read.add(path);
          break;
        case "write":
          fileOps.written.add(path);
          break;
        case "edit":
          fileOps.edited.add(path);
          break;
      }
    }
  }
}

function extractTextContent(content: any[]): string {
  return content
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "thinking") return `[Thinking: ${block.thinking}]`;
      if (block.type === "toolCall") return `[Tool Call: ${block.name}(${JSON.stringify(block.arguments)})]`;
      return '';
    })
    .join(' ');
}

export function serializeConversation(messages: AgentMessage[]): string {
  return messages.map((msg) => {
    const role = msg.role.toUpperCase();
    const text = extractTextContent(msg.content as any[]);
    return `[${role}]: ${text}`;
  }).join('\n\n');
}

export function computeFileLists(fileOps: FileOperations): { readFiles: string[]; modifiedFiles: string[] } {
  const modified = new Set([...fileOps.edited, ...fileOps.written]);
  const readOnly = [...fileOps.read].filter(f => !modified.has(f)).sort();
  const modifiedFiles = [...modified].sort();
  return { readFiles: readOnly, modifiedFiles };
}

export function formatFileOperations(readFiles: string[], modifiedFiles: string[]): string {
  const sections: string[] = [];
  if (readFiles.length > 0) sections.push(`<read-files>\n${readFiles.join("\n")}\n</read-files>`);
  if (modifiedFiles.length > 0) sections.push(`<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`);
  return sections.length ? `\n\n${sections.join("\n\n")}` : "";
}

// ============================================================================
// Token Estimation
// ============================================================================

/** Đếm số ký tự trong nội dung của user message. */
function countUserChars(message: any): number {
  const content = message.content;
  if (typeof content === 'string') {
    return content.length;
  }
  let chars = 0;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block.type === 'text' && block.text) {
        chars += block.text.length;
      }
    }
  }
  return chars;
}

/** Đếm số ký tự trong nội dung của assistant message. */
function countAssistantChars(message: any): number {
  let chars = 0;
  for (const block of message.content) {
    if (block.type === 'text') {
      chars += block.text.length;
    } else if (block.type === 'thinking') {
      chars += block.thinking.length;
    } else if (block.type === 'toolCall') {
      chars += block.name.length + JSON.stringify(block.arguments).length;
    }
  }
  return chars;
}

export function estimateTokens(message: any): number {
  let chars = 0;
  const role = message.role as string;

  if (role === 'user') {
    return Math.ceil(countUserChars(message) / 4);
  }

  if (role === 'assistant') {
    return Math.ceil(countAssistantChars(message) / 4);
  }

  if (role === 'tool' || role === 'toolResult' || role === 'custom') {
    if (typeof message.content === 'string') {
      chars = message.content.length;
    } else {
      for (const block of message.content) {
        if (block.type === 'text' && block.text) {
          chars += block.text.length;
        }
        if (block.type === 'image') {
          chars += COMPACTION_CHUNK;
        }
      }
    }
    // Mirror the provider's per-tool-message cap so getContextUsage reflects the
    // ACTUAL request (provider truncates each tool msg to 30k chars) instead of
    // the raw, uncapped tool output stored in history.
    // Same constant as context-manager.ts MAX_TOOL_TURN_CHARS and
    // openai-compatible.ts MAX_TOOL_RESULT_CHARS — keep all three aligned.
    chars = Math.min(chars, COMPACTION_MAX_CHARS);
    return Math.ceil(chars / 4);
  }

  if (role === 'inappExecution') {
    chars = (message.command?.length || 0) + (message.output?.length || 0);
    return Math.ceil(chars / 4);
  }

  if (role === 'branchSummary' || role === 'compactionSummary') {
    chars = message.summary?.length || 0;
    return Math.ceil(chars / 4);
  }

  return 0;
}

/**
 * Simple total token estimation (sum of per-message estimates).
 */
export function estimateContextTokens(messages: AgentMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    total += estimateTokens(msg);
  }
  return total;
}

// ============================================================================
// Cut Point Detection
// ============================================================================

export function calculateContextTokens(usage: any): number {
  // usage can be from AgentMessage.usage or any compatible shape
  if (!usage) return 0;
  return (
    usage.total ??
    usage.totalTokens ??
    ((usage.input || 0) + (usage.output || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0))
  );
}

/**
 * Get usage from an assistant message if available.
 * Skips aborted and error messages.
 */
export function getAssistantUsage(msg: AgentMessage): Usage | undefined {
  if (msg.role === "assistant" && "usage" in msg) {
    const assistantMsg = msg;
    if (assistantMsg.stopReason !== "aborted" && assistantMsg.stopReason !== "error" && assistantMsg.usage) {
      return assistantMsg.usage;
    }
  }
  return undefined;
}

/**
 * Estimate context tokens from messages, using last assistant usage when available.
 * Returns total tokens, tokens from usage, trailing tokens after usage, and index of last usage.
 */
export function estimateContextUsage(messages: AgentMessage[]): {
  tokens: number;
  usageTokens: number;
  trailingTokens: number;
  lastUsageIndex: number | null;
} {
  let lastUsageIndex: number | null = null;
  let usageTokens = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg === undefined) continue;
    const usage = getAssistantUsage(msg);
    if (usage) {
      lastUsageIndex = i;
      usageTokens = calculateContextTokens(usage);
      break;
    }
  }

  let trailingTokens = 0;
  if (lastUsageIndex !== null) {
    for (let i = lastUsageIndex + 1; i < messages.length; i++) {
      trailingTokens += estimateTokens(messages[i]);
    }
  } else {
    // No usage data, estimate all
    for (const msg of messages) {
      trailingTokens += estimateTokens(msg);
    }
  }

  return {
    tokens: usageTokens + trailingTokens,
    usageTokens,
    trailingTokens,
    lastUsageIndex,
  };
}

/**
 * Check if compaction should trigger based on context usage.
 */

export interface CutPointResult {
  firstKeptIndex: number;
  isSplitTurn: boolean;
}

export function findCutPoint(
  messages: AgentMessage[],
  keepRecentTokens: number
): CutPointResult {
  let accumulatedTokens = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg === undefined) continue;
    const msgTokens = estimateTokens(msg);
    accumulatedTokens += msgTokens;

    if (accumulatedTokens >= keepRecentTokens) {
      // Found cut point
      const isUserMessage = msg.role === "user";
      return {
        firstKeptIndex: i,
        isSplitTurn: !isUserMessage,
      };
    }
  }

  return {
    firstKeptIndex: 0,
    isSplitTurn: false,
  };
}

