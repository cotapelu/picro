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

import type { AgentMessage } from "./agent-types.js";
import {
  estimateContextTokens,
  createFileOps,
  extractFileOpsFromMessage,
  computeFileLists,
  formatFileOperations,
  estimateTokens,
  calculateContextTokens,
  getAssistantUsage,
  estimateContextUsage,
  findCutPoint,
} from "./compaction-analysis.js";

// Re-export: public API phân tích (consumers import từ compaction.js).
export {
  createFileOps,
  extractFileOpsFromMessage,
  computeFileLists,
  formatFileOperations,
  estimateTokens,
  estimateContextTokens,
  calculateContextTokens,
  getAssistantUsage,
  estimateContextUsage,
  findCutPoint,
};
export type { FileOperations, CutPointResult } from "./compaction-analysis.js";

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

// ============================================================================
// Compaction Check
// ============================================================================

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


// Re-export: public API prepare/compact (consumers import từ compaction.js).
export {
  getMessageFromEntry,
  findValidCutPoints,
  prepareCompaction,
  compact,
} from "./compaction-prepare.js";
export type { CompactionPreparation } from "./compaction-prepare.js";
