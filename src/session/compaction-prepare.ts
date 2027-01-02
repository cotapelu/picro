// SPDX-License-Identifier: Apache-2.0
/**
 * Compaction preparation + summary building (tách từ compaction.ts —
 * Iteration 112, file-level max-lines). Re-export qua compaction.js giữ contract.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { complete, type Model } from "../llm/index.js";
import { getLogger } from '../observability/logger.js';
import type { SessionEntry } from "../session/session-manager.js";
import type { AgentMessage } from "./agent-types.js";
import type { CompactionSettings } from "./compaction.js";
import {
  serializeConversation,
  computeFileLists,
  formatFileOperations,
  createFileOps,
  extractFileOpsFromMessage,
  estimateContextUsage,
  findCutPoint,
  type FileOperations,
} from "./compaction-analysis.js";
const logger = getLogger('picro');

const SUMMARIZATION_SYSTEM_PROMPT = `You are a summarization assistant. Your task is to create a concise summary of a conversation branch.
Include:
- Key decisions, conclusions, and outcomes
- Important code snippets, file paths, and data values
- Errors or issues encountered
- Current state and next steps (if any)
- Any context needed to continue the conversation without the full transcript.

Keep the summary under 4000 tokens. Be factual and succinct. Do not add commentary.`;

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
    if (entry === undefined) continue;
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
    const entry = entries[i];
    if (entry === undefined) continue;
    const msg = getMessageFromEntry(entry);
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
    if (entry === undefined) continue;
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
    if (entry === undefined) continue;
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
  if (firstKeptEntryIndex === undefined) return null;
  const firstKeptEntry = entries[firstKeptEntryIndex];
  if (firstKeptEntry === undefined) return null;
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
