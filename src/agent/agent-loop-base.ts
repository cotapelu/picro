// SPDX-License-Identifier: Apache-2.0

/**
 * AgentLoop: core loop execution.
 * Different from pi-agent-legacy: class-based, simpler flow.
 */
// Iteration 129: file đã <500 dòng sau khi tách AgentLoopStreamPart +
// AgentLoopCorePart + helpers + stream-support — max-lines/complexity/
// no-unused-vars đã bỏ khỏi disable. Chỉ giữ no-explicit-any (legacy message
// shapes — debt có sẵn, tracked trong AUDIT/TODO).
/* eslint-disable @typescript-eslint/no-explicit-any */

import { ConversationTurn, AgentConfig, AgentRunResult, LLMResponse, ToolCallData, LoopStrategy, AgentTool } from "./types.js";
import { type Context } from "../llm/index.js";
import { EventEmitter } from "../events/event-emitter.js";
import { ToolExecutor } from "./tool-executor.js";
import { ContextBuilder } from "./context-manager.js";
import { MessageQueue } from "./message-queue.js";
// Iteration 129 hierarchy: AgentLoopBase extends AgentLoopStreamPart (streaming
// machinery + turn processing + termination handlers) extends AgentLoopCorePart
// (state/lifecycle/events/queues/metrics/context/no-tools cluster).
import { AgentLoopStreamPart } from "./agent-loop-stream-part.js";
// Iteration 129: pure helpers + shared types in agent-loop-helpers.ts /
// agent-loop-stream-support.ts (behavior-preserving; class delegates).
import {
  initializeExecution,
  type StreamRunOutcome,
  type RunTimings,
} from "./agent-loop-stream-support.js";
import {
  allToolsTerminate,
  declareToolChanges as pureDeclareToolChanges,
  extractToolCalls,
  createRunTimings,
  buildRunResultFromState,
} from "./agent-loop-helpers.js";

/**
 * Manages the agent execution loop.
 * Separated from Agent class for cleaner architecture.
 */

// Iteration 129 hierarchy: AgentLoopBase extends AgentLoopStreamPart extends
// AgentLoopCorePart. Instance members nằm trên instance → test white-box
// `as any` không vỡ (pattern iter 128). Constructor + entries + round
// orchestration nằm ở đây.
export class AgentLoopBase extends AgentLoopStreamPart {
  constructor(
    config: AgentConfig,
    emitter: EventEmitter,
    toolExecutor: ToolExecutor,
    contextBuilder: ContextBuilder | null,
    _strategy: LoopStrategy,
    llmComplete: (context: Context, options?: any) => Promise<LLMResponse>,
    llmStream: (context: Context, options?: any) => Promise<AsyncIterable<any>>,
    tools: AgentTool[] = [],
  ) {
    // Khởi tạo toàn bộ instance field có initializer của 2 part (abortController/
    // followUpManager/metrics/...) trước khi body này chạy (TS17009).
    super();
    this.config = config;
    this.emitter = emitter;
    this.toolExecutor = toolExecutor;
    this.contextBuilder = contextBuilder;
    this.tools = tools;
    this.llmComplete = llmComplete;
    this.llmStream = llmStream;
    this.state = this.createInitialState();
  }

  /** Retrieve memories for current round if enabled */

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
    return this._drainRunToResult(
      this.executeLoop(initialPrompt, steeringQueue, followUpQueue, false, signal, initialTurns)[Symbol.asyncIterator](),
    );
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
    return yield* this._yieldRunThrough(
      this.executeLoop(initialPrompt, steeringQueue, followUpQueue, true, signal, initialTurns)[Symbol.asyncIterator](),
    );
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
    // resetState = false: giữ history, tiếp tục từ trạng thái hiện tại
    return this._drainRunToResult(
      this.executeLoop("", steeringQueue, followUpQueue, false, signal, initialTurns, false)[Symbol.asyncIterator](),
    );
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
    return yield* this._yieldRunThrough(
      this.executeLoop("", steeringQueue, followUpQueue, true, signal, initialTurns, false)[Symbol.asyncIterator](),
    );
  }

  /** Consume run generator tới final result (run/resume dùng chung). */
  private async _drainRunToResult(iterator: AsyncIterator<any, AgentRunResult>): Promise<AgentRunResult> {
    while (true) {
      const { value, done } = await iterator.next();
      if (done) {
        return value;
      }
    }
  }

  /** Yield events của run generator + trả final result (stream/resumeStream dùng chung). */
  private async *_yieldRunThrough(iterator: AsyncIterator<any, AgentRunResult>): AsyncGenerator<any, AgentRunResult> {
    while (true) {
      const { value, done } = await iterator.next();
      if (done) {
        return value;
      }
      yield value;
    }
  }

  /**
   * Iteration 129: init body nằm ở agent-loop-stream-support.ts
   * (initializeExecution — deps/state protocol tường minh); đây chỉ là glue
   * gán lại abortController/state (function không replace field instance được).
   */
  private _setupExecution(
    initialPrompt: string,
    initialTurns: ConversationTurn[],
    resetState: boolean,
    signal?: AbortSignal,
  ): AbortSignal {
    const init = initializeExecution({
      initialPrompt,
      initialTurns,
      resetState,
      signal,
      state: this.state,
      emitter: this.emitter,
      createInitialState: () => this.createInitialState(),
    });
    this.abortController = init.abortController;
    this.state = init.state;
    return init.combinedSignal;
  }

  private async _prepareRound(
    steeringQueue: MessageQueue,
    combinedSignal: AbortSignal,
  ): Promise<{ llmContext: Context; llmStartTime: number }> {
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
          } as any).catch(() => { /* fire-and-forget: lỗi phát sự kiện UI không được làm gián đoạn vòng lặp agent */ });
        }
      }
    }

    // Declare tool changes before building LLM context
    const messagesWithToolChanges = pureDeclareToolChanges(
      { messages: this.state.history, tools: this.tools },
      this.state.history,
      this.tools,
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

    return { llmContext, llmStartTime };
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
    const combinedSignal = this._setupExecution(initialPrompt, initialTurns, resetState, signal);

    const timings = createRunTimings();

    try {
      await this._emitAgentStart(initialPrompt);

      const maxRounds = this.config.maxRounds;

      while (this.state.round < maxRounds && !this.state.isCancelled) {
        const roundOutcome = yield* this._executeRound(
          steeringQueue, followUpQueue, isStreaming, combinedSignal, timings,
        );
        if (roundOutcome.ended) {
          return roundOutcome.result;
        }
      } // while

      // Exited while: either max rounds or cancelled
      const finalResult = this.state.isCancelled
        ? buildRunResultFromState(this.state, { finalAnswer: "", success: false, stopReason: "aborted", error: "Cancelled by user" })
        : buildRunResultFromState(this.state, { finalAnswer: "Max rounds reached without final answer", success: false, stopReason: "max_rounds", error: "Max rounds reached" });

      await this._emitDebugRunTiming(timings);
      await this._emitAgentEndResult(finalResult);

      return finalResult;
    } catch (error: any) {
      return this._failRunFromError(error, timings);
    } finally {
      this.state.isRunning = false;
      if (isStreaming) {
        this.state.isCancelled = false;
      }
    }
  }

  /**
   * Một vòng round: pre-hooks → prepare context → LLM (stream/non-stream) →
   * process turns. Trả {ended:true, result} khi vòng lặp phải dừng ngay.
   */
  private async *_executeRound(
    steeringQueue: MessageQueue,
    followUpQueue: MessageQueue,
    isStreaming: boolean,
    combinedSignal: AbortSignal,
    timings: RunTimings,
  ): AsyncGenerator<any, { ended: true; result: AgentRunResult } | { ended: false }, any> {
    const roundStartTime = Date.now();
    this.state.round++;

    await this._runPreRoundHooks();

    const { llmContext, llmStartTime } = await this._prepareRound(steeringQueue, combinedSignal);
    let response: LLMResponse | null = null;
    let finalMessage: any = null;

    // Streaming: message:* events from LLM stream; non-stream: emit trong handler.
    if (isStreaming) {
      const streamResult = yield* this._runStreamingRound(
        llmContext, llmStartTime, combinedSignal, timings,
      );
      if (!streamResult.ok) {
        return { ended: true, result: streamResult.result };
      }
      finalMessage = streamResult.finalMessage;
    } else {
      response = await this._handleNonStreamingResponse(
        llmContext, llmStartTime, combinedSignal, timings,
      );
    }

    // Determine tool calls and response for strategy
    const turnResult = await this._processRoundTurns(
      isStreaming,
      finalMessage,
      response,
      combinedSignal,
      followUpQueue,
      roundStartTime,
    );
    timings.totalToolExecutionTime += turnResult.toolExecutionTime;

    // Follow-up đã được xử lý ở trên; turn kết thúc có final result thì return.
    if (turnResult.turnEnded && turnResult.finalResult) {
      const finalResult = await this._handleTurnEnded(turnResult.finalResult, roundStartTime, timings);
      return { ended: true, result: finalResult };
    }
    return { ended: false };
  }

  /**
   * Một vòng LLM streaming: retry loop (yield events) → metrics retry →
   * llm:response → check lỗi/finalMessage → finalize turn.
   * Trả {ok:false} khi stream lỗi hoặc không có final message (caller return errorResult).
   */
  private async *_runStreamingRound(
    llmContext: Context,
    llmStartTime: number,
    combinedSignal: AbortSignal | undefined,
    timings: RunTimings,
  ): AsyncGenerator<any, { ok: true; finalMessage: any } | { ok: false; result: AgentRunResult }, any> {
    const streamOptions = this._buildLlmCallOptions(combinedSignal);
    const outcome: StreamRunOutcome = {
      finalMessage: null,
      streamingMessage: null,
      streamError: null,
      streamAttempts: 0,
      totalRetryDelayMs: 0,
    };

    for await (const event of this._runStreamRetryLoop(llmContext, streamOptions, combinedSignal, outcome)) {
      yield event;
    }

    this._emitStreamRetrySuccessMetrics(outcome);

    timings.totalLLMRequestTime += Date.now() - llmStartTime;

    await this.emitter.emit({
      type: "llm:response",
      timestamp: Date.now(),
      round: this.state.round,
      tokensUsed: outcome.finalMessage?.usage?.totalTokens ?? 0,
      toolCallsCount:
        Array.isArray(outcome.finalMessage?.content)
          ? outcome.finalMessage.content.filter((c: any) => c.type === "toolCall").length
          : 0,
    } as any);

    const failure = await this._failStreamingRoundIfIncomplete(outcome, timings);
    if (failure) {
      return { ok: false, result: failure };
    }

    if (outcome.finalMessage?.usage?.totalTokens) {
      this.state.lastActualTokens = outcome.finalMessage.usage.totalTokens;
    }
    this._finalizeAssistantTurn(outcome.finalMessage);
    return { ok: true, finalMessage: outcome.finalMessage };
  }

  private async _processRoundTurns(
    isStreaming: boolean,
    finalMessage: any,
    response: LLMResponse | null,
    combinedSignal: AbortSignal,
    followUpQueue: MessageQueue,
    roundStartTime: number,
  ): Promise<{ turnEnded: boolean; finalResult?: AgentRunResult; toolExecutionTime: number }> {
    const toolCalls = extractToolCalls(isStreaming, finalMessage, response);

    let turnEnded = false;
    let finalResult: AgentRunResult | undefined;
    let toolExecutionTime = 0;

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
      toolExecutionTime += result.toolExecutionTime || 0;
      if (result.finalResult) {
        turnEnded = true;
        finalResult = result.finalResult;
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
        finalResult = result.finalResult;
      }
    }

    return { turnEnded, finalResult, toolExecutionTime };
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
    if (await this._failTruncatedToolCallsIfAny(toolCalls, isStreaming, finalMessage, response)) {
      return { needNextTurn: true, toolExecutionTime: 0 };
    }

    const { toolResults, toolExecutionTime } = await this._executeTools(
      toolCalls,
      combinedSignal,
      roundStartTime,
      isStreaming,
    );

    const followUpResult = await this._handleFollowUpAfterTools(followUpQueue, toolExecutionTime);
    if (followUpResult.handled) {
      return { needNextTurn: followUpResult.needNextTurn, toolExecutionTime: followUpResult.toolExecutionTime };
    }

    if (allToolsTerminate(toolResults)) {
      return {
        needNextTurn: false,
        finalResult: buildRunResultFromState(this.state, { finalAnswer: "", success: true, stopReason: "stop", error: undefined }),
        toolExecutionTime,
      };
    }

    return { needNextTurn: true, toolExecutionTime };
  }

}
