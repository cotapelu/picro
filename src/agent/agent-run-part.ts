// SPDX-License-Identifier: Apache-2.0

/**
 * AgentRunPart — run/resume/stream orchestration + steering/follow-up queues,
 * extracted from AgentBase (iteration 128 — God Object split, base-class cấp 2:
 * AgentBase extends AgentRunPart extends AgentLlmPart).
 *
 * Instance members (runner / queues / idle promise) sống TRÊN INSTANCE nên
 * test white-box `as any` không vỡ (pattern iter 117-123). Bodies verbatim
 * từ agent-base.ts sau khi dedup (iteration 128 slice 3a): guard
 * ("Agent is already running" / provider-not-set), idle tracking cho
 * waitForIdle(), và resolveResumeInitialTurns dùng chung resume/resumeStream.
 *
 * File-level no-explicit-any disable mirrors agent-base.ts's (verbatim move —
 * `AsyncGenerator<any, ...>` stream event shape là debt có sẵn).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { ConversationTurn, AgentRunResult } from "./types.js";
import type { AgentLoop } from "./agent-loop.js";
import type { MessageQueue } from "./message-queue.js";
import { AgentLlmPart } from "./agent-llm-part.js";
import { toConversationTurns, resolveResumeInitialTurns } from "./agent-helpers.js";

/**
 * Run orchestration của agent: 5 entry points (run/resume/stream/runStream/
 * resumeStream) + hàng đợi steering/follow-up + idle bookkeeping cho
 * waitForIdle(). `runner`/`queues` được AgentBase gán trong constructor
 * (_initRunner/_initQueues) vì wiring cần toolExecutor/contextBuilder/strategy.
 */
export class AgentRunPart extends AgentLlmPart {
  protected runner!: AgentLoop;
  protected steeringQueue!: MessageQueue;
  protected followUpQueue!: MessageQueue;
  private _currentRunIdlePromise: Promise<void> | null = null;

  /** Guard dùng chung: từ chối khởi chạy mới khi agent đang chạy. */
  private _assertNotRunning(): void {
    if (this.runner.getState().isRunning) {
      throw new Error("Agent is already running");
    }
  }

  /** Guard dùng chung: run/resume yêu cầu non-streaming provider. */
  private _requireLlmComplete(): void {
    if (!this.llmComplete) {
      throw new Error(
        "LLM provider not set. Provide a model or setModel() first.",
      );
    }
  }

  /** Guard dùng chung: stream family yêu cầu streaming provider. */
  private _requireLlmStream(): void {
    if (!this.llmStream) {
      throw new Error(
        "LLM stream provider not set. Provide a model or setModel() first.",
      );
    }
  }

  /** Track promise-run cho waitForIdle(): idle tự xoá khi p settle. */
  private _trackRunIdle<T>(p: Promise<T>): Promise<T> {
    const idle = p.then(() => undefined);
    this._currentRunIdlePromise = idle;
    void p.finally(() => {
      if (this._currentRunIdlePromise === idle)
        this._currentRunIdlePromise = null;
    });
    return p;
  }

  /** Mở idle promise cho generator-run (stream family); gọi done() trong finally. */
  private _beginStreamIdle(): { promise: Promise<void>; done: () => void } {
    let resolveIdle!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveIdle = resolve;
    });
    this._currentRunIdlePromise = promise;
    return {
      promise,
      done: () => {
        resolveIdle();
        if (this._currentRunIdlePromise === promise)
          this._currentRunIdlePromise = null;
      },
    };
  }

  /**
   * Run the agent (non-streaming).
   * Accepts either a simple text prompt or an array of conversation turns.
   * @param arg - The user's input prompt (string) or array of ConversationTurn.
   * @param signal - Optional AbortSignal to cancel execution.
   * @returns A promise that resolves with the final result.
   */
  async run(
    arg: string | ConversationTurn[],
    signal?: AbortSignal,
  ): Promise<AgentRunResult> {
    this._assertNotRunning();
    this._requireLlmComplete();

    const turns: ConversationTurn[] = toConversationTurns(arg);

    // Track completion for waitForIdle()
    return this._trackRunIdle(this.execute(turns, signal));
  }

  /**
   * Resume execution from the current state.
   * Used after steering/follow-up messages have been queued.
   * @param signal - Optional AbortSignal to cancel execution.
   * @returns A promise that resolves with the final result.
   */
  async resume(signal?: AbortSignal): Promise<AgentRunResult> {
    this._assertNotRunning();
    this._requireLlmComplete();

    const state = this.runner.getState();
    const lastTurn = state.history[state.history.length - 1];

    if (!lastTurn) {
      throw new Error("No conversation history to resume from");
    }

    const initialTurns = resolveResumeInitialTurns(lastTurn, this.steeringQueue, this.followUpQueue);

    // Track completion for waitForIdle()
    return this._trackRunIdle(
      this.runner.resume(
        initialTurns,
        this.steeringQueue,
        this.followUpQueue,
        signal,
      ),
    );
  }

  /**
   * Stream agent execution in real-time.
   * Yields LLMStreamEvent deltas as they arrive, then returns the final result.
   * @param prompt - The user's input prompt.
   * @param signal - Optional AbortSignal to cancel execution.
   * @returns An async generator that yields stream events and final result.
   */
  async *stream(
    prompt: string,
    signal?: AbortSignal,
  ): AsyncGenerator<any, AgentRunResult> {
    this._assertNotRunning();
    this._requireLlmStream();

    const userTurn: ConversationTurn = {
      role: "user",
      content: [{ type: "text", text: prompt }],
      timestamp: Date.now(),
    };

    // Track completion for waitForIdle()
    const idle = this._beginStreamIdle();
    try {
      return yield* this.streamExecute([userTurn], signal);
    } finally {
      idle.done();
    }
  }

  /**
   * Run with streaming, accepting turns (the shape AgentSession has on hand).
   *
   * run() routes through AgentLoop.run, which calls the NON-streaming
   * llmComplete: the loop emits only message:start / message:end, so no
   * message:update ever reaches the UI and a reasoning model produces nothing
   * until the turn is finished. This is the streaming twin of run() — same
   * guards, same idle bookkeeping, but executed through the stream path so
   * thinking/text deltas are emitted as they arrive.
   */
  async *runStream(
    arg: string | ConversationTurn[],
    signal?: AbortSignal,
  ): AsyncGenerator<any, AgentRunResult> {
    this._assertNotRunning();
    this._requireLlmStream();
    const turns: ConversationTurn[] = toConversationTurns(arg);

    const idle = this._beginStreamIdle();
    try {
      return yield* this.streamExecute(turns, signal);
    } finally {
      idle.done();
    }
  }

  /**
   * Resume with streaming. Streaming twin of resume(): keeps the previous
   * state (resetState=false) so queued steering/follow-up turns continue the
   * existing history instead of starting a fresh one.
   */
  async *resumeStream(signal?: AbortSignal): AsyncGenerator<any, AgentRunResult> {
    this._assertNotRunning();
    this._requireLlmStream();

    const state = this.runner.getState();
    const lastTurn = state.history[state.history.length - 1];
    if (!lastTurn) {
      throw new Error("No conversation history to resume from");
    }

    const initialTurns = resolveResumeInitialTurns(lastTurn, this.steeringQueue, this.followUpQueue);

    const idle = this._beginStreamIdle();
    try {
      return yield* this.streamExecute(initialTurns, signal, false);
    } finally {
      idle.done();
    }
  }

  /**
   * Whether this agent can stream. False when only a non-streaming provider was
   * configured (the legacy setLLMProvider path), in which case callers must fall
   * back to run()/resume() instead of throwing.
   */
  canStream(): boolean {
    return !!this.llmStream;
  }

  /**
   * Queue a steering message (injected during next turn).
   */
  steer(turn: ConversationTurn): void {
    this.steeringQueue.enqueue(turn);
  }

  /**
   * Queue a follow-up message (runs after agent stops).
   */
  followUp(turn: ConversationTurn): void {
    this.followUpQueue.enqueue(turn);
  }

  /**
   * Clear steering queue.
   */
  clearSteeringQueue(): void {
    this.steeringQueue.clear();
  }

  /**
   * Clear follow-up queue.
   */
  clearFollowUpQueue(): void {
    this.followUpQueue.clear();
  }

  /**
   * Clear all queues.
   */
  clearAllQueues(): void {
    this.clearSteeringQueue();
    this.clearFollowUpQueue();
  }

  /**
   * Check if any queue has pending messages.
   */
  hasQueuedMessages(): boolean {
    return this.steeringQueue.hasPending || this.followUpQueue.hasPending;
  }

  /**
   * Abort current execution.
   */
  abort(): void {
    this.runner.abort();
  }

  /**
   * Reset agent state to pristine, clearing history and queues.
   * Throws if the agent is currently running.
   */
  reset(): void {
    const state = this.runner.getState();
    if (state.isRunning) {
      throw new Error("Cannot reset agent while it is running");
    }
    this.runner.reset();
    this.clearAllQueues();
    this._currentRunIdlePromise = null;
  }

  /**
   * Wait until the agent becomes idle (no active run and all listeners settled).
   * Returns a promise that resolves immediately if the agent is already idle.
   */
  waitForIdle(): Promise<void> {
    return this._currentRunIdlePromise ?? Promise.resolve();
  }

  private async execute(
    initialTurns: ConversationTurn[],
    signal?: AbortSignal,
  ): Promise<AgentRunResult> {
    return this.runner.run(
      "",
      this.steeringQueue,
      this.followUpQueue,
      signal,
      initialTurns,
    );
  }

  private async *streamExecute(
    initialTurns: ConversationTurn[],
    signal?: AbortSignal,
    resetState: boolean = true,
  ): AsyncGenerator<any, AgentRunResult> {
    if (resetState) {
      const result = yield* this.runner.stream(
        "",
        this.steeringQueue,
        this.followUpQueue,
        signal,
        initialTurns,
      );
      return result;
    }
    // Resume: keep the accumulated history, do not reset state.
    const result = yield* this.runner.resumeStream(
      initialTurns,
      this.steeringQueue,
      this.followUpQueue,
      signal,
    );
    return result;
  }
}