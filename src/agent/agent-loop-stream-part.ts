// SPDX-License-Identifier: Apache-2.0

/**
 * AgentLoopStreamPart — streaming machinery (retry loop + stream event
 * handling) + turn finalization + tool execution cluster + run-termination
 * handlers, extracted from agent-loop-base.ts (iteration 129 — God Object
 * split; hierarchy: AgentLoopBase extends AgentLoopStreamPart extends
 * AgentLoopCorePart).
 *
 * Bodies verbatim from agent-loop-base.ts; `_createRunErrorResult` calls
 * inlined to buildRunResultFromState (Part2 không gọi được method của
 * subclass). private → protected cho access cross-part.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { randomUUID } from "node:crypto";
import {
  type ConversationTurn,
  type AgentRunResult,
  type LLMResponse,
  type ToolCallData,
  type ToolResult,
  type ToolContext,
  type ToolTurn,
  type AssistantTurn,
} from "./types.js";
import { type Context } from "../llm/index.js";
import type { MessageQueue } from "./message-queue.js";
import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  isRetryableLLMError,
  retryDelayFor,
  abortableSleep,
  generateRequestId,
  withStreamRetryExhaustedMarker,
} from "./retry-policy.js";
import {
  buildAssistantContent as pureBuildAssistantContent,
  buildToolContent as pureBuildToolContent,
} from "./agent-loop-pure.js";
import {
  STREAM_REQUEST_TIMEOUT_MS,
  MS_PER_SECOND,
  isGuardedStopReason,
  toProviderStreamError,
  type StreamRunOutcome,
  type RunTimings,
  processStreamEvent,
} from "./agent-loop-stream-support.js";
import {
  buildRunResultFromState,
  failToolCallsFromTruncatedMessage,
} from "./agent-loop-helpers.js";
import { AgentLoopCorePart } from "./agent-loop-core-part.js";
import { getLogger } from "../observability/logger.js";
const logger = getLogger("picro");

/**
 * Streaming + turn-processing machinery. Fields/state lives in
 * AgentLoopCorePart (grandparent); round orchestration that calls into this
 * part lives in AgentLoopBase (child).
 */
export class AgentLoopStreamPart extends AgentLoopCorePart {
  /** Options gọi LLM (stream & non-stream dùng chung shape). */
  /** Retry succeeded - emit success metrics. */
  protected _emitStreamRetrySuccessMetrics(outcome: StreamRunOutcome): void {
    if (outcome.streamAttempts > 0 && !outcome.streamError) {
      this.retryMetrics.onRetrySuccess?.({
        requestId: generateRequestId(),
        totalAttempts: outcome.streamAttempts + 1,
        totalDelayMs: outcome.totalRetryDelayMs,
      });
    }
  }

  /** Options gọi LLM (stream & non-stream dùng chung shape). */
  protected _buildLlmCallOptions(combinedSignal: AbortSignal | undefined): any {
    return {
      signal: combinedSignal,
      sessionId: this.config.sessionId,
      reasoning: this.config.reasoningLevel,
      thinkingBudget:
        this.config.thinkingBudgets?.[
          this.config.reasoningLevel ?? "off"
        ],
    };
  }

  /**
   * Retry loop cho stream: transparent retry on transient provider failures that
   * surface BEFORE any content reached the caller (e.g. HTTP 429 with no body,
   * connection reset). Once the UI has seen deltas we must not re-stream into
   * the same message, so mid-stream failures keep the previous behavior
   * (surfaced as an error, agent run ends).
   */
  protected async *_runStreamRetryLoop(
    llmContext: Context,
    streamOptions: any,
    combinedSignal: AbortSignal | undefined,
    outcome: StreamRunOutcome,
  ): AsyncGenerator<any, void, any> {
    const maxStreamRetries = this.config.maxRetries ?? DEFAULT_MAX_RETRIES;
    let streamAttempt = 0;

    for (;;) {
      let yieldedAny = false;
      try {
        const rawStream = await this._openLlmStreamWithTimeout(llmContext, streamOptions);
        for await (const event of rawStream) {
          if (event?.type === "error" && !yieldedAny) {
            throw toProviderStreamError(event);
          }
          yieldedAny = true;
          yield event;
          await processStreamEvent(event, outcome, { emitter: this.emitter, round: this.state.round, state: this.state });
        }
        if (!outcome.finalMessage && !outcome.streamError) {
          outcome.streamError = "Stream ended without completion";
        }
        break; // completed normally — leave the retry loop
      } catch (err: any) {
        const decision = this._evaluateStreamRetry(err, yieldedAny, streamAttempt, maxStreamRetries, combinedSignal);
        if (decision.canRetry) {
          streamAttempt = decision.nextAttempt;
          await this._retryStreamAttempt(streamAttempt, err, combinedSignal, outcome, maxStreamRetries);
          continue;
        }
        await this._exhaustStreamRetries(streamAttempt, err, outcome);
        break;
      }
    }

    outcome.streamAttempts = streamAttempt;
  }

  /** Mở stream với race chống treo: provider không trả stream trong timeout → throw. */
  protected async _openLlmStreamWithTimeout(
    llmContext: Context,
    streamOptions: any,
  ): Promise<AsyncIterable<any>> {
    return Promise.race([
      this.llmStream(llmContext, streamOptions),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error('Stream request timeout: provider did not return stream'));
        }, STREAM_REQUEST_TIMEOUT_MS);
      }),
    ]);
  }


  /** Quyết định có retry stream được không: chỉ khi chưa yield delta + lỗi retryable + còn lượt. */
  protected _evaluateStreamRetry(
    err: any,
    yieldedAny: boolean,
    streamAttempt: number,
    maxStreamRetries: number,
    combinedSignal: AbortSignal | undefined,
  ): { canRetry: boolean; nextAttempt: number } {
    const aborted = this.state.isCancelled || (combinedSignal?.aborted ?? false);
    const retryable = !aborted && isRetryableLLMError(err);
    const canRetry = !yieldedAny && retryable && streamAttempt < maxStreamRetries;
    return { canRetry, nextAttempt: streamAttempt + 1 };
  }

  /** Một lượt retry: delay + metrics onRetryStart + emit auto_retry_start + sleep khả abort. */
  protected async _retryStreamAttempt(
    streamAttempt: number,
    err: any,
    combinedSignal: AbortSignal | undefined,
    outcome: StreamRunOutcome,
    maxStreamRetries: number,
  ): Promise<void> {
    const delay = retryDelayFor(streamAttempt, err, {
      baseDelayMs: this.config.retryDelayMs ?? DEFAULT_BASE_DELAY_MS,
      maxDelayMs: this.config.maxRetryDelayMs ?? DEFAULT_MAX_DELAY_MS,
    });
    const requestId = generateRequestId();
    this.retryMetrics.onRetryStart?.({
      requestId,
      attempt: streamAttempt,
      maxAttempts: maxStreamRetries,
      delayMs: delay,
      errorMessage: String(err?.message ?? err),
    });
    await this.emitter.emit({
      type: "auto_retry_start",
      timestamp: Date.now(),
      round: this.state.round,
      attempt: streamAttempt,
      maxAttempts: maxStreamRetries,
      delayMs: delay,
      errorMessage: String(err?.message ?? err),
      retryAfterMs: delay,
      requestId,
      message: `Lỗi kết nối/provider: ${String(err?.message ?? err)}. Thử lại lần ${streamAttempt}/${maxStreamRetries} sau ${Math.ceil(delay / MS_PER_SECOND)} giây…`,
    } as any);
    outcome.totalRetryDelayMs += delay;
    await abortableSleep(delay, combinedSignal);
    outcome.streamingMessage = null;
  }

  /**
   * Hết lượt retry: đánh dấu exhausted (chống double-retry tầng Session),
   * metrics onRetryExhausted, emit error, cancel run.
   */
  protected async _exhaustStreamRetries(
    streamAttempt: number,
    err: any,
    outcome: StreamRunOutcome,
  ): Promise<void> {
    outcome.streamError = withStreamRetryExhaustedMarker(String(err?.message ?? err));
    this.state.isCancelled = true;
    this.retryMetrics.onRetryExhausted?.({
      requestId: generateRequestId(),
      totalAttempts: streamAttempt + 1,
      totalDelayMs: outcome.totalRetryDelayMs,
      finalError: String(err?.message ?? err),
    });
    await this.emitter.emit({
      type: "error",
      timestamp: Date.now(),
      round: this.state.round,
      message: `Đã retry ${streamAttempt} lần mà không thành công. Dừng retry. Lỗi cuối: ${String(err?.message ?? err)}`,
      stack: err?.stack,
    } as any);
  }

  /** Nếu stream lỗi/không có finalMessage: debug timing + agent:end, trả errorResult; null nếu ổn. */
  protected async _failStreamingRoundIfIncomplete(
    outcome: StreamRunOutcome,
    timings: RunTimings,
  ): Promise<AgentRunResult | null> {
    let err: string | null = null;
    if (outcome.streamError) {
      err = outcome.streamError;
    } else if (!outcome.finalMessage) {
      err = "No final message from LLM";
    }
    if (err === null) return null;

    await this._emitDebugRunTiming(timings);
    const errorResult = buildRunResultFromState(this.state, { finalAnswer: "", success: false, stopReason: "error", error: err });
    await this._emitAgentEndResult(errorResult);
    return errorResult;
  }

  /** Non-streaming: llmComplete + metrics + emit llm:response/message:start/message:end. */
  protected async _handleNonStreamingResponse(
    llmContext: Context,
    llmStartTime: number,
    combinedSignal: AbortSignal | undefined,
    timings: RunTimings,
  ): Promise<LLMResponse | null> {
    const llmResponse = await this.llmComplete(llmContext, this._buildLlmCallOptions(combinedSignal));
    const response = llmResponse as any;
    const llmRequestTime = Date.now() - llmStartTime;
    timings.totalLLMRequestTime += llmRequestTime;
    // Update LLM metrics
    this.metrics.llmCalls++;
    if (response?.usage) {
      this.metrics.llmTokensInput += response.usage.input || 0;
      this.metrics.llmTokensOutput += response.usage.output || 0;
      this.state.lastActualTokens = response.usage.totalTokens || 0;
    }
    this.metrics.llmTotalLatencyMs += llmRequestTime;

    await this.emitter.emit({
      type: "llm:response",
      timestamp: Date.now(),
      round: this.state.round,
      tokensUsed: response?.usage?.totalTokens ?? 0,
      toolCallsCount: response?.toolCalls?.length ?? 0,
    } as any);

    const assistantTurn = this._finalizeAssistantTurn(response);
    // Emit message:start and message:end for non-streaming
    void this.emitter.emit({
      type: "message:start",
      timestamp: Date.now(),
      round: this.state.round,
      turn: assistantTurn,
    } as any);
    void this.emitter.emit({
      type: "message:end",
      timestamp: Date.now(),
      round: this.state.round,
      turn: assistantTurn,
    } as any);
    return llmResponse;
  }

  /** Turn kết thúc có final result: debug timing + logger + agent:end, trả kết quả cuối. */
  protected async _handleTurnEnded(
    finalResultCandidate: AgentRunResult,
    roundStartTime: number,
    timings: RunTimings,
  ): Promise<AgentRunResult> {
    if (this.config.debug) {
      await this.emitter.emit({
        type: "debug:run:timing",
        timestamp: Date.now(),
        totalRunTime: Date.now() - roundStartTime,
        totalContextBuildingTime: timings.totalContextBuildingTime,
        totalLLMRequestTime: timings.totalLLMRequestTime,
        totalToolExecutionTime: timings.totalToolExecutionTime,
      } as any);
      // Debug: log termination reason
      logger.info(`[AgentLoop] Terminated after ${this.state.round} rounds. stopReason=${finalResultCandidate.stopReason} success=${finalResultCandidate.success} totalToolCalls=${this.state.totalToolCalls} totalTokens=${this.state.totalTokens}`);
    }
    await this._emitAgentEndResult(finalResultCandidate);
    return finalResultCandidate;
  }

  /** Error path của run: error event + debug timing + agent:end, trả errorResult. */
  protected async _failRunFromError(error: any, timings: RunTimings): Promise<AgentRunResult> {
    const errorMessage = error.message || String(error);
    await this.emitter.emit({
      type: "error",
      timestamp: Date.now(),
      round: this.state.round,
      message: errorMessage,
      stack: error.stack,
    } as any);
    const errorResult = buildRunResultFromState(this.state, { finalAnswer: "", success: false, stopReason: "error", error: errorMessage });
    await this._emitDebugRunTiming(timings);
    // Debug: log termination reason (error)
    if (this.config.debug) {
      logger.info(`[AgentLoop] Terminated with error after ${this.state.round} rounds. error=${errorResult.error} totalToolCalls=${this.state.totalToolCalls} totalTokens=${this.state.totalTokens}`);
    }
    await this._emitAgentEndResult(errorResult);
    return errorResult;
  }

  /**
   * Build assistant content blocks from either shape:
   * - LLMResponse: `content` is a plain string, tool calls live in `toolCalls`
   *   (non-streaming path).
   * - AssistantMessage: `content` is already an array of blocks
   *   (streaming path, produced by src/llm providers). Assuming the
   *   non-streaming shape here silently nested the whole block array inside a
   *   single text block and dropped every toolCall block.
   */
  protected createAssistantTurn(response: any): ConversationTurn {
    return {
      id: randomUUID(),
      role: "assistant",
      content: pureBuildAssistantContent(response),
      timestamp: Date.now(),
      stopReason: response.stopReason,
      errorMessage: response.errorMessage,
      usage: response.usage,
    };
  }

  protected createToolTurn(result: ToolResult): ToolTurn {
    const isError = "error" in result;
    return {
      role: "tool",
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      content: pureBuildToolContent(result),
      isError,
      details: (result as any).metadata?.details,
      timestamp: Date.now(),
    };
  }

  protected async _handleFollowUpAfterTools(
    followUpQueue: MessageQueue,
    toolExecutionTime: number,
  ): Promise<{ handled: true; needNextTurn: boolean; toolExecutionTime: number } | { handled: false }> {
    const followUpTurns = await this.followUpManager.collect(
      followUpQueue,
      this.config.getFollowUpMessages,
      this.config.debug,
    );
    if (followUpTurns.length > 0) {
      this.state.history.push(...followUpTurns);
      this.lastTurnNewMessages.push(...followUpTurns);
      return { handled: true, needNextTurn: true, toolExecutionTime };
    }
    return { handled: false };
  }

  protected async _emitLlmRequest(llmContext: Context): Promise<number> {
    const llmStartTime = Date.now();
    await this.emitter.emit({
      type: "llm:request",
      timestamp: Date.now(),
      round: this.state.round,
      promptLength: llmContext.messages.length,
      toolsAvailable: this.tools.length,
    } as any);
    return llmStartTime;
  }

  protected _finalizeAssistantTurn(message: any): AssistantTurn {
    const assistantTurn = this.createAssistantTurn(message);
    this.state.history.push(assistantTurn);
    this.lastTurnAssistant = assistantTurn as AssistantTurn;
    this.lastTurnNewMessages = [assistantTurn];
    this.lastTurnToolResults = [];
    this._enforceHistoryLimits();
    return assistantTurn as AssistantTurn;
  }

  protected async _failTruncatedToolCallsIfAny(
    toolCalls: ToolCallData[],
    isStreaming: boolean,
    finalMessage: any,
    response: LLMResponse | null,
  ): Promise<boolean> {
    // Fail tool calls when the response did not finish normally. A provider
    // error mid-stream leaves salvaged/partial toolcall deltas behind
    // (openai-compatible parses partial JSON incrementally); executing them
    // runs half-formed commands (e.g. a bash command cut mid-string).
    // "error"/"aborted" reach here through the non-streaming path
    // (agent.resume(), session-level retry).
    const stopReason = isStreaming ? finalMessage?.stopReason : response?.stopReason;
    const guardedStopReason = isGuardedStopReason(stopReason) ? stopReason : undefined;
    if (guardedStopReason !== undefined && toolCalls.length > 0) {
      const streamCutEarly =
        (finalMessage as any)?._streamCutEarly === true ||
        (response as any)?._streamCutEarly === true;
      const result = await failToolCallsFromTruncatedMessage(
        toolCalls,
        this.emitter.emit.bind(this.emitter),
        guardedStopReason,
        streamCutEarly,
      );
      // Add failed tool results to state
      for (const msg of result.messages) {
        this.state.history.push(msg);
      }
      await this._emitDebugRoundTiming(0, 0, isStreaming);
      return true;
    }
    return false;
  }

  protected async _executeTools(
    toolCalls: ToolCallData[],
    combinedSignal: AbortSignal,
    roundStartTime: number,
    isStreaming: boolean,
  ): Promise<{ toolResults: ToolResult[]; toolExecutionTime: number }> {
    this.truncationContinuations = 0; // a tool round-trip means real progress — fresh budget
    const toolContext: ToolContext = {
      round: this.state.round,
      runtimeState: this.state,
      signal: combinedSignal,
    };

    const toolExecStartTime = Date.now();
    const toolResults = await this.toolExecutor.executeAll(
      toolCalls,
      toolContext,
      combinedSignal,
    );
    const toolExecutionTime = Date.now() - toolExecStartTime;

    this.state.totalToolCalls += toolCalls.length;
    this.metrics.toolCalls += toolResults.length;
    this.metrics.toolSuccesses += toolResults.filter(r => !r.isError).length;
    this.metrics.toolFailures += toolResults.filter(r => r.isError).length;
    this.metrics.toolTotalLatencyMs += toolExecutionTime;
    this.state.toolResults.push(...toolResults);
    this._enforceToolResultsLimit();

    const toolTurns: ToolTurn[] = [];
    for (const result of toolResults) {
      const toolTurn = this.createToolTurn(result);
      this.state.history.push(toolTurn);
      toolTurns.push(toolTurn);
      this.lastTurnNewMessages.push(toolTurn);
    }
    this.lastTurnToolResults = toolResults;

    await this._emitDebugRoundTiming(roundStartTime, toolExecutionTime, isStreaming);

    return { toolResults, toolExecutionTime };
  }
}
