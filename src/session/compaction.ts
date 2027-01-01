// SPDX-License-Identifier: Apache-2.0

/**
 * Compaction - Session context compaction
 *
 * Học từ legacy mà KHÔNG copy code:
 * - Token estimation từ usage và heuristic
 * - Cut point detection
 * - Compaction preparation
 * - Summarization (stub)
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type { AgentMessage, AssistantMessage } from "./agent-types.js";
import type { SessionEntry } from "../session/session-manager.js";
import { complete, type Model } from "../llm/index.js";
import { getLogger } from '../observability/logger.js';
const COMPACTION_CHUNK = 4800;
const COMPACTION_MAX_CHARS = 30000;
const logger = getLogger('picro');

type Usage = AssistantMessage['usage'];

const SUMMARIZATION_SYSTEM_PROMPT = `You are a summarization assistant. Your task is to create a concise summary of a conversation branch.
Include:
- Key decisions, conclusions, and outcomes
- Important code snippets, file paths, and data values
- Errors or issues encountered
- Current state and next steps (if any)
- Any context needed to continue the conversation without the full transcript.

Keep the summary under 4000 tokens. Be factual and succinct. Do not add commentary.`;

// ============================================================================
// Types
// ============================================================================

export interface CompactionSettings {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  summarize?: boolean; // default false – use LLM to generate summary instead of stub
  summaryModelId?: string; // optional model override for summarization
}

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
  enabled: true,
  reserveTokens: 16384,
  keepRecentTokens: 20000,
};

// ============================================================================
// File Operation Tracking (re-export from utils)
// ============================================================================

// These are defined in session-manager but we re-implement minimal versions here
// to avoid circular deps. In prod they should be shared.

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
      const path = typeof args.path === "string" ? args.path : undefined;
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

function serializeConversation(messages: AgentMessage[]): string {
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
    const msgTokens = estimateTokens(messages[i]);
    accumulatedTokens += msgTokens;

    if (accumulatedTokens >= keepRecentTokens) {
      // Found cut point
      const isUserMessage = messages[i].role === "user";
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

// ============================================================================
// Compaction Check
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
    const usage = getAssistantUsage(messages[i]);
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
export function shouldCompact(
  contextTokens: number,
  contextWindow: number,
  settings: CompactionSettings
): boolean {
  if (!settings.enabled) return false;
  return contextTokens > contextWindow - settings.reserveTokens;
}

// ============================================================================
// Summarization (Stub - requires LLM)
// ============================================================================

export interface CompactionResult {
  summary: string;
  keptMessages: AgentMessage[];
  discardedMessages: AgentMessage[];
}

export async function compactSession(
  messages: AgentMessage[],
  settings: CompactionSettings = DEFAULT_COMPACTION_SETTINGS,
  /**
   * Context window of the active model. Required: compaction must not assume
   * an arbitrary window. Callers pass model.contextWindow.
   */
  contextWindow?: number,
  _llmSummarize?: (text: string) => Promise<string>
): Promise<CompactionResult> {
  const totalTokens = estimateContextTokens(messages);

  if (contextWindow === undefined || !shouldCompact(totalTokens, contextWindow, settings)) {
    return {
      summary: "",
      keptMessages: messages,
      discardedMessages: [],
    };
  }

  const cutPoint = findCutPoint(messages, settings.keepRecentTokens);
  const keptMessages = messages.slice(cutPoint.firstKeptIndex);
  const discardedMessages = messages.slice(0, cutPoint.firstKeptIndex);

  // For now, return simple placeholder summary
  // In real implementation, this would call LLM to summarize
  const summary = `[Compacted ${discardedMessages.length} messages, kept ${keptMessages.length} recent messages]`;

  return {
    summary,
    keptMessages,
    discardedMessages,
  };
}

// ============================================================================
// Compaction Preparation (for advanced compaction with LLM summarization)
// ============================================================================

export interface CompactionPreparation {
  firstKeptEntryId: string;
  messagesToSummarize: AgentMessage[];
  turnPrefixMessages: AgentMessage[];
  isSplitTurn: boolean;
  tokensBefore: number;
  previousSummary: string | undefined;
  fileOps: FileOperations;
  settings: CompactionSettings;
}

/**
 * Extract AgentMessage from a SessionEntry.
 * Returns undefined for entries that don't contribute to LLM context.
 */
export function getMessageFromEntry(entry: SessionEntry): AgentMessage | undefined {
  if (entry.type === "message") {
    return entry.message;
  }
  // Note: custom_message, branch_summary, compaction could be converted to AgentMessage
  // but for compaction prep we skip them (handled separately)
  return undefined;
}

/**
 * Find indices of valid cut points in entries array.
 * Returns array of indices that are valid cut positions (user, assistant, custom, inappExecution).
 */
export function findValidCutPoints(entries: SessionEntry[]): number[] {
  const cutPoints: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.type === "message") {
      const role = entry.message.role;
      if (role === "user" || role === "assistant") {
        cutPoints.push(i);
      }
    }
    // Note: could add custom_message, inappExecution if they become AgentMessage
  }
  return cutPoints;
}

/**
 * Prepare compaction: determine what to summarize, token counts, file ops.
 * This is the core logic before LLM summarization.
 */
function collectMessagesWithIndices(entries: SessionEntry[]): {
  messages: AgentMessage[];
  entryIndices: number[];
} {
  const messages: AgentMessage[] = [];
  const entryIndices: number[] = []; // track which entries correspond to which message

  for (let i = 0; i < entries.length; i++) {
    const msg = getMessageFromEntry(entries[i]);
    if (msg) {
      messages.push(msg);
      entryIndices.push(i);
    }
  }
  return { messages, entryIndices };
}

function buildTurnPrefixMessages(
  messages: AgentMessage[],
  isSplitTurn: boolean,
  firstKeptMessageIndex: number,
): AgentMessage[] {
  const turnPrefixMessages: AgentMessage[] = [];
  if (isSplitTurn && firstKeptMessageIndex > 0) {
    // The first kept message is an assistant (or tool) reply that belongs to a turn
    // whose user request is already in messagesToSummarize. Include the first kept
    // message itself in the summary so the summarized context stays coherent.
    const firstKeptMessage = messages[firstKeptMessageIndex];
    if (firstKeptMessage) {
      turnPrefixMessages.push(firstKeptMessage);
    }
  }
  return turnPrefixMessages;
}

function findPreviousSummary(entries: SessionEntry[], fromIndex: number): string | undefined {
  for (let i = fromIndex - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "compaction") {
      return entry.summary;
    }
  }
  return undefined;
}

function collectFileOps(
  entries: SessionEntry[],
  messages: AgentMessage[],
  firstKeptEntryIndex: number,
  fileOps: ReturnType<typeof createFileOps>,
): void {
  // From previous compaction entries before the cut point
  for (let i = 0; i < firstKeptEntryIndex; i++) {
    const entry = entries[i];
    if (entry.type === "compaction" && entry.details) {
      const details = entry.details as any;
      if (details.readFiles?.length) {
        for (const f of details.readFiles) fileOps.read.add(f);
      }
      if (details.modifiedFiles?.length) {
        for (const f of details.modifiedFiles) {
          fileOps.written.add(f);
          fileOps.edited.add(f);
        }
      }
    }
  }

  // From messages (all messages)
  for (const msg of messages) {
    extractFileOpsFromMessage(msg, fileOps);
  }
}

export function prepareCompaction(
  entries: SessionEntry[],
  settings: CompactionSettings
): CompactionPreparation | null {
  // Convert entries to messages for token estimation
  const { messages, entryIndices } = collectMessagesWithIndices(entries);
  if (messages.length === 0) return null;

  // Estimate total tokens
  const estimate = estimateContextUsage(messages);
  // Don't check shouldCompact here; caller decides

  // Find cut point based on keepRecentTokens
  const cutPoint = findCutPoint(messages, settings.keepRecentTokens);
  const firstKeptMessageIndex = cutPoint.firstKeptIndex;
  const firstKeptEntryIndex = entryIndices[firstKeptMessageIndex];
  const firstKeptEntry = entries[firstKeptEntryIndex];
  const firstKeptEntryId = firstKeptEntry.id;

  // Messages to summarize = all before first kept
  const messagesToSummarize = messages.slice(0, firstKeptMessageIndex);

  // Turn prefix: if cut splits a turn, include the first kept message's earlier parts
  // in the summary so the LLM has full context of the turn being split.
  const turnPrefixMessages = buildTurnPrefixMessages(messages, cutPoint.isSplitTurn, firstKeptMessageIndex);

  // Previous summary: find last compaction before firstKeptEntry
  const previousSummary = findPreviousSummary(entries, firstKeptEntryIndex);

  // File operations extraction
  const fileOps = createFileOps();
  collectFileOps(entries, messages, firstKeptEntryIndex, fileOps);

  return {
    firstKeptEntryId,
    messagesToSummarize,
    turnPrefixMessages,
    isSplitTurn: cutPoint.isSplitTurn,
    tokensBefore: estimate.tokens,
    previousSummary,
    fileOps,
    settings,
  };
}


/**
 * Core compaction function that generates summary via LLM.
 * Calls the LLM API to produce a concise summary of the discarded messages.
 */
export async function compact(
  preparation: CompactionPreparation,
  model: any,
  _apiKey: string,
  _headers?: Record<string, string>,
  _customInstructions?: string,
  _signal?: AbortSignal,
  _thinkingLevel?: string
): Promise<{
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  tokensAfter: number;
  details?: { readFiles: string[]; modifiedFiles: string[] };
}> {
  const { messagesToSummarize, firstKeptEntryId, tokensBefore } = preparation;

  // Compute file lists for details and prompt
  const { readFiles, modifiedFiles } = computeFileLists(preparation.fileOps);
  const details = { readFiles, modifiedFiles };

  // If summarization disabled, return simple stub summary
  if (!preparation.settings.summarize) {
    return buildNoSummarizeResult(messagesToSummarize, firstKeptEntryId, tokensBefore, details);
  }

  const summary = await requestCompactionSummary(
    preparation,
    model,
    _apiKey,
    _headers,
    _customInstructions,
    _signal,
    _thinkingLevel,
  );

  const summaryTokens = Math.ceil(summary.length / 4);
  return {
    summary,
    firstKeptEntryId,
    tokensBefore,
    tokensAfter: summaryTokens,
    details,
  };
}

function buildNoSummarizeResult(
  messagesToSummarize: AgentMessage[],
  firstKeptEntryId: string,
  tokensBefore: number,
  details: { readFiles: string[]; modifiedFiles: string[] },
): {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  tokensAfter: number;
  details: { readFiles: string[]; modifiedFiles: string[] };
} {
  const msgCount = messagesToSummarize.length;
  const summary = msgCount > 0 ? `[Compacted ${msgCount} messages]` : '[No messages to summarize]';
  const summaryTokens = Math.ceil(summary.length / 4);
  return {
    summary,
    firstKeptEntryId,
    tokensBefore,
    tokensAfter: summaryTokens,
    details,
  };
}

/**
 * Calls the compaction LLM (or falls back to a stub summary when the LLM
 * call fails, unless aborted).
 */
async function requestCompactionSummary(
  preparation: CompactionPreparation,
  model: any,
  _apiKey: string,
  _headers?: Record<string, string>,
  _customInstructions?: string,
  _signal?: AbortSignal,
  _thinkingLevel?: string
): Promise<string> {
  const { messagesToSummarize } = preparation;
  const { fullSystemPrompt, userPrompt } = buildCompactionPrompts(preparation, _customInstructions);

  let summary: string;

  try {
    const compactionModel = model as Model;
    const context = {
      systemPrompt: fullSystemPrompt,
      messages: [
        { role: 'user' as const, content: userPrompt, timestamp: Date.now() }
      ]
    };
    const llmResult = await complete(compactionModel, context, {
      maxTokens: 2000,
      temperature: 0.3,
      signal: _signal,
      apiKey: _apiKey,
      headers: _headers,
      reasoningEffort: _thinkingLevel as any,
    });

    summary = extractSummaryFromLLM(llmResult);
    if (!summary) {
      throw new Error('LLM returned empty summary');
    }
  } catch (err) {
    // Abort là hủy chủ đích: ném lại để session báo aborted, KHÔNG rơi về stub
    // (người dùng nhấn hủy thì compaction phải dừng, không âm thầm tóm tắt).
    if (_signal?.aborted) {
      throw err;
    }
    summary = stubSummaryForLLMFailure(messagesToSummarize, err);
  }

  return summary;
}

function buildCompactionPrompts(
  preparation: CompactionPreparation,
  customInstructions?: string,
): { fullSystemPrompt: string; userPrompt: string } {
  const { messagesToSummarize, previousSummary } = preparation;

  let systemPrompt = previousSummary
    ? `${SUMMARIZATION_SYSTEM_PROMPT}\n\nPrevious summary (for continuity):\n${previousSummary}`
    : SUMMARIZATION_SYSTEM_PROMPT;
  if (customInstructions) {
    systemPrompt += `\n\nAdditional instructions:\n${customInstructions}`;
  }
  const { readFiles, modifiedFiles } = computeFileLists(preparation.fileOps);
  const fileOpsText = formatFileOperations(readFiles, modifiedFiles);
  const fullSystemPrompt = fileOpsText
    ? `${systemPrompt}\n\nFiles accessed during this branch:${fileOpsText}`
    : systemPrompt;

  const userPrompt = `Please summarize the following conversation:\n\n${serializeConversation(messagesToSummarize)}`;
  return { fullSystemPrompt, userPrompt };
}

function extractSummaryFromLLM(llmResult: { content: unknown }): string {
  const content = llmResult.content;
  if (Array.isArray(content)) {
    return content.map((c) => c.text || '').join('').trim();
  }
  if (typeof content === 'string') {
    return content.trim();
  }
  return '';
}

function stubSummaryForLLMFailure(messagesToSummarize: AgentMessage[], err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  logger.warn('Compaction LLM call failed, using stub summary:', { error: err });
  if (messagesToSummarize.length > 0) {
    return `[Stub] Summarized ${messagesToSummarize.length} messages (LLM failed: ${reason})`;
  }
  return '[No messages to summarize]';
}
