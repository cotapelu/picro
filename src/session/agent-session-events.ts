// SPDX-License-Identifier: Apache-2.0

/**
 * Agent event handling extracted from agent-session-base.ts
 * (iteration 130g slice 4d-1 — God Object split, pattern iter 128/129).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors. SEAM RULE
 * (AGENT_PROFILE iter 130f): white-box tests spy/replace session methods and
 * fields — every cross-boundary call goes through the instance via deps
 * callbacks/getters so spy interception and field replacement stay effective
 * (_processAgentEvent/_handleAgentEvent/_getUserMessageText keep Base
 * delegates; _emit/_flushPendingBashMessages/_runAutoCompaction-style seams
 * are callbacks trỏ về instance).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { SessionManager } from "./session-manager.js";
import {
  mapMessageAndTurnEvents,
  mapAgentStartEndEvents,
  mapToolExecutionEvents,
  mapErrorEvent,
  mapMemoryRetrieveEvent,
  getUserMessageText,
} from "./agent-session-helpers.js";

export interface AgentEventDeps {
  emit: (event: any) => void;
  sessionManager: SessionManager;
  syncAgentState: () => void;
  getExtensionRunner: () => any;
  convertAgentEventToExtensionEvent: (event: any) => any;
  createRetryPromiseForAgentEnd: (event: any) => void;
  emitQueueUpdate: () => void;
  getSteeringMessages: () => string[];
  getFollowUpMessages: () => string[];
  getOverflowRecoveryAttempted: () => boolean;
  setOverflowRecoveryAttempted: (v: boolean) => void;
  getLastAssistant: () => any | undefined;
  setLastAssistant: (m: any | undefined) => void;
  getRetryAttempt: () => number;
  setRetryAttempt: (v: number) => void;
  getCurrentRetryRequestId: () => string | undefined;
  setCurrentRetryRequestId: (v: string | undefined) => void;
  getCurrentRetryCircuitBreakerKey: () => string | undefined;
  setCurrentRetryCircuitBreakerKey: (v: string | undefined) => void;
  getRetryAborted: () => boolean;
  setRetryAborted: (v: boolean) => void;
  isRetryableError: (message: any) => boolean;
  handleRetryableError: (message: any) => Promise<boolean>;
  resolveRetry: () => void;
  flushPendingBashMessages: () => void;
  getPerformanceTrackingEnabled: () => boolean;
  getPerformanceTracker: () => any;
  getCompactionConfig: () => any;
  checkCompaction: (message: any, skipAbortedCheck: boolean) => Promise<void>;
}

/** Body của AgentSessionBase._handleAgentEvent (trừ sync state — caller wires). */
export function handleAgentEvent(deps: AgentEventDeps, event: any): void {
  // Sync agent state to session state
  deps.syncAgentState();

  // Create retry promise synchronously
  deps.createRetryPromiseForAgentEnd(event);

  // Emit to extension runner if available
  const extensionRunner = deps.getExtensionRunner();
  if (extensionRunner) {
    const extEvent = deps.convertAgentEventToExtensionEvent(event);
    if (extEvent) {
      extensionRunner.emit(extEvent).catch(() => { /* fire-and-forget: lỗi thông báo extension không được phá luồng sự kiện chính */ });
    }
  }

  forwardAgentEventToSessionListeners(deps, event);
  // Process event internally (uses colon event types)
  void processAgentEvent(deps, event);
}

/** Body của AgentSessionBase._forwardAgentEventToSessionListeners. */
export function forwardAgentEventToSessionListeners(deps: AgentEventDeps, event: any): void {
  // Forward events to session listeners for UI (convert colon events to underscore)
  if (
    event.type === 'message:start' ||
    event.type === 'message:end' ||
    event.type === 'message:update' ||
    event.type === 'agent:start' ||
    event.type === 'agent:end' ||
    event.type === 'turn:start' ||
    event.type === 'turn:end' ||
    event.type === 'tool:call:start' ||
    event.type === 'tool:call:end' ||
    event.type === 'tool:progress' ||
    event.type === 'tool:error' ||
    event.type === 'error' ||
    event.type === 'memory:retrieve'
  ) {
    const converted: any = { timestamp: event.timestamp };
    let type = event.type.replace(':', '_');

    type = mapMessageAndTurnEvents(event, converted, type);
    type = mapAgentStartEndEvents(event, converted, type);
    type = mapToolExecutionEvents(event, converted, type);
    type = mapErrorEvent(event, converted, type);
    type = mapMemoryRetrieveEvent(event, converted, type);

    converted.type = type;
    deps.emit(converted);
  }
}

/** Body của AgentSessionBase._processAgentEvent. */
export async function processAgentEvent(deps: AgentEventDeps, event: any): Promise<void> {
  // Reset retry abort flag when retry ends
  if (event.type === 'auto_retry_end') {
    deps.setRetryAborted(false);
  }

  // Streaming runs emit `message`; non-streaming runs emit `turn`. Both name the
  // same payload, and reading only `turn` dropped every streamed turn from
  // persistence, auto-retry bookkeeping and queue draining.
  const speaker: any = event.turn || event.message;

  // When a user message starts, check queue and remove it
  if (event.type === "message:start" && speaker?.role === "user") {
    handleUserMessageQueueRemoval(deps, speaker);
  }

  // Emit to listeners (skip colon events and raw error—already converted)
  if (!event.type.includes(':') && event.type !== 'error') {
    deps.emit(event);
  }

  // Handle session persistence
  if (event.type === "message:end" && speaker) {
    handleMessageEndPersistence(deps, speaker);
  }

  persistErrorEventForForensics(deps, event);

  // Check auto-retry and auto-compaction after agent completes
  if (event.type === "agent:end" && deps.getLastAssistant()) {
    const msg = deps.getLastAssistant();
    deps.setLastAssistant(undefined);

    await handleAgentEndCompleted(deps, msg);
  }
}

/**
 * Persist error events for post-mortem forensics: session files used to hold
 * only messages, so a run that died on a provider/stream error left no trace
 * to diagnose (2027-01-02 stream-cut incident: the session ended at the
 * errored assistant message with no record of why the run stopped). Custom
 * entries are skipped by appendMessageToList + convertSessionMessageToLlm
 * (no role), so they never leak into the LLM context. Best-effort: a
 * persistence failure must not break the event flow.
 */
export function persistErrorEventForForensics(deps: AgentEventDeps, event: any): void {
  if (event.type !== "error" || typeof event.message !== "string" || event.message.length === 0) {
    return;
  }
  try {
    deps.sessionManager.appendCustomEntry("agent_error", {
      message: event.message,
      round: event.round,
      ...(typeof event.stack === "string" ? { stack: event.stack } : {}),
    });
  } catch {
    // Best-effort: persistence failure must not break the event flow.
  }
}

/** Body của AgentSessionBase._handleUserMessageQueueRemoval. */
export function handleUserMessageQueueRemoval(deps: AgentEventDeps, speaker: any): void {
  deps.setOverflowRecoveryAttempted(false);
  const messageText = getUserMessageText(speaker);
  if (messageText) {
    const steeringMessages = deps.getSteeringMessages();
    const steeringIndex = steeringMessages.indexOf(messageText);
    if (steeringIndex !== -1) {
      steeringMessages.splice(steeringIndex, 1);
      deps.emitQueueUpdate();
    } else {
      const followUpMessages = deps.getFollowUpMessages();
      const followUpIndex = followUpMessages.indexOf(messageText);
      if (followUpIndex !== -1) {
        followUpMessages.splice(followUpIndex, 1);
        deps.emitQueueUpdate();
      }
    }
  }
}

/** Body của AgentSessionBase._handleMessageEndPersistence. */
export function handleMessageEndPersistence(deps: AgentEventDeps, speaker: any): void {
  if (speaker.role === "user" || speaker.role === "assistant" || speaker.role === "tool") {
    deps.sessionManager.appendMessage(speaker);
  }

  if (speaker.role === "assistant") {
    deps.setLastAssistant(speaker);
    const assistantMsg = speaker;
    if (assistantMsg.stopReason !== "error") {
      deps.setOverflowRecoveryAttempted(false);
    }

    if (assistantMsg.stopReason !== "error" && deps.getRetryAttempt() > 0) {
      deps.emit({
        type: "auto_retry_end",
        success: true,
        attempt: deps.getRetryAttempt(),
        requestId: deps.getCurrentRetryRequestId(),
        circuitBreakerKey: deps.getCurrentRetryCircuitBreakerKey(),
      });
      deps.setRetryAttempt(0);
      deps.setCurrentRetryRequestId(undefined);
      deps.setCurrentRetryCircuitBreakerKey(undefined);
    }
  }
}

/** Body của AgentSessionBase._handleAgentEndCompleted. */
export async function handleAgentEndCompleted(deps: AgentEventDeps, message: any): Promise<void> {
  if (deps.isRetryableError(message)) {
    const didRetry = await deps.handleRetryableError(message);
    if (didRetry) return;
  }

  deps.resolveRetry();

  // Flush any pending bash messages from streaming
  deps.flushPendingBashMessages();

  // Record performance metrics if tracking enabled
  const tracker = deps.getPerformanceTracker();
  if (deps.getPerformanceTrackingEnabled() && tracker) {
    tracker.record();
  }

  // Auto-compaction if enabled (handles both overflow and threshold)
  const compactionConfig = deps.getCompactionConfig() ?? {};
  const autoCompact = compactionConfig.autoCompact !== false; // default true
  if (autoCompact && message) {
    await deps.checkCompaction(message, false);
  }
}