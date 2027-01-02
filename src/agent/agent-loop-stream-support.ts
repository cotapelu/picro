// SPDX-License-Identifier: Apache-2.0

/**
 * Agent loop stream support (iteration 129 — God Object split): shared stream
 * types + retry/truncation error wording + stream-event handling functions.
 *
 * The four event-handling functions were AgentLoopStreamPart methods; they
 * only touched emitter/state.round/state.isCancelled, so they became flat
 * functions taking an explicit `deps` bag (state object mutated in place —
 * same reference semantics as the old `this.state.x = ...`). Error-wording +
 * constant block moved verbatim from agent-loop-helpers.ts.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { EventEmitter } from "../events/event-emitter.js";
import type { AgentRuntimeState, ConversationTurn } from "./types.js";
import { combineSignals as pureCombineSignals } from "./agent-loop-pure.js";

/** Giới hạn lịch sử tool turn/result giữ trong memory (chống OOM). */
export const MAX_RETAINED_TOOL_HISTORY = 1000;
export const MS_PER_SECOND = 1000;

/**
 * Stop reasons that mean "the response did NOT finish normally": tool calls
 * carried by such a response must fail instead of execute (their arguments
 * may be truncated/salvaged — see _processTurnWithTools).
 */
export const GUARDED_STOP_REASONS = ["length", "error", "aborted"] as const;
export type GuardedStopReason = (typeof GUARDED_STOP_REASONS)[number];

export function isGuardedStopReason(value: unknown): value is GuardedStopReason {
  return GUARDED_STOP_REASONS.some((reason) => reason === value);
}

/**
 * Wording lỗi khi tool call bị fail vì response không kết thúc bình thường:
 * summary (thông báo trên màn hình) + detail (lý do per-tool). streamCutEarly
 * = provider đóng stream sớm (không finish_reason) — lỗi transient, phân biệt
 * với provider error thực sự để thông báo chính xác. Pure function.
 */
export function truncatedToolCallFailureText(
  stopReason: "length" | "error" | "aborted",
  streamCutEarly: boolean,
): { summary: string; detail: string } {
  if (stopReason === "length") {
    return {
      summary: `[ERROR] Agent Turn - model hit the output token limit while reasoning - lower the thinking level (/thinking) or split the request into smaller steps`,
      detail: "the response hit the output token limit, so its arguments may be truncated",
    };
  }
  if (stopReason === "aborted") {
    return {
      summary: `[ERROR] Agent Turn - the request was aborted while streaming the response - the tool call(s) below were NOT executed.`,
      detail: "the response was aborted, so its arguments may be incomplete",
    };
  }
  return streamCutEarly
    ? {
        summary: `[ERROR] Agent Turn - the provider closed the stream early (transient) - the tool call(s) below were NOT executed because their arguments were incomplete. The round is retried automatically; if it persists, check provider status.`,
        detail: "the provider closed the stream before the response finished, so its arguments may be incomplete",
      }
    : {
        summary: `[ERROR] Agent Turn - provider errored while streaming the response - the tool call(s) below were NOT executed because their arguments may be incomplete. Retry, or check provider status if it persists.`,
        detail: "the response ended with a provider error, so its arguments may be incomplete",
      };
}

/** Thời gian tối đa (ms) đợi provider trả về stream object trước khi coi như yêu cầu bị treo. */
export const STREAM_REQUEST_TIMEOUT_MS = 60_000;

/** Kết quả một vòng stream (retry loop write vào đây, caller đọc sau). */
export interface StreamRunOutcome {
  finalMessage: any;
  streamingMessage: any;
  streamError: string | null;
  streamAttempts: number;
  totalRetryDelayMs: number;
}

/** Tổng thời gian run — mutable object chia sẻ cho các helper debug timing. */
export interface RunTimings {
  runStartTime: number;
  totalContextBuildingTime: number;
  totalLLMRequestTime: number;
  totalToolExecutionTime: number;
}

/** Chuyển stream error event (chưa yield delta nào) thành Error để vào retry logic. */
export function toProviderStreamError(event: any): Error {
  const payload: any = event?.error;
  const msg =
    typeof payload === "string"
      ? payload
      : payload?.errorMessage ?? payload?.message ?? "Provider stream error";
  const e: any = new Error(msg);
  if (typeof payload?.status === "number") e.status = payload.status;
  return e;
}

/** Dependencies cho các hàm xử lý stream event (thay cho `this` của part). */
export interface StreamEventDeps {
  emitter: EventEmitter;
  round: number;
  state: AgentRuntimeState;
}

  /** Xử lý một stream event: cập nhật outcome + emit message:start/update/end. */
  export async function processStreamEvent(event: any, outcome: StreamRunOutcome, deps: StreamEventDeps): Promise<void> {
    switch (event.type) {
      case "start":
        outcome.streamingMessage = event.partial;
        await deps.emitter.emit({
          type: "message:start",
          timestamp: Date.now(),
          round: deps.round,
          message: outcome.streamingMessage,
        } as any);
        break;

      case "text_start":
      case "thinking_start":
      case "toolcall_start":
        await emitStreamMessageUpdate(outcome.streamingMessage, undefined, deps);
        break;

      case "text_delta":
      case "thinking_delta":
      case "toolcall_delta":
        await emitStreamMessageUpdate(outcome.streamingMessage, event.delta, deps);
        break;

      case "text_end":
      case "thinking_end":
      case "toolcall_end":
        // no special handling
        break;

      case "done":
        await handleStreamDoneEvent(event, outcome, deps);
        break;

      case "error":
        await handleStreamErrorEvent(event, outcome, deps);
        break;
    }
  }

  /** Event done: ưu tiên message cuối từ provider (streamingMessage chỉ là partial ban đầu). */
  export async function handleStreamDoneEvent(event: any, outcome: StreamRunOutcome, deps: StreamEventDeps): Promise<void> {
    outcome.finalMessage = event.message ?? outcome.streamingMessage;
    outcome.streamingMessage = undefined;
    await deps.emitter.emit({
      type: "message:end",
      timestamp: Date.now(),
      round: deps.round,
      message: outcome.finalMessage,
    } as any);
  }

  /** Event error: ghi streamError + cancel run + emit error event. */
  export async function handleStreamErrorEvent(event: any, outcome: StreamRunOutcome, deps: StreamEventDeps): Promise<void> {
    outcome.streamError = event.error?.errorMessage || "Stream error";
    deps.state.isCancelled = true;
    outcome.streamingMessage = undefined;
    await deps.emitter.emit({
      type: "error",
      timestamp: Date.now(),
      round: deps.round,
      message: outcome.streamError,
    } as any);
  }

  /** Emit message:update (delta tùy chọn); bỏ qua khi chưa có streamingMessage. */
  export async function emitStreamMessageUpdate(streamingMessage: any, delta: any, deps: StreamEventDeps): Promise<void> {
    if (!streamingMessage) return;
    await deps.emitter.emit({
      type: "message:update",
      timestamp: Date.now(),
      round: deps.round,
      message: streamingMessage,
      ...(delta !== undefined ? { delta } : {}),
    } as any);
  }

/**
 * Body của AgentLoopBase._initializeExecution (iteration 129 — moved verbatim;
 * `this` thay bằng deps tường minh, state/abortController trả về cho caller
 * gán vì function không replace được field của instance).
 */
export interface InitializeExecutionDeps {
  initialPrompt: string;
  initialTurns: ConversationTurn[];
  resetState: boolean;
  signal?: AbortSignal;
  state: AgentRuntimeState;
  emitter: EventEmitter;
  createInitialState: () => AgentRuntimeState;
}

export interface InitializeExecutionResult {
  combinedSignal: AbortSignal;
  abortController: AbortController;
  state: AgentRuntimeState;
}

export function initializeExecution(deps: InitializeExecutionDeps): InitializeExecutionResult {
  const abortController = new AbortController();
  const combinedSignal = deps.signal
    ? pureCombineSignals(deps.signal, abortController.signal)
    : abortController.signal;

  // A new execution must never inherit a stale cancel flag: resume() (and any
  // non-streaming run) keeps the previous state, so an abort from an earlier
  // run used to leave isCancelled=true forever and every later prompt
  // silently did nothing. A fresh AbortController is created above, so the
  // loop condition is only cancelled by a signal belonging to THIS execution.
  let state = deps.state;
  state.isCancelled = false;

  if (deps.resetState) {
    state = deps.createInitialState();
  }
  // Support legacy: if initialTurns empty but initialPrompt provided, create a user turn
  let initialTurns = deps.initialTurns;
  if (initialTurns.length === 0 && deps.initialPrompt) {
    initialTurns = [
      {
        role: "user",
        content: [{ type: "text", text: deps.initialPrompt }],
        timestamp: Date.now(),
      },
    ];
  }
  if (initialTurns.length > 0) {
    state.history.push(...initialTurns);
  }
  // Set running state before emitting events
  state.isRunning = true;
  // Fire-and-forget user message events
  for (const turn of initialTurns) {
    if (turn.role === 'user') {
      deps.emitter.emit({
        type: 'user_message',
        message: turn,
        timestamp: Date.now(),
        round: 0,
      } as any).catch(() => { /* fire-and-forget: lỗi phát sự kiện UI không được làm gián đoạn vòng lặp agent */ });
    }
  }
  return { combinedSignal, abortController, state };
}
