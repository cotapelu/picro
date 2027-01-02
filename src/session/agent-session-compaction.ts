// SPDX-License-Identifier: Apache-2.0

/**
 * Compaction (manual + auto) extracted from agent-session-base.ts
 * (iteration 130f slice 4c — God Object split, pattern iter 128/129).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors (getters for
 * _model/_agentState/thinkingLevel/isCompacting/isStreaming which mutate or
 * derive after construction; get/set for abort controllers + overflow flag).
 * Cross-cluster calls (disconnect/reconnect/abort) are bag callbacks.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { Model } from "../llm/index.js";
import type { ModelRegistry } from "./model-registry.js";
import type { SessionManager } from "./session-manager.js";
import type { SettingsManager } from "../runtime/settings-manager.js";
import type { AgentConfig, ThinkingLevel } from "../agent/types.js";
import type { Agent } from "../agent/agent.js";
import {
  estimateContextUsage,
  shouldCompact,
  prepareCompaction,
  compact as performCompaction,
  calculateContextTokens,
} from "./compaction.js";
import { isContextOverflow } from "../agent/pi-ai-shim.js";

/** Input đã chuẩn bị cho auto-compaction (moved từ agent-session-base — iter 130f). */
export type AutoCompactionInput =
  | { ok: false }
  | {
      ok: true;
      preparation: NonNullable<ReturnType<typeof prepareCompaction>>;
      model: Model;
      auth: { apiKey: string; headers?: Record<string, string> };
    };

export interface CompactionDeps {
  sessionManager: SessionManager;
  settingsManager: SettingsManager;
  modelRegistry: ModelRegistry;
  config: AgentConfig;
  agent: Agent;
  emit: (event: any) => void;
  getModel: () => Model | undefined;
  getThinkingLevel: () => ThinkingLevel;
  isCompacting: () => boolean;
  isStreaming: () => boolean;
  getAgentState: () => any;
  getCompactionAbortController: () => AbortController | undefined;
  setCompactionAbortController: (c: AbortController | undefined) => void;
  getAutoCompactionAbortController: () => AbortController | undefined;
  setAutoCompactionAbortController: (c: AbortController | undefined) => void;
  getOverflowRecoveryAttempted: () => boolean;
  setOverflowRecoveryAttempted: (v: boolean) => void;
  disconnectFromAgent: () => void;
  reconnectToAgent: () => void;
  abort: () => void;
  /** White-box test seam: tests spy/replace session._runAutoCompaction — call
   *  qua instance (callback) thay vì trực tiếp để spy intercept được. */
  runAutoCompaction: (reason: 'overflow' | 'threshold', willRetry: boolean) => Promise<void>;
}

export async function compactSession(
  deps: CompactionDeps,
): Promise<void> {
    if (deps.isCompacting()) return;

    const compactionConfig = deps.config.compaction ?? {};
    const enabled = compactionConfig.enabled !== false;
    if (!enabled) return;

    deps.disconnectFromAgent();
    deps.abort();
    deps.setCompactionAbortController(new AbortController());
    deps.emit({ type: 'compaction_start', reason: 'manual' });

    try {
      await compactWithModel(deps);
    } catch (error: any) {
      if (deps.getCompactionAbortController()?.signal.aborted) {
        deps.emit({ type: 'compaction_end', reason: 'manual', result: undefined, aborted: true, willRetry: false });
      } else {
        deps.emit({ type: 'compaction_end', reason: 'manual', result: undefined, aborted: false, willRetry: false, errorMessage: error.message });
        throw error;
      }
    } finally {
      deps.setCompactionAbortController(undefined);
      deps.reconnectToAgent();
    }
  }

export async function compactWithModel(
  deps: CompactionDeps,): Promise<void> {
    const model = deps.getModel();
    if (!model) throw new Error('No model selected for compaction');

    const auth = await deps.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok || !auth.apiKey) throw new Error(`No API key for ${model.provider}/${model.id}`);

    const entries = deps.sessionManager.getBranch();
    const settings = deps.settingsManager.getCompactionSettingsForModel(deps.getModel());

    const preparation = prepareCompaction(entries, settings);
    if (!preparation) {
      deps.emit({ type: 'compaction_end', reason: 'manual', result: undefined, aborted: false, willRetry: false });
      return;
    }

    const result = await performCompaction(
      preparation,
      model,
      auth.apiKey,
      auth.headers,
      undefined,
      deps.getCompactionAbortController()?.signal,
      deps.getThinkingLevel()
    );

    deps.sessionManager.appendCompaction(
      result.summary,
      result.firstKeptEntryId,
      result.tokensBefore,
      result.details,
      false
    );

    const sessionContext = deps.sessionManager.buildSessionContext();
    deps.getAgentState().history = sessionContext.messages;

    deps.emit({
      type: 'compaction_end',
      reason: 'manual',
      result: { summary: result.summary, tokensBefore: result.tokensBefore, entriesAdded: 1 },
      aborted: false,
      willRetry: false,
    });
  }

// complexity 20 > 15: verbatim move từ AgentSessionBase._checkCompaction (trước
// đây nằm dưới file-level eslint-disable complexity). Branch map: overflow
// detection + threshold calc + recovery guard + abort checks — tách nhỏ hơn sẽ
// đổi hành vi đã test khóa.
// eslint-disable-next-line complexity
export async function checkCompaction(
  deps: CompactionDeps,assistantMessage: any, skipAbortedCheck = true): Promise<void> {
    const settings = deps.settingsManager.getCompactionSettingsForModel(deps.getModel());
    if (!settings.enabled) return;

    // Skip if aborted (user cancelled) unless explicitly checking
    if (skipAbortedCheck && assistantMessage.stopReason === 'aborted') return;

    const contextWindow = deps.getModel()?.contextWindow ?? 0;

    // Skip overflow check if message from different model
    const currentModel = deps.getModel();
    const sameModel = currentModel !== undefined && assistantMessage.provider === currentModel.provider && assistantMessage.model === currentModel.id;

    // Skip if this assistant message is older than the latest compaction boundary
    const compactionEntry = deps.sessionManager.getLatestCompactionEntry(deps.sessionManager.getBranch());
    const assistantIsFromBeforeCompaction = compactionEntry && assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
    if (assistantIsFromBeforeCompaction) return;

    // Case 1: Overflow - LLM returned context overflow error
    if (sameModel && isContextOverflow(assistantMessage, contextWindow)) {
      await handleOverflowRecovery(deps, assistantMessage);
      return;
    }

    // Case 2: Threshold - context size approaching limit
    let contextTokens: number;
    if (assistantMessage.stopReason === 'error') {
      // Estimate from all messages since no usage data
      const estimate = estimateContextUsage(deps.getAgentState().history);
      if (estimate.lastUsageIndex === null) return; // No usage at all
      // Verify usage is after latest compaction
      if (compactionEntry && estimate.lastUsageIndex !== null) {
        const usageMsg = deps.getAgentState().history[estimate.lastUsageIndex];
        if (usageMsg.role === 'assistant' && usageMsg.timestamp <= new Date(compactionEntry.timestamp).getTime()) {
          return; // Usage is stale (pre-compaction)
        }
      }
      contextTokens = estimate.tokens;
    } else {
      contextTokens = calculateContextTokens(assistantMessage.usage);
    }

    if (shouldCompact(contextTokens, contextWindow, settings)) {
      await deps.runAutoCompaction('threshold', false);
    }
  }

export async function handleOverflowRecovery(
  deps: CompactionDeps,_assistantMessage: any): Promise<void> {
    if (deps.getOverflowRecoveryAttempted()) {
      deps.emit({
        type: 'compaction_end',
        reason: 'overflow',
        result: undefined,
        aborted: false,
        willRetry: false,
        errorMessage: 'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.',
      });
      return;
    }

    deps.setOverflowRecoveryAttempted(true);
    // Remove error message from agent state (it remains in session history)
    const messages = deps.getAgentState().history;
    if (messages.length > 0 && messages[messages.length - 1].role === 'assistant') {
      deps.getAgentState().history = messages.slice(0, -1);
    }

    await deps.runAutoCompaction('overflow', true);
  }

export async function runAutoCompaction(
  deps: CompactionDeps,reason: 'overflow' | 'threshold', willRetry: boolean): Promise<void> {
    if (deps.isCompacting()) return;

    deps.emit({ type: 'compaction_start', reason });
    const abortController = new AbortController();
    deps.setAutoCompactionAbortController(abortController);

    try {
      const input = await resolveAutoCompactionInput(deps, reason, willRetry);
      if (!input.ok) return;
      const { preparation, model, auth } = input;

      const compactResult = await callAutoCompactionModel(deps, 
        preparation,
        model,
        auth.apiKey,
        abortController.signal,
        auth.headers
      );

      await applyAutoCompactionResult(deps, reason, willRetry, compactResult);

      scheduleAutoCompactionRecovery(deps, willRetry);
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : 'compaction failed';
      deps.emit({
        type: 'compaction_end',
        reason,
        result: undefined,
        aborted: false,
        willRetry,
        errorMessage: reason === 'overflow' ? `Context overflow recovery failed: ${errorMessage}` : `Auto-compaction failed: ${errorMessage}`,
      });
    } finally {
      deps.setAutoCompactionAbortController(undefined);
    }
  }

export async function resolveAutoCompactionInput(
  deps: CompactionDeps,
    reason: 'overflow' | 'threshold',
    willRetry: boolean,
  ): Promise<AutoCompactionInput> {
    const entries = deps.sessionManager.getBranch();
    const settings = deps.settingsManager.getCompactionSettingsForModel(deps.getModel());

    const model = deps.getModel();
    if (!model) {
      emitAutoCompactionUnavailableEnd(deps, reason, willRetry);
      return { ok: false };
    }

    const auth = await deps.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok || !auth.apiKey) {
      emitAutoCompactionUnavailableEnd(deps, reason, willRetry);
      return { ok: false };
    }

    const preparation = prepareCompaction(entries, settings);
    if (!preparation) {
      emitAutoCompactionUnavailableEnd(deps, reason, willRetry);
      return { ok: false };
    }

    return { ok: true, preparation, model, auth: { apiKey: auth.apiKey, headers: auth.headers } };
  }

export function emitAutoCompactionUnavailableEnd(
  deps: CompactionDeps,reason: 'overflow' | 'threshold', willRetry: boolean): void {
    deps.emit({
      type: 'compaction_end',
      reason,
      result: undefined,
      aborted: false,
      willRetry,
    });
  }

export async function callAutoCompactionModel(
  deps: CompactionDeps,
    preparation: NonNullable<ReturnType<typeof prepareCompaction>>,
    model: Model,
    apiKey: string,
    signal: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<Awaited<ReturnType<typeof performCompaction>>> {
    // Call compact (calls LLM via performCompaction)
    return performCompaction(
      preparation,
      model,
      apiKey,
      headers,
      undefined,
      signal,
      deps.getThinkingLevel()
    );
  }

export async function applyAutoCompactionResult(
  deps: CompactionDeps,
    reason: 'overflow' | 'threshold',
    willRetry: boolean,
    compactResult: Awaited<ReturnType<typeof performCompaction>>,
  ): Promise<void> {
    // Append compaction entry to session
    deps.sessionManager.appendCompaction(
      compactResult.summary,
      compactResult.firstKeptEntryId,
      compactResult.tokensBefore,
      compactResult.details,
      false // fromExtension
    );

    // Update compaction metrics via AgentLoop
    const tokensSaved = compactResult.tokensBefore - compactResult.tokensAfter;
    deps.agent?.getRunner()?.recordCompaction(tokensSaved);

    // Rebuild agent state messages from session
    const sessionContext = deps.sessionManager.buildSessionContext();
    deps.getAgentState().history = sessionContext.messages;

    deps.emit({
      type: 'compaction_end',
      reason,
      result: {
        summary: compactResult.summary,
        tokensBefore: compactResult.tokensBefore,
        entriesAdded: 1,
      },
      aborted: false,
      willRetry,
    });
  }

export function scheduleAutoCompactionRecovery(
  deps: CompactionDeps,willRetry: boolean): void {
    if (willRetry) {
      // Remove any error message that triggered overflow (already done above, but double-check)
      resumeAgentAfterCompaction(deps, );
    } else if (deps.isStreaming()) {
      // Kick the loop if queued messages exist
      resumeAgentAfterCompaction(deps, );
    }
  }

export function resumeAgentAfterCompaction(
  deps: CompactionDeps,): void {
    setTimeout(() => {
      deps.agent.resume().catch(() => { /* fire-and-forget: lỗi resume được agent tự log/xử lý nội bộ */ });
    }, 0);
  }
