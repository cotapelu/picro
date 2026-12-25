// SPDX-License-Identifier: Apache-2.0
/* eslint-disable no-console */
/**
 * AgentLoop: core loop execution.
 * Different from pi-agent-legacy: class-based, simpler flow.
 */
/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars, typescript/strict-boolean-expressions */

import { randomUUID } from "node:crypto";
import { ConversationTurn, AgentRuntimeState, AgentConfig, AgentRunResult, LLMResponse, ToolCallData, ToolResult, ToolContext, LoopStrategy, AgentTool, StopReason, ToolTurn, AssistantTurn, SystemTurn, AgentContext, TextBlock, ImageBlock, ThinkingBlock, ToolCallBlock, ContentBlock, SuccessfulToolResult, FailedToolResult, SessionMetrics, createSessionMetrics } from "./types.js";
import {
  getCurrentTools,
  getToolStateChanges,
  toToolDeclaration,
  type Context,
} from "../llm/index.js";
import { EventEmitter } from "../events/event-emitter.js";
import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  isRetryableLLMError,
  retryDelayFor,
  abortableSleep,
  generateRequestId,
  createPrometheusRetryMetrics,
  globalRetryMetrics,
  RetryMetrics,
  checkCircuitBreaker,
  recordCircuitBreakerFailure,
  recordCircuitBreakerSuccess,
  withStreamRetryExhaustedMarker,
} from "./retry-policy.js";
import { ToolExecutor } from "./tool-executor.js";
import { ContextBuilder } from "./context-manager.js";
import { MessageQueue } from "./message-queue.js";
import { FollowUpManager } from "./follow-up-manager.js";

/**
 * Stop reasons that mean "the response did NOT finish normally": tool calls
 * carried by such a response must fail instead of execute (their arguments
 * may be truncated/salvaged — see _processTurnWithTools).
 */
const GUARDED_STOP_REASONS = ["length", "error", "aborted"] as const;
type GuardedStopReason = (typeof GUARDED_STOP_REASONS)[number];

function isGuardedStopReason(value: unknown): value is GuardedStopReason {
  return GUARDED_STOP_REASONS.some((reason) => reason === value);
}

/**
 * Manages the agent execution loop.
 * Separated from Agent class for cleaner architecture.
 */
export class AgentLoop {
  private state: AgentRuntimeState;
  private config: AgentConfig;
  private emitter: EventEmitter;
  private toolExecutor: ToolExecutor;
  private contextBuilder?: ContextBuilder | null;
  private strategy: LoopStrategy; // eslint-disable-line no-unused-private-class-members
  private abortController: AbortController | null = null;
  private tools: AgentTool[];
  private llmComplete: (
    context: Context,
    options?: any,
  ) => Promise<LLMResponse>;
  private llmStream: (
    context: Context,
    options?: any,
  ) => Promise<AsyncIterable<any>>;
  // State for prepareNextTurn hook
  private lastTurnAssistant: AssistantTurn | null = null;
  private lastTurnToolResults: ToolResult[] = [];
  private lastTurnNewMessages: ConversationTurn[] = [];

  private followUpManager = new FollowUpManager();
  /** Optional provider for the circuit-breaker key (e.g. "provider:model"). */
  private circuitBreakerKeyProvider?: () => string | undefined;
  private metrics: SessionMetrics = createSessionMetrics();
  // Retry metrics for Prometheus
  private retryMetrics: RetryMetrics = createPrometheusRetryMetrics(globalRetryMetrics, { component: 'agent_loop' });
  // Memory safeguards to prevent OOM from accumulating too many tool outputs
  private readonly MAX_TOOL_TURNS = 1000; // keep at most 1000 tool role turns
  private readonly MAX_TOOL_RESULTS = 1000; // keep at most 1000 tool results
  /**
   * Giới hạn số lần tự tiếp tục khi lượt trả lời bị cắt bởi output-token limit
   * (stopReason === "length") mà không có tool call hoàn chỉnh. Sau số lần này,
   * dừng hẳn và báo lỗi như cũ — tránh vòng lặp vô hạn khi model chỉ toàn suy nghĩ.
   */
  private readonly MAX_TRUNCATION_CONTINUATIONS = 3; // eslint-disable-line no-magic-numbers
  private truncationContinuations = 0;

  constructor(
    config: AgentConfig,
    emitter: EventEmitter,
    toolExecutor: ToolExecutor,
    contextBuilder: ContextBuilder | null,
    strategy: LoopStrategy,
    llmComplete: (context: Context, options?: any) => Promise<LLMResponse>,
    llmStream: (context: Context, options?: any) => Promise<AsyncIterable<any>>,
    tools: AgentTool[] = [],
    /** Optional: provider:model key used for circuit-breaking the stream path. */
    circuitBreakerKey?: string | (() => string | undefined),
  ) {
    this.circuitBreakerKeyProvider =
      typeof circuitBreakerKey === 'function' ? circuitBreakerKey : () => circuitBreakerKey;
    this.config = config;
    this.emitter = emitter;
    this.toolExecutor = toolExecutor;
    this.contextBuilder = contextBuilder;
    this.strategy = strategy;
    this.tools = tools;
    this.llmComplete = llmComplete;
    this.llmStream = llmStream;
    this.state = this.createInitialState();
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

  private createInitialState(): AgentRuntimeState {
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

  // Convert ConversationTurn[] to any[] (compatible with llm Message)
  private convertTurnsToMessages(turns: ConversationTurn[]): any[] {
    return turns
      .filter((turn) => turn.role !== "system")
      .map((turn) => {
        if (turn.role === "user") {
          return {
            role: "user",
            content: turn.content
              .map((c) => {
                if (c.type === "text") return { type: "text", text: c.text };
                if (c.type === "image")
                  return {
                    type: "image_url",
                    image_url: { url: `data:${c.mimeType};base64,${c.data}` },
                  };
                return null;
              })
              .filter(Boolean),
          };
        } else if (turn.role === "assistant") {
          return {
            role: "assistant",
            content: turn.content
              .map((c) => {
                if (c.type === "text") return { type: "text", text: c.text };
                if (c.type === "thinking")
                  return { type: "thinking", thinking: c.thinking };
                if (c.type === "toolCall")
                  return {
                    type: "toolCall",
                    id: c.id,
                    name: c.name,
                    arguments: c.arguments,
                  };
                return null;
              })
              .filter(Boolean),
            stopReason: turn.stopReason,
            usage: turn.usage,
          };
        } else if (turn.role === "tool") {
          const textContent = turn.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("");
          return {
            role: "toolResult",
            content: [{ type: "text", text: textContent }],
            toolCallId: turn.toolCallId,
            toolName: turn.toolName,
            isError: turn.isError,
            timestamp: turn.timestamp,
          };
        }
        return null;
      })
      .filter(Boolean);
  }

  // Build LLM Context from turns
  private async buildLlmContext(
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
  private async _runPreRoundHooks(): Promise<void> {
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
          this.state.metadata.nextModel = overrides.model;
        }
      }
      if (overrides?.context) {
        this.state.history = overrides.context;
      }
    } catch (e) {
      if (this.config.debug) console.error("prepareNextTurn hook error:", e);
    } finally {
      this.lastTurnAssistant = null;
      this.lastTurnToolResults = [];
      this.lastTurnNewMessages = [];
    }
  }

  /** Retrieve memories for current round if enabled */


  private async _buildContextWithContextBuilder(
    turns: ConversationTurn[],
  ): Promise<Context> {
    const systemPrompt = this.config.systemPrompt || this._extractSystemPromptFromTurns(turns);
    const result = this.contextBuilder!.build(
      systemPrompt || "",
      turns
    );
    const llmMessages = this.convertTurnsToMessages(turns);
    return {
      messages: llmMessages as any,
      systemPrompt,
      tools: this.tools as any,
      tokenCount: result.tokenCount,
    };
  }

  /** Build context via legacy path (no tokenCount) */
  private async _buildContextLegacy(
    turns: ConversationTurn[],
    signal?: AbortSignal,
  ): Promise<Context> {
    let processed = turns;
    if (this.config.transformContext) {
      processed = await this.config.transformContext(turns, signal);
    }

    const llmMessages = this.config.convertToLlm
      ? await this.config.convertToLlm(processed)
      : this.convertTurnsToMessages(processed);

    const systemPrompt = this.config.systemPrompt || this._extractSystemPromptFromTurns(processed);

    return {
      messages: llmMessages as any,
      systemPrompt,
      tools: this.tools as any,
    };
  }

  /** Extract system prompt from a turn array */
  private _extractSystemPromptFromTurns(turns: ConversationTurn[]): string {
    const systemTurn = turns.find((t) => t.role === "system");
    if (!systemTurn) return "";
    return systemTurn.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("");
  }

  /**
   * Run agent to completion (non-streaming).
   */
  async run(
    initialPrompt: string,
    steeringQueue: MessageQueue,
    followUpQueue: MessageQueue,
    signal?: AbortSignal,
    initialTurns: ConversationTurn[] = [],
  ): Promise<AgentRunResult> {
    const iterator = this.executeLoop(
      initialPrompt,
      steeringQueue,
      followUpQueue,
      false,
      signal,
      initialTurns,
    )[Symbol.asyncIterator]();

    while (true) {
      const { value, done } = await iterator.next();
      if (done) {
        return value;
      }
    }
  }

  /**
   * Stream agent execution with delta events.
   * Yields LLMStreamEvent during streaming and returns final AgentRunResult.
   */
  async *stream(
    initialPrompt: string,
    steeringQueue: MessageQueue,
    followUpQueue: MessageQueue,
    signal?: AbortSignal,
    initialTurns: ConversationTurn[] = [],
  ): AsyncGenerator<any, AgentRunResult> {
    const iterator = this.executeLoop(
      initialPrompt,
      steeringQueue,
      followUpQueue,
      true,
      signal,
      initialTurns,
    )[Symbol.asyncIterator]();

    while (true) {
      const { value, done } = await iterator.next();
      if (done) {
        return value;
      } else {
        yield value;
      }
    }
  }

  /**
   * Resume execution from the current state (without resetting).
   * Used for continuing after steering/follow-up messages have been queued.
   */
  public async resume(
    initialTurns: ConversationTurn[],
    steeringQueue: MessageQueue,
    followUpQueue: MessageQueue,
    signal?: AbortSignal,
  ): Promise<AgentRunResult> {
    const iterator = this.executeLoop(
      "",
      steeringQueue,
      followUpQueue,
      false,
      signal,
      initialTurns,
      false, // resetState = false
    )[Symbol.asyncIterator]();

    // Consume the generator to get the final result
    while (true) {
      const { value, done } = await iterator.next();
      if (done) {
        return value;
      }
    }
  }

  /**
   * Resume execution in STREAMING mode (keep state, no reset).
   *
   * resume() is the non-streaming twin: it consumes the generator and throws
   * the yields away, but it also passes isStreaming=false, which means the loop
   * calls llmComplete and emits only message:start / message:end. Any caller
   * that needs live thinking/text on screen has to come through here instead.
   */
  public async *resumeStream(
    initialTurns: ConversationTurn[],
    steeringQueue: MessageQueue,
    followUpQueue: MessageQueue,
    signal?: AbortSignal,
  ): AsyncGenerator<any, AgentRunResult> {
    const iterator = this.executeLoop(
      "",
      steeringQueue,
      followUpQueue,
      true, // isStreaming
      signal,
      initialTurns,
      false, // resetState = false
    )[Symbol.asyncIterator]();

    while (true) {
      const { value, done } = await iterator.next();
      if (done) {
        return value;
      }
      yield value;
    }
  }

  /**
   * Core execution loop used by both run and stream.
   * @param isStreaming - true for streaming, false for non-streaming
   */
  private _initializeExecution(
    initialPrompt: string,
    initialTurns: ConversationTurn[],
    resetState: boolean,
    signal?: AbortSignal,
  ): AbortSignal {
    this.abortController = new AbortController();
    const combinedSignal = signal
      ? this.combineSignals(signal, this.abortController.signal)
      : this.abortController.signal;

    // A new execution must never inherit a stale cancel flag: resume() (and any
    // non-streaming run) keeps the previous state, so an abort from an earlier
    // run used to leave isCancelled=true forever and every later prompt
    // silently did nothing. A fresh AbortController is created above, so the
    // loop condition is only cancelled by a signal belonging to THIS execution.
    this.state.isCancelled = false;

    if (resetState) {
      this.state = this.createInitialState();
    }
    // Support legacy: if initialTurns empty but initialPrompt provided, create a user turn
    if (initialTurns.length === 0 && initialPrompt) {
      initialTurns = [
        {
          role: "user",
          content: [{ type: "text", text: initialPrompt }],
          timestamp: Date.now(),
        },
      ];
    }
    if (initialTurns.length > 0) {
      this.state.history.push(...initialTurns);
    }
    // Set running state before emitting events
    this.state.isRunning = true;
    // Fire-and-forget user message events
    for (const turn of initialTurns) {
      if (turn.role === 'user') {
        this.emitter.emit({
          type: 'user_message',
          message: turn,
          timestamp: Date.now(),
          round: 0,
        } as any).catch(() => {});
      }
    }
    return combinedSignal;
  }

  private async *executeLoop(
    initialPrompt: string,
    steeringQueue: MessageQueue,
    followUpQueue: MessageQueue,
    isStreaming: boolean,
    signal?: AbortSignal,
    initialTurns: ConversationTurn[] = [],
    resetState: boolean = true,
  ): AsyncGenerator<any, AgentRunResult> {
    const combinedSignal = this._initializeExecution(initialPrompt, initialTurns, resetState, signal);

    const runStartTime = Date.now();
    const totalContextBuildingTime = 0;
    let totalLLMRequestTime = 0;
    let totalToolExecutionTime = 0;
    // No pendingTurns needed - steering messages directly pushed to history

    try {
      await this.emitter.emit({
        type: "agent:start",
        timestamp: Date.now(),
        round: 0,
        initialPrompt,
      } as any);

      const maxRounds = this.config.maxRounds;

      while (this.state.round < maxRounds && !this.state.isCancelled) {
        const roundStartTime = Date.now();
        this.state.round++;

        await this._runPreRoundHooks();
        let turnEnded = false;
        let finalResultCandidate: AgentRunResult | null = null;

        // Note: Streaming mode uses message:* events from LLM stream processing.
        // Non-streaming mode emits message:start/message:end below.

        // Get steering turns via hook (if provided) or drain queue and push directly to history
        const steeringTurns = await this._collectSteeringTurns(steeringQueue);
        if (steeringTurns.length > 0) {
          this.state.history.push(...steeringTurns);
          // Fire-and-forget user message events
          for (const turn of steeringTurns) {
            if (turn.role === 'user') {
              this.emitter.emit({
                type: 'user_message',
                message: turn,
                timestamp: Date.now(),
                round: this.state.round,
              } as any).catch(() => {});
            }
          }
        }

        // Declare tool changes before building LLM context
        const messagesWithToolChanges = this.declareToolChanges(
          { messages: this.state.history, tools: this.tools },
          this.state.history
        );

        // Build LLM context from current history (includes steering if any)
        const llmContext = await this.buildLlmContext(
          messagesWithToolChanges,
          combinedSignal,
        );
        // Record token count for this request
        if (llmContext.tokenCount !== undefined) {
          this.state.lastTokenCount = llmContext.tokenCount;
        }

        // LLM request timing
        const llmStartTime = await this._emitLlmRequest(llmContext);

        let llmRequestTime = 0;
        let response: LLMResponse | null = null;
        let finalMessage: any = null;
        // Set streaming flag in state

        if (isStreaming) {
          const streamOptions: any = {
            signal: combinedSignal,
            sessionId: this.config.sessionId,
            reasoning: this.config.reasoningLevel,
            thinkingBudget:
              this.config.thinkingBudgets?.[
                this.config.reasoningLevel ?? "off"
              ],
          };

          let partialMessage: any = null;
          let streamError: string | null = null;
          const MAX_STREAM_RETRIES = this.config.maxRetries ?? DEFAULT_MAX_RETRIES;
          let streamAttempt = 0;
          let totalRetryDelayMs = 0;

          // Retry transparently on transient provider failures that surface
          // BEFORE any content reached the caller (e.g. HTTP 429 with no body,
          // connection reset). Once the UI has seen deltas we must not
          // re-stream into the same message, so mid-stream failures keep the
          // previous behavior (surfaced as an error, agent run ends).
          for (;;) {
            let yieldedAny = false;
            try {
              // Fail fast when the provider circuit is open: don't even call
              // the provider. Thrown as a synthetic error so the shared
              // catch block handles marking/emitting uniformly.
              const cbKeyPre = this.circuitBreakerKeyProvider?.();
              if (cbKeyPre) {
                const pre = checkCircuitBreaker(cbKeyPre);
                if (!pre.allowed) {
                  const e: any = new Error(`Circuit breaker open: ${pre.reason ?? 'too many failures'}`);
                  e.isCircuitBreakerOpen = true;
                  throw e;
                }
              }
              const rawStream = await this.llmStream(llmContext, streamOptions);
              for await (const event of rawStream) {
                if (event?.type === "error" && !yieldedAny) {
                  const payload: any = event?.error;
                  const msg =
                    typeof payload === "string"
                      ? payload
                      : payload?.errorMessage ?? payload?.message ?? "Provider stream error";
                  const e: any = new Error(msg);
                  if (typeof payload?.status === "number") e.status = payload.status;
                  throw e;
                }
                yieldedAny = true;
                yield event;

              switch (event.type) {
                case "start":
                  partialMessage = event.partial;
                  await this.emitter.emit({
                    type: "message:start",
                    timestamp: Date.now(),
                    round: this.state.round,
                    message: { ...partialMessage },
                  } as any);
                  break;

                case "text_start":
                case "thinking_start":
                case "toolcall_start":
                  if (partialMessage) {
                    await this.emitter.emit({
                      type: "message:update",
                      timestamp: Date.now(),
                      round: this.state.round,
                      message: { ...partialMessage },
                    } as any);
                  }
                  break;

                case "text_delta":
                case "thinking_delta":
                case "toolcall_delta":
                  if (partialMessage) {
                    await this.emitter.emit({
                      type: "message:update",
                      timestamp: Date.now(),
                      round: this.state.round,
                      message: { ...partialMessage },
                      delta: event.delta,
                    } as any);
                  }
                  break;

                case "text_end":
                case "thinking_end":
                case "toolcall_end":
                  // no special handling
                  break;

                case "done":
                  finalMessage = event.message;
                  await this.emitter.emit({
                    type: "message:end",
                    timestamp: Date.now(),
                    round: this.state.round,
                    message: finalMessage,
                  } as any);
                  break;

                case "error":
                  streamError = event.error?.errorMessage || "Stream error";
                  this.state.isCancelled = true;
                  await this.emitter.emit({
                    type: "error",
                    timestamp: Date.now(),
                    round: this.state.round,
                    message: streamError,
                  } as any);
                  break;
              }
            }

            if (!finalMessage && !streamError) {
              streamError = "Stream ended without completion";
            }
            break; // completed normally — leave the retry loop
          } catch (err: any) {
            const aborted = this.state.isCancelled || (combinedSignal?.aborted ?? false);
            // Circuit breaker: count provider-side (retryable) failures and stop
            // retrying when the circuit is open. Non-retryable client errors
            // (e.g. 400) must NOT trip the breaker. Note: an open circuit is
            // only consulted after a failure — the first request after the
            // circuit opened still goes through (fail-fast would need a
            // pre-flight check; kept deliberately simple).
            const cbKey = this.circuitBreakerKeyProvider?.();
            const cbOpen = err?.isCircuitBreakerOpen === true;
            const retryable = !cbOpen && !aborted && isRetryableLLMError(err);
            if (cbKey && retryable) recordCircuitBreakerFailure(cbKey);
            const cbCheck = cbKey && retryable
              ? checkCircuitBreaker(cbKey)
              : { allowed: true as const, reason: undefined as string | undefined };
            const canRetry =
              !yieldedAny &&
              retryable &&
              streamAttempt < MAX_STREAM_RETRIES &&
              cbCheck.allowed;
            if (canRetry) {
              streamAttempt++;
              const delay = retryDelayFor(streamAttempt, err, {
                baseDelayMs: this.config.retryDelayMs ?? DEFAULT_BASE_DELAY_MS,
                maxDelayMs: this.config.maxRetryDelayMs ?? DEFAULT_MAX_DELAY_MS,
              });
              const requestId = generateRequestId();
              this.retryMetrics.onRetryStart?.({
                requestId,
                attempt: streamAttempt,
                maxAttempts: MAX_STREAM_RETRIES,
                delayMs: delay,
                errorMessage: String(err?.message ?? err),
              });
              await this.emitter.emit({
                type: "auto_retry_start",
                timestamp: Date.now(),
                round: this.state.round,
                attempt: streamAttempt,
                maxAttempts: MAX_STREAM_RETRIES,
                delayMs: delay,
                errorMessage: String(err?.message ?? err),
                requestId,
              } as any);
              totalRetryDelayMs += delay;
              await abortableSleep(delay, combinedSignal);
              partialMessage = null;
              continue;
            }
            // Mark error as having exhausted stream-level retries
            // to prevent double-retry at Session level
            streamError = withStreamRetryExhaustedMarker(
              !cbCheck.allowed
                ? `Circuit breaker open: ${cbCheck.reason ?? 'too many failures'}`
                : String(err?.message ?? err),
            );
            this.state.isCancelled = true;
            this.retryMetrics.onRetryExhausted?.({
              requestId: generateRequestId(),
              totalAttempts: streamAttempt + 1,
              totalDelayMs: totalRetryDelayMs,
              finalError: String(err?.message ?? err),
            });
            await this.emitter.emit({
              type: "error",
              timestamp: Date.now(),
              round: this.state.round,
              message: streamError,
              stack: err?.stack,
            } as any);
            break;
          }
          } // end of retry loop

          // Circuit breaker: record success (closes/half-closes the circuit)
          const cbKeyAfter = this.circuitBreakerKeyProvider?.();
          if (cbKeyAfter && !streamError) {
            recordCircuitBreakerSuccess(cbKeyAfter);
          }

          // Retry succeeded - emit success metrics
          if (streamAttempt > 0 && !streamError) {
            this.retryMetrics.onRetrySuccess?.({
              requestId: generateRequestId(),
              totalAttempts: streamAttempt + 1,
              totalDelayMs: totalRetryDelayMs,
            });
          }

          const llmEndTime = Date.now();
          llmRequestTime = llmEndTime - llmStartTime;
          totalLLMRequestTime += llmRequestTime;

          await this.emitter.emit({
            type: "llm:response",
            timestamp: Date.now(),
            round: this.state.round,
            tokensUsed: finalMessage?.usage?.totalTokens ?? 0,
            toolCallsCount:
              Array.isArray(finalMessage?.content)
                ? finalMessage.content.filter((c: any) => c.type === "toolCall").length
                : 0,
          } as any);

          if (streamError) {
            if (this.config.debug) {
              const runEndTime = Date.now();
              const totalRunTime = runEndTime - runStartTime;
              await this.emitter.emit({
                type: "debug:run:timing",
                timestamp: Date.now(),
                totalRunTime,
                totalContextBuildingTime,
                totalLLMRequestTime,
                totalToolExecutionTime,
              } as any);
            }
            const errorResult: AgentRunResult = {
              finalAnswer: "",
              totalRounds: this.state.round,
              totalToolCalls: this.state.totalToolCalls,
              totalTokens: this.state.totalTokens,
              toolResults: this.state.toolResults,
              success: false,
              stopReason: "error",
              error: streamError,
              finalState: { ...this.state },
            };
            await this.emitter.emit({
              type: "agent:end",
              timestamp: Date.now(),
              round: this.state.round,
              result: errorResult,
            } as any);
            return errorResult;
          }

          if (!finalMessage) {
            const err = "No final message from LLM";
            if (this.config.debug) {
              const runEndTime = Date.now();
              const totalRunTime = runEndTime - runStartTime;
              await this.emitter.emit({
                type: "debug:run:timing",
                timestamp: Date.now(),
                totalRunTime,
                totalContextBuildingTime,
                totalLLMRequestTime,
                totalToolExecutionTime,
              } as any);
            }
            const errorResult: AgentRunResult = {
              finalAnswer: "",
              totalRounds: this.state.round,
              totalToolCalls: this.state.totalToolCalls,
              totalTokens: this.state.totalTokens,
              toolResults: this.state.toolResults,
              success: false,
              stopReason: "error",
              error: err,
              finalState: { ...this.state },
            };
            await this.emitter.emit({
              type: "agent:end",
              timestamp: Date.now(),
              round: this.state.round,
              result: errorResult,
            } as any);
            return errorResult;
          }

          if (finalMessage?.usage?.totalTokens) {
            this.state.lastActualTokens = finalMessage.usage.totalTokens;
          }
          this._finalizeAssistantTurn(finalMessage)
        } else {
          const llmResponse = await this.llmComplete(llmContext, {
            signal: combinedSignal,
            sessionId: this.config.sessionId,
            reasoning: this.config.reasoningLevel,
            thinkingBudget:
              this.config.thinkingBudgets?.[
                this.config.reasoningLevel ?? "off"
              ],
          });
          response = llmResponse as any;
          const llmEndTime = Date.now();
          llmRequestTime = llmEndTime - llmStartTime;
          totalLLMRequestTime += llmRequestTime;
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
            tokensUsed: response!.usage?.totalTokens ?? 0,
            toolCallsCount: response!.toolCalls?.length ?? 0,
          } as any);

          const assistantTurn = this._finalizeAssistantTurn(response!);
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
        }

        // Clear streaming flag after response
        // Determine tool calls and response for strategy
        let toolCalls: ToolCallData[] = [];

        if (isStreaming) {
          // finalMessage is guaranteed to be set at this point (errors handled above)
          toolCalls = (finalMessage.content || []).filter(
            (c: any) => c.type === "toolCall",
          ) as ToolCallData[];
        } else {
          // Non-streaming: toolCalls are extracted by _llmComplete
          toolCalls = response!.toolCalls || [];
        }

        if (toolCalls.length > 0) {
          const result = await this._processTurnWithTools(
            toolCalls,
            isStreaming,
            finalMessage,
            response,
            combinedSignal,
            followUpQueue,
            roundStartTime,
          );
          totalToolExecutionTime += result.toolExecutionTime || 0;
          if (result.finalResult) {
            turnEnded = true;
            finalResultCandidate = result.finalResult;
          }
        } else {
          const result = await this._processTurnWithoutTools(
            isStreaming,
            finalMessage,
            response,
            followUpQueue,
          );
          if (result.finalResult) {
            turnEnded = true;
            finalResultCandidate = result.finalResult;
          }
        }

        if (turnEnded) {
          // Follow-up đã được xử lý ở trên; chỉ cần return kết quả nếu có
          if (finalResultCandidate) {
            if (this.config.debug) {
              const runEndTime = Date.now();
              const totalRunTime = runEndTime - roundStartTime;
              await this.emitter.emit({
                type: "debug:run:timing",
                timestamp: Date.now(),
                totalRunTime,
                totalContextBuildingTime,
                totalLLMRequestTime,
                totalToolExecutionTime,
              } as any);
            }
            // Debug: log termination reason
            if (this.config.debug) {
              console.info(`[AgentLoop] Terminated after ${this.state.round} rounds. stopReason=${finalResultCandidate.stopReason} success=${finalResultCandidate.success} totalToolCalls=${this.state.totalToolCalls} totalTokens=${this.state.totalTokens}`);
            }
            await this.emitter.emit({
              type: "agent:end",
              timestamp: Date.now(),
              round: this.state.round,
              result: finalResultCandidate,
            } as any);
            return finalResultCandidate;
          } else {
            // Không có finalResultCandidate, thoát vòng lặp
            break;
          }
        }
      } // while

      // Exited while: either max rounds or cancelled
      let finalResult: AgentRunResult;
      if (this.state.isCancelled) {
        finalResult = this.createAbortedResult();
      } else {
        finalResult = {
          finalAnswer: "Max rounds reached without final answer",
          totalRounds: this.state.round,
          totalToolCalls: this.state.totalToolCalls,
          totalTokens: this.state.totalTokens,
          toolResults: this.state.toolResults,
          success: false,
          stopReason: "max_rounds",
          error: "Max rounds reached",
          finalState: { ...this.state },
        };
      }

      // Emit run timing if debug mode is enabled
      if (this.config.debug) {
        const runEndTime = Date.now();
        const totalRunTime = runEndTime - runStartTime;
        await this.emitter.emit({
          type: "debug:run:timing",
          timestamp: Date.now(),
          totalRunTime,
          totalContextBuildingTime,
          totalLLMRequestTime,
          totalToolExecutionTime,
        } as any);
      }

      await this.emitter.emit({
        type: "agent:end",
        timestamp: Date.now(),
        round: this.state.round,
        result: finalResult,
      } as any);

      return finalResult;
    } catch (error: any) {
      await this.emitter.emit({
        type: "error",
        timestamp: Date.now(),
        round: this.state.round,
        message: error.message || String(error),
        stack: error.stack,
      } as any);
      const errorResult: AgentRunResult = {
        finalAnswer: "",
        totalRounds: this.state.round,
        totalToolCalls: this.state.totalToolCalls,
        totalTokens: this.state.totalTokens,
        toolResults: this.state.toolResults,
        success: false,
        stopReason: "error",
        error: error.message || String(error),
        finalState: { ...this.state },
      };
      if (this.config.debug) {
        const runEndTime = Date.now();
        const totalRunTime = runEndTime - runStartTime;
        await this.emitter.emit({
          type: "debug:run:timing",
          timestamp: Date.now(),
          totalRunTime,
          totalContextBuildingTime,
          totalLLMRequestTime,
          totalToolExecutionTime,
        } as any);
      }
      // Debug: log termination reason (error)
      if (this.config.debug) {
        console.info(`[AgentLoop] Terminated with error after ${this.state.round} rounds. error=${errorResult.error} totalToolCalls=${this.state.totalToolCalls} totalTokens=${this.state.totalTokens}`);
      }
      await this.emitter.emit({
        type: "agent:end",
        timestamp: Date.now(),
        round: this.state.round,
        result: errorResult,
      } as any);
      return errorResult;
    } finally {
      this.state.isRunning = false;
      if (isStreaming) {
        this.state.isCancelled = false;
      }
    }
  }

  private drainQueue(queue: MessageQueue): ConversationTurn[] {
    return queue.drainAll();
  }

  private async _collectSteeringTurns(
    steeringQueue: MessageQueue,
  ): Promise<ConversationTurn[]> {
    if (this.config.getSteeringMessages) {
      try {
        return await this.config.getSteeringMessages();
      } catch (e) {
        if (this.config.debug)
          console.error("getSteeringMessages hook error:", e);
        return [];
      }
    } else if (steeringQueue.hasPending) {
      return this.drainQueue(steeringQueue);
    }
    return [];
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
  private _buildAssistantContent(response: any): ContentBlock[] {
    const contentBlocks: ContentBlock[] = [];
    const rawContent = response?.content;

    if (Array.isArray(rawContent)) {
      for (const block of rawContent) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text') {
          const text = typeof block.text === 'string' ? block.text : String(block.text ?? '');
          if (text.length > 0) contentBlocks.push({ type: 'text', text });
        } else if (block.type === 'thinking') {
          const thinking = typeof block.thinking === 'string' ? block.thinking : String(block.thinking ?? '');
          if (thinking.length > 0) contentBlocks.push({ type: 'thinking', thinking });
        } else if (block.type === 'toolCall') {
          if (!block.id || !block.name) continue;
          contentBlocks.push({
            type: 'toolCall',
            id: block.id,
            name: block.name,
            arguments: block.arguments ?? {},
          });
        }
        // image blocks are not valid in assistant turns
      }
    } else if (typeof rawContent === 'string' && rawContent.length > 0) {
      contentBlocks.push({ type: 'text', text: rawContent });
    } else if (rawContent !== undefined && rawContent !== null && typeof rawContent !== 'string') {
      // Defensive: unknown non-string content (numbers, objects) → text
      contentBlocks.push({ type: 'text', text: String(rawContent) });
    }

    const toolCalls = response?.toolCalls;
    if (Array.isArray(toolCalls)) {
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
    return contentBlocks;
  }

  private createAssistantTurn(response: any): ConversationTurn {
    return {
      id: randomUUID(),
      role: "assistant",
      content: this._buildAssistantContent(response),
      timestamp: Date.now(),
      stopReason: response.stopReason,
      errorMessage: response.errorMessage,
      usage: response.usage,
    };
  }

  private _buildToolContent(result: ToolResult): (TextBlock | ImageBlock)[] {
    const isError = "error" in result;
    if (isError) {
      return [{ type: "text", text: (result).error }];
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

  private createToolTurn(result: ToolResult): ToolTurn {
    const isError = "error" in result;
    return {
      role: "tool",
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      content: this._buildToolContent(result),
      isError,
      details: (result as any).metadata?.details,
      timestamp: Date.now(),
    };
  }

  private createAbortedResult(): AgentRunResult {
    return {
      finalAnswer: "",
      totalRounds: this.state.round,
      totalToolCalls: this.state.totalToolCalls,
      totalTokens: this.state.totalTokens,
      toolResults: this.state.toolResults,
      success: false,
      stopReason: "aborted",
      error: "Cancelled by user",
      finalState: { ...this.state },
    };
  }

  private combineSignals(...signals: (AbortSignal | undefined)[]): AbortSignal {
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

  /** Get accumulated session metrics */
  public async getMetrics(): Promise<SessionMetrics> {
    return this.metrics;
  }

  /** Record a successful compaction and tokens saved */
  public recordCompaction(tokensSaved: number): void {
    this.metrics.compactions++;
    this.metrics.compactionTokensSaved += tokensSaved;
  }

  private getResultText(result: ToolResult): string { // eslint-disable-line no-unused-private-class-members
    if ("error" in result) return result.error;
    const successful = result;
    if (typeof successful.content === "string") return successful.content;
    return successful.content
      .filter((b) => b.type === "text")
      .map((b) => (b).text)
      .join("\n");
  }

  /**
   * Collect follow-up turns from queue (can be extended with config hook)
   */

  /**
   * Convert turns to plain text for currentPrompt
   */
  private turnsToText(turns: ConversationTurn[]): string { // eslint-disable-line no-unused-private-class-members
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



  private _allToolsTerminate(toolResults: ToolResult[]): boolean {
    return toolResults.length > 0 && toolResults.every((r: any) => r.terminate === true);
  }

  /** 
   * Declare tool loadout changes to the model.
   * Compares context.tools (runtime executable tools) vs system messages (what model sees)
   * Injects/updates system message with toolsAdded/toolsRemoved before each LLM request
   */
  private declareToolChanges(context: AgentContext, pendingMessages: ConversationTurn[]): ConversationTurn[] {
    let systemIndex = -1;
    for (let i = pendingMessages.length - 1; i >= 0; i--) {
      if (pendingMessages[i].role === "system") {
        systemIndex = i;
        break;
      }
    }

    const pending = pendingMessages[systemIndex] as SystemTurn | undefined;

    // Get current tools from transcript
    const baseline = pending
      ? pendingMessages.map((message, index) =>
          index === systemIndex ? this.withToolChanges(pending, { toolsAdded: [], toolsRemoved: [] }) : message
        )
      : pendingMessages;

    // Compute tool changes between runtime tools and transcript
    const currentTools = getCurrentTools([...context.messages, ...baseline]);
    const runtimeTools = Array.isArray(this.tools) ? this.tools.map((tool) => toToolDeclaration(tool as any)) : []
    const changes = getToolStateChanges(currentTools, runtimeTools);
    const unchanged = changes.toolsAdded.length === 0 && changes.toolsRemoved.length === 0;

    if (pending) {
      // Keep the caller's message object when it already declares no tool changes
      if (unchanged && !pending.toolsAdded?.length && !pending.toolsRemoved?.length) {
        return pendingMessages;
      }
      return baseline.map((message, index) =>
        index === systemIndex ? this.withToolChanges(pending, changes) : message
      );
    }
    if (unchanged) return pendingMessages;

    // Create new system message with tool changes
    const update = this.withToolChanges(
      { role: "system", content: [], timestamp: Date.now() },
      changes
    );
    const insertIndex = pendingMessages.findIndex((m) => m.role !== "system");
    const index = insertIndex === -1 ? pendingMessages.length : insertIndex;
    return [...pendingMessages.slice(0, index), update, ...pendingMessages.slice(index)];
  }

  /** 
   * Copy a system message with its tool fields replaced by changes.
   */
  /**
   * Copy a system message with its tool fields replaced by `changes`.
   * List rỗng = field bị bỏ (strip). Trước đây tham số `changes` bị bỏ qua và
   * field lấy lại từ `message` ⇒ `declareToolChanges()` tính ra toolsAdded/
   * toolsRemoved nhưng KHÔNG bao giờ apply được (tool thêm lúc runtime không
   * tới model).
   */
  private withToolChanges(message: SystemTurn, changes: { toolsAdded?: any[]; toolsRemoved?: any[] }): SystemTurn {
    const { toolsAdded: _prevAdded, toolsRemoved: _prevRemoved, ...rest } = message;
    return {
      ...rest,
      ...((changes.toolsAdded?.length ?? 0) > 0 ? { toolsAdded: changes.toolsAdded } : {}),
      ...((changes.toolsRemoved?.length ?? 0) > 0 ? { toolsRemoved: changes.toolsRemoved } : {}),
    };
  }

  /** 
   * Fail all tool calls from an assistant message that was truncated by the
   * output token limit. Streamed tool-call arguments are finalized with a
   * best-effort JSON salvage parser, so a truncated message can yield tool calls
   * whose arguments parse and validate but are silently incomplete. None of them
   * are safe to execute; report each as an error so the model can re-issue them.
   */
  private async failToolCallsFromTruncatedMessage(
    toolCalls: any[],
    emit: (event: any) => Promise<void>,
    stopReason: "length" | "error" | "aborted" = "length",
  ): Promise<{ messages: any[]; terminate: boolean }> {
    const messages: any[] = [];
    // Surface the failure reason itself as well as the per-tool failure, so a run
    // that only does this never ends without an explanation on screen.
    const summary =
      stopReason === "length"
        ? `[ERROR] Agent Turn - model hit the output token limit while reasoning - ` +
          `lower the thinking level (/thinking) or split the request into smaller steps`
        : stopReason === "error"
          ? `[ERROR] Agent Turn - provider errored while streaming the response - the tool call(s) below were NOT executed because their arguments may be incomplete. Retry, or check provider status if it persists.`
          : `[ERROR] Agent Turn - the request was aborted while streaming the response - the tool call(s) below were NOT executed.`;
    await emit({
      type: "error",
      timestamp: Date.now(),
      message: summary,
    });
    const detail =
      stopReason === "length"
        ? "the response hit the output token limit, so its arguments may be truncated"
        : stopReason === "error"
          ? "the response ended with a provider error, so its arguments may be incomplete"
          : "the response was aborted, so its arguments may be incomplete";
    for (const toolCall of toolCalls) {
      await emit({
        type: "tool_execution_start",
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        args: toolCall.arguments,
      });
      const finalized = {
        toolCall,
        result: {
          content: [{ type: "text", text: `Tool call "${toolCall.name}" was not executed: ${detail}. Re-issue the tool call with complete arguments.` }],
          isError: true,
        },
        isError: true,
      };
      await this.emitToolExecutionEnd(finalized, emit);
      const toolResultMessage = this.createToolResultMessage(finalized);
      await this.emitToolResultMessage(toolResultMessage, emit);
      messages.push(toolResultMessage);
    }
    return { messages, terminate: false };
  }

  private async emitToolExecutionEnd(
    finalized: any,
    emit: (event: any) => Promise<void>
  ): Promise<void> {
    await emit({
      type: "tool_execution_end",
      toolCallId: finalized.toolCall.id,
      toolName: finalized.toolCall.name,
      result: finalized.result,
      isError: finalized.isError,
      durationMs: finalized.durationMs,
    });
  }

  private createToolResultMessage(finalized: any): any {
    return {
      role: "toolResult",
      toolCallId: finalized.toolCall.id,
      toolName: finalized.toolCall.name,
      content: finalized.result.content ?? [],
      details: finalized.result.details,
      usage: finalized.result.usage,
      isError: finalized.isError,
      durationMs: finalized.durationMs,
      timestamp: Date.now(),
    };
  }

  private async emitToolResultMessage(
    toolResultMessage: any,
    emit: (event: any) => Promise<void>
  ): Promise<void> {
    await emit({ type: "message_start", message: toolResultMessage });
    await emit({ type: "message_end", message: toolResultMessage });
  }

  private async _emitDebugRoundTiming(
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

  private _createTerminatedResult(
    toolExecutionTime: number,
  ): { needNextTurn: false; finalResult: AgentRunResult; toolExecutionTime: number } {
    return {
      needNextTurn: false,
      finalResult: {
        finalAnswer: "",
        totalRounds: this.state.round,
        totalToolCalls: this.state.totalToolCalls,
        totalTokens: this.state.totalTokens,
        toolResults: this.state.toolResults,
        success: true,
        stopReason: "stop",
        error: undefined,
        finalState: { ...this.state },
      },
      toolExecutionTime,
    };
  }

  private async _handleFollowUpAfterTools(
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

  private async _emitLlmRequest(llmContext: Context): Promise<number> {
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

  private _finalizeAssistantTurn(message: any): AssistantTurn {
    const assistantTurn = this.createAssistantTurn(message);
    this.state.history.push(assistantTurn);
    this.lastTurnAssistant = assistantTurn as AssistantTurn;
    this.lastTurnNewMessages = [assistantTurn];
    this.lastTurnToolResults = [];
    this._enforceHistoryLimits();
    return assistantTurn as AssistantTurn;
  }

  private _enforceHistoryLimits(): void {
    // Count tool turns
    const toolTurns = this.state.history.filter(t => t.role === 'tool');
    if (toolTurns.length > this.MAX_TOOL_TURNS) {
      const excess = toolTurns.length - this.MAX_TOOL_TURNS;
      // Remove oldest tool turns
      const toRemove = new Set<number>();
      let removed = 0;
      for (let i = 0; i < this.state.history.length && removed < excess; i++) {
        if (this.state.history[i].role === 'tool') {
          toRemove.add(i);
          removed++;
        }
      }
      this.state.history = this.state.history.filter((_, idx) => !toRemove.has(idx));
      this.metrics.historyEvictions += removed;
      if (this.config.debug) {
        console.warn(`[AgentLoop] History limit: removed ${removed} old tool turns (kept ${this.MAX_TOOL_TURNS})`);
      }
    }
  }

  private _enforceToolResultsLimit(): void {
    if (this.state.toolResults.length > this.MAX_TOOL_RESULTS) {
      const excess = this.state.toolResults.length - this.MAX_TOOL_RESULTS;
      this.state.toolResults = this.state.toolResults.slice(excess);
      this.metrics.toolResultsEvictions += excess;
      if (this.config.debug) {
        console.warn(`[AgentLoop] toolResults limit: removed ${excess} old results (kept ${this.MAX_TOOL_RESULTS})`);
      }
    }
  }

  private async _processTurnWithTools(
    toolCalls: ToolCallData[],
    isStreaming: boolean,
    finalMessage: any,
    response: LLMResponse | null,
    combinedSignal: AbortSignal,
    followUpQueue: MessageQueue,
    roundStartTime: number,
  ): Promise<{ needNextTurn: boolean; finalResult?: AgentRunResult; toolExecutionTime: number }> {
    // Fail tool calls when the response did not finish normally. A provider
    // error mid-stream leaves salvaged/partial toolcall deltas behind
    // (openai-compatible parses partial JSON incrementally); executing them
    // runs half-formed commands (e.g. a bash command cut mid-string).
    // "error"/"aborted" reach here through the non-streaming path
    // (agent.resume(), session-level retry).
    const stopReason = isStreaming ? finalMessage?.stopReason : response?.stopReason;
    const guardedStopReason = isGuardedStopReason(stopReason) ? stopReason : undefined;
    if (guardedStopReason !== undefined && toolCalls.length > 0) {
      const result = await this.failToolCallsFromTruncatedMessage(
        toolCalls,
        this.emitter.emit.bind(this.emitter),
        guardedStopReason,
      );
      // Add failed tool results to state
      for (const msg of result.messages) {
        this.state.history.push(msg);
      }
      await this._emitDebugRoundTiming(0, 0, isStreaming);
      return { needNextTurn: true, toolExecutionTime: 0 };
    }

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

    const followUpResult = await this._handleFollowUpAfterTools(followUpQueue, toolExecutionTime);
    if (followUpResult.handled) {
      return { needNextTurn: followUpResult.needNextTurn, toolExecutionTime: followUpResult.toolExecutionTime };
    }

    if (this._allToolsTerminate(toolResults)) {
      return this._createTerminatedResult(toolExecutionTime);
    }

    return { needNextTurn: true, toolExecutionTime };
  }

  private async _processTurnWithoutTools(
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

    let finalAnswer: string;
    let stopReason: StopReason | undefined;
    let errorMessage: string | undefined;

    if (isStreaming) {
      const contentBlocks = finalMessage.content || [];
      finalAnswer = Array.isArray(contentBlocks)
        ? contentBlocks.filter((c: any) => c.type === "text").map((c: any) => c.text).join("")
        : String(contentBlocks);
      stopReason = finalMessage.stopReason;
      errorMessage = finalMessage.errorMessage;
    } else {
      const rawContent = (response!.content as any) ?? '';
      if (typeof rawContent === 'string') {
        finalAnswer = rawContent;
      } else if (Array.isArray(rawContent)) {
        finalAnswer = rawContent
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text)
          .join('');
      } else {
        finalAnswer = String(rawContent);
      }
      stopReason = response!.stopReason;
      errorMessage = response!.errorMessage;
    }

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
      typeof errorMessage === "string" &&
      errorMessage.includes("Stream ended without a finish_reason");

    const canContinue =
      (truncated || streamCutEarly) && this.truncationContinuations < this.MAX_TRUNCATION_CONTINUATIONS;
    if (canContinue) {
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
      return { needNextTurn: true };
    }
    if (!truncated && !streamCutEarly) {
      this.truncationContinuations = 0;
    }
    const streamEndedEarly = truncated || streamCutEarly;
    const truncationError = streamEndedEarly
      ? `[ERROR] Agent Turn - model output was cut off before finishing. ` +
        (streamCutEarly
          ? "The provider closed the stream without a finish_reason. Retry, or check provider status if it persists."
          : "lower the thinking level (/thinking) or split the request into smaller steps.")
      : undefined;

    if (streamEndedEarly) {
      await this.emitter.emit({
        type: "error",
        timestamp: Date.now(),
        round: this.state.round,
        message: truncationError,
      } as any);
    }

    return {
      needNextTurn: false,
      finalResult: {
        finalAnswer,
        totalRounds: this.state.round,
        totalToolCalls: this.state.totalToolCalls,
        totalTokens: this.state.totalTokens,
        toolResults: this.state.toolResults,
        success: !streamEndedEarly,
        stopReason: stopReason || "stop",
        error: truncated ? truncationError : errorMessage,
        finalState: { ...this.state },
      },
      toolExecutionTime: 0,
    };
  }
}
