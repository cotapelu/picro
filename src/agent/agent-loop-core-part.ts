// SPDX-License-Identifier: Apache-2.0

/**
 * AgentLoopCorePart — state + lifecycle + events + queues + metrics + context
 * building + no-tools turn handling + history-limit enforcement, extracted
 * from agent-loop-base.ts (iteration 129 — God Object split, pattern iter 128:
 * AgentLoopBase extends AgentLoopStreamPart extends AgentLoopCorePart).
 *
 * Fields declared here (protected) stay ON THE INSTANCE — white-box tests
 * access them via `as any` without breakage. Bodies verbatim from
 * agent-loop-base.ts; method bodies moved unchanged.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import {
  type AgentRuntimeState,
  type AgentConfig,
  type AgentRunResult,
  type ConversationTurn,
  type LLMResponse,
  type StopReason,
  type AgentTool,
  type SessionMetrics,
  type AssistantTurn,
  type ToolResult,
  createSessionMetrics,
} from "./types.js";
import type { ToolExecutor } from "./tool-executor.js";
import { EventEmitter } from "../events/event-emitter.js";
import type { ContextBuilder } from "./context-manager.js";
import type { MessageQueue } from "./message-queue.js";
import { FollowUpManager } from "./follow-up-manager.js";
import {
  createPrometheusRetryMetrics,
  globalRetryMetrics,
  type RetryMetrics,
} from "./retry-policy.js";
import type { Context } from "../llm/index.js";
import {
  type RunTimings,
  MAX_RETAINED_TOOL_HISTORY,
} from "./agent-loop-stream-support.js";
import {
  extractTurnOutcome,
  enforceHistoryToolTurns,
  enforceToolResultsCap,
  convertTurnsToMessages as pureConvertTurnsToMessages,
  extractSystemPromptFromTurns,
} from "./agent-loop-helpers.js";
import { getLogger } from "../observability/logger.js";
const logger = getLogger("picro");

/**
 * Core state and shared machinery of the agent loop. Constructor wiring lives
 * in AgentLoopBase (it owns the public constructor signature); fields are
 * assigned there.
 */
export class AgentLoopCorePart {
  protected state!: AgentRuntimeState;
  protected config!: AgentConfig;
  protected emitter!: EventEmitter;
  protected toolExecutor!: ToolExecutor;
  protected contextBuilder?: ContextBuilder | null;
  protected abortController: AbortController | null = null;
  protected tools!: AgentTool[];
  protected llmComplete!: (
    context: Context,
    options?: any,
  ) => Promise<LLMResponse>;
  protected llmStream!: (
    context: Context,
    options?: any,
  ) => Promise<AsyncIterable<any>>;
  // State for prepareNextTurn hook
  protected lastTurnAssistant: AssistantTurn | null = null;
  protected lastTurnToolResults: ToolResult[] = [];
  protected lastTurnNewMessages: ConversationTurn[] = [];

  protected followUpManager = new FollowUpManager();
  protected metrics: SessionMetrics = createSessionMetrics();
  // Retry metrics for Prometheus
  protected retryMetrics: RetryMetrics = createPrometheusRetryMetrics(globalRetryMetrics, { component: 'agent_loop' });
  // Memory safeguards to prevent OOM from accumulating too many tool outputs
  protected readonly MAX_TOOL_TURNS = MAX_RETAINED_TOOL_HISTORY; // keep at most 1000 tool role turns
  protected readonly MAX_TOOL_RESULTS = MAX_RETAINED_TOOL_HISTORY; // keep at most 1000 tool results
  /**
   * Giới hạn số lần tự tiếp tục khi lượt trả lời bị cắt bởi output-token limit
   * (stopReason === "length") mà không có tool call hoàn chỉnh. Sau số lần này,
   * dừng hẳn và báo lỗi như cũ — tránh vòng lặp vô hạn khi model chỉ toàn suy nghĩ.
   */
  protected readonly MAX_TRUNCATION_CONTINUATIONS = 3;
  protected truncationContinuations = 0;

  protected createInitialState(): AgentRuntimeState {
    const state: AgentRuntimeState = {
      round: 0,
      totalToolCalls: 0,
      totalTokens: 0,
      promptLength: 0,
      lastTokenCount: 0,
      lastActualTokens: 0,
      isRunning: false,
      isCancelled: false,
      toolResults: [],
      history: [],
      metadata: {},
      streamingMessage: undefined,
      pendingToolCalls: new Set<string>(),
    };
    // Alias messages to history for backward compatibility
    (state as any).messages = state.history;
    return state;
  }

  /**
   * Replace the ContextBuilder used for subsequent turns.
   * Called by Agent.setModel() so the limits always come from the active
   * model's contextWindow / maxTokens rather than a build-time default.
   */
  public setContextBuilder(contextBuilder: ContextBuilder | null): void {
    this.contextBuilder = contextBuilder;
  }

  /** Abort current execution */
  public abort(): void {
    this.state.isCancelled = true;
    this.abortController?.abort();
  }

  /** Get current state snapshot */
  getState(): Readonly<AgentRuntimeState> {
    return { ...this.state };
  }

  /** Reset state for new run */
  public reset(): void {
    this.state = this.createInitialState();
  }

  protected async _emitAgentStart(initialPrompt: string): Promise<void> {
    await this.emitter.emit({
      type: "agent:start",
      timestamp: Date.now(),
      round: 0,
      initialPrompt,
    } as any);
  }

  protected async _emitAgentEndResult(result: AgentRunResult): Promise<void> {
    await this.emitter.emit({
      type: "agent:end",
      timestamp: Date.now(),
      round: this.state.round,
      result,
    } as any);
  }

  /** Phát debug:run:timing (chỉ khi config.debug) với tổng thời gian run. */
  protected async _emitDebugRunTiming(timings: RunTimings): Promise<void> {
    if (!this.config.debug) return;
    await this.emitter.emit({
      type: "debug:run:timing",
      timestamp: Date.now(),
      totalRunTime: Date.now() - timings.runStartTime,
      totalContextBuildingTime: timings.totalContextBuildingTime,
      totalLLMRequestTime: timings.totalLLMRequestTime,
      totalToolExecutionTime: timings.totalToolExecutionTime,
    } as any);
  }

  protected async _emitDebugRoundTiming(
    roundStartTime: number,
    toolExecutionTime: number,
    isStreaming: boolean,
  ): Promise<void> {
    if (this.config.debug && !isStreaming) {
      const roundEndTime = Date.now();
      const totalRoundTime = roundEndTime - roundStartTime;
      await this.emitter.emit({
        type: "debug:round:timing",
        timestamp: Date.now(),
        round: this.state.round,
        contextBuildingTime: 0,
        memoryRetrievalTime: 0,
        llmRequestTime: 0,
        toolExecutionTime,
        totalRoundTime,
      } as any);
    }
  }

  protected drainQueue(queue: MessageQueue): ConversationTurn[] {
    return queue.drainAll();
  }

  protected async _collectSteeringTurns(
    steeringQueue: MessageQueue,
  ): Promise<ConversationTurn[]> {
    if (this.config.getSteeringMessages) {
      try {
        return await this.config.getSteeringMessages();
      } catch (e) {
        if (this.config.debug)
          logger.error("getSteeringMessages hook error:", { error: e });
        return [];
      }
    } else if (steeringQueue.hasPending) {
      return this.drainQueue(steeringQueue);
    }
    return [];
  }

  /** Get accumulated session metrics */
  public async getMetrics(): Promise<SessionMetrics> {
    return this.metrics;
  }

  /** Record a successful compaction and tokens saved */
  public recordCompaction(tokensSaved: number): void {
    this.metrics.compactions++;
    this.metrics.compactionTokensSaved += tokensSaved;
  }

  // Build LLM Context from turns
  protected async buildLlmContext(
    turns: ConversationTurn[],
    signal?: AbortSignal,
  ): Promise<Context> {
    // If custom transformContext is provided, use legacy path (respects transformContext)
    if (this.config.transformContext) {
      return this._buildContextLegacy(turns, signal);
    }
    // Use ContextBuilder if available and no custom convertToLlm
    if (this.contextBuilder && !this.config.convertToLlm) {
      return this._buildContextWithContextBuilder(turns);
    }
    // Fallback to legacy path
    return this._buildContextLegacy(turns, signal);
  }

  /** Build context using ContextBuilder (with tokenCount) */
  protected async _runPreRoundHooks(): Promise<void> {
    if (!this.config.prepareNextTurn || !this.lastTurnAssistant) return;
    try {
      const overrides = await this.config.prepareNextTurn({
        lastAssistantMessage: this.lastTurnAssistant,
        toolResults: this.lastTurnToolResults,
        newMessages: this.lastTurnNewMessages,
        round: this.state.round - 1,
        state: { ...this.state },
      });
      if (overrides?.reasoningLevel !== undefined) {
        this.config.reasoningLevel = overrides.reasoningLevel;
      }
      if (overrides?.model) {
        if (this.config.setModel) {
          this.config.setModel(overrides.model);
        } else {
          this.state.metadata["nextModel"] = overrides.model;
        }
      }
      if (overrides?.context) {
        this.state.history = overrides.context;
      }
    } catch (e) {
      if (this.config.debug) logger.error("prepareNextTurn hook error:", { error: e });
    } finally {
      this.lastTurnAssistant = null;
      this.lastTurnToolResults = [];
      this.lastTurnNewMessages = [];
    }
  }

  protected async _buildContextWithContextBuilder(
    turns: ConversationTurn[],
  ): Promise<Context> {
    const systemPrompt = this.config.systemPrompt || extractSystemPromptFromTurns(turns);
    const contextBuilder = this.contextBuilder;
    if (contextBuilder === null || contextBuilder === undefined) {
      return this._buildContextLegacy(turns);
    }
    const result = contextBuilder.build(
      systemPrompt || "",
      turns
    );
    const llmMessages = pureConvertTurnsToMessages(turns);
    return {
      messages: llmMessages as any,
      systemPrompt,
      tools: this.tools as any,
      tokenCount: result.tokenCount,
    };
  }

  /** Build context via legacy path (no tokenCount) */
  protected async _buildContextLegacy(
    turns: ConversationTurn[],
    signal?: AbortSignal,
  ): Promise<Context> {
    let processed = turns;
    if (this.config.transformContext) {
      processed = await this.config.transformContext(turns, signal);
    }

    const llmMessages = this.config.convertToLlm
      ? await this.config.convertToLlm(processed)
      : pureConvertTurnsToMessages(processed);

    const systemPrompt = this.config.systemPrompt || extractSystemPromptFromTurns(processed);

    return {
      messages: llmMessages as any,
      systemPrompt,
      tools: this.tools as any,
    };
  }

  protected async _processTurnWithoutTools(
    isStreaming: boolean,
    finalMessage: any,
    response: LLMResponse | null,
    followUpQueue: MessageQueue,
  ): Promise<{ needNextTurn: boolean; finalResult?: AgentRunResult; toolExecutionTime?: number }> {
    const followUpTurns = await this.followUpManager.collect(
      followUpQueue,
      this.config.getFollowUpMessages,
      this.config.debug,
    );
    if (followUpTurns.length > 0) {
      this.state.history.push(...followUpTurns);
      this.lastTurnNewMessages.push(...followUpTurns);
      return { needNextTurn: true };
    }

    const { finalAnswer, stopReason, errorMessage } = extractTurnOutcome(
      isStreaming,
      finalMessage,
      response,
    );

    const truncation = await this._resolveTurnTruncation(
      stopReason,
      errorMessage,
      response,
    );
    if (truncation.cutOff) {
      return { needNextTurn: true };
    }

    const truncated = stopReason === "length";
    return {
      needNextTurn: false,
      finalResult: {
        finalAnswer,
        totalRounds: this.state.round,
        totalToolCalls: this.state.totalToolCalls,
        totalTokens: this.state.totalTokens,
        toolResults: this.state.toolResults,
        success: !truncation.streamEndedEarly,
        stopReason: stopReason || "stop",
        error: truncated ? truncation.truncationError : errorMessage,
        finalState: { ...this.state },
      },
      toolExecutionTime: 0,
    };
  }

  protected async _resolveTurnTruncation(
    stopReason: StopReason | undefined,
    errorMessage: string | undefined,
    response: LLMResponse | null,
  ): Promise<{ cutOff: boolean; streamEndedEarly: boolean; truncationError: string | undefined }> {
    // A turn cut off by the output-token limit is NOT a successful answer.
    // Unlike pi-mono (whose loop simply ends here), picro gives the model a
    // bounded number of continuation attempts: inject a short steering note and
    // let the run resume where it stopped. Capped so a model that endlessly
    // spends its whole budget on reasoning cannot loop forever.
    const truncated = stopReason === "length";
    // Provider closed the stream without sending a finish_reason (e.g. local
    // harness cutting the connection early). The reply is incomplete — treat it
    // like truncation so the agent can resume instead of landing on `ready`
    // with a half-finished answer.
    const streamCutEarly =
      stopReason === "error" &&
      (typeof errorMessage === "string" &&
        errorMessage.includes("Stream ended without a finish_reason") ||
        (response as any)?._streamCutEarly === true);

    const canContinue =
      (truncated || streamCutEarly) && this.truncationContinuations < this.MAX_TRUNCATION_CONTINUATIONS;
    if (canContinue) {
      await this._injectTruncationHint();
      return { cutOff: true, streamEndedEarly: false, truncationError: undefined };
    }
    if (!truncated && !streamCutEarly) {
      this.truncationContinuations = 0;
    }
    const streamEndedEarly = truncated || streamCutEarly;
    const truncationError = streamEndedEarly
      ? `[ERROR] Agent Turn - model output was cut off before finishing. ${
          streamCutEarly
            ? "The provider closed the stream without a finish_reason. Retry, or check provider status if it persists."
            : "lower the thinking level (/thinking) or split the request into smaller steps."
        }`
      : undefined;

    if (streamEndedEarly) {
      await this.emitter.emit({
        type: "error",
        timestamp: Date.now(),
        round: this.state.round,
        message: truncationError,
      } as any);
    }

    return { cutOff: false, streamEndedEarly, truncationError };
  }

  protected async _injectTruncationHint(): Promise<void> {
    this.truncationContinuations += 1;
    const hint =
      "[System notice: your previous reply was cut off before finishing. " +
      "Continue exactly from where you stopped — do NOT repeat yourself. " +
      "If you were about to call a tool, re-issue the tool call with complete arguments.]";
    this.state.history.push({
      role: "user",
      content: [{ type: "text", text: hint }],
      timestamp: Date.now(),
    } as any);
    await this.emitter.emit({
      type: "truncated_continue",
      timestamp: Date.now(),
      round: this.state.round,
      continuation: this.truncationContinuations,
      max: this.MAX_TRUNCATION_CONTINUATIONS,
    } as any);
  }

  protected _enforceHistoryLimits(): void {
    const result = enforceHistoryToolTurns(this.state.history, this.MAX_TOOL_TURNS);
    if (result.removed === 0) return;
    this.state.history = result.history;
    this.metrics.historyEvictions += result.removed;
    if (this.config.debug) {
      logger.warn(`[AgentLoop] History limit: removed ${result.removed} old tool turns (kept ${this.MAX_TOOL_TURNS})`);
    }
  }

  protected _enforceToolResultsLimit(): void {
    const result = enforceToolResultsCap(this.state.toolResults, this.MAX_TOOL_RESULTS);
    if (result.removed === 0) return;
    this.state.toolResults = result.toolResults;
    this.metrics.toolResultsEvictions += result.removed;
    if (this.config.debug) {
      logger.warn(`[AgentLoop] toolResults limit: removed ${result.removed} old results (kept ${this.MAX_TOOL_RESULTS})`);
    }
  }
}
