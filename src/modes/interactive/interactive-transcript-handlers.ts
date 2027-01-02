// SPDX-License-Identifier: Apache-2.0

/**
 * Agent/session event handlers extracted from interactive-controller-base.ts
 * (iteration 131 slice 2b-2 — God Object split, flat-module pattern iter 129/130).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors (streamingId via
 * get/set — reassigned per run; pendingToolIds/dirtyMessageIds in-place;
 * messages via getMessages()). Status + transcript-op functions are imported
 * directly (deps satisfies both StatusDeps and TranscriptDeps via extension).
 * Base's sessionEventHandlers table closures call these with this._handlerDeps.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentSessionRuntimeEvent } from '../../runtime/agent-session-interfaces.js';
// Type-only import (erased at runtime — no value cycle): ToastItem defined+exported by base.
import type { ToastItem } from './interactive-controller-base.js';


import {
  type TranscriptDeps,
  addAssistantMessage, addUserMessage, addSystemMessage, updateMessage,
  attachThinking, ensureToolCallMessages, ensureToolMessage, closeOrphanToolRows,
  updateToolMessage, emitMessages, loadTranscriptFromSession,
  textOfMessage, thinkingOfMessage, findLastAssistantId,
} from './interactive-transcript-ops.js';
import {
  type StatusDeps,
  setIsProcessing, emitIndicator, setPhase, detectPhase, refreshStatusFromSession,
} from './interactive-status.js';

/** TranscriptDeps + StatusDeps + handler-only accessors (addToast, streamingId). */
const MSG_ECHO_WINDOW_MS = 5000;

export interface TranscriptHandlerDeps extends TranscriptDeps, StatusDeps {
  addToast: (message: string, type?: ToastItem['type']) => void;
  getStreamingId: () => string | undefined;
  setStreamingId: (id: string | undefined) => void;
}

export function handleAgentStart(deps: TranscriptHandlerDeps, _event: AgentSessionRuntimeEvent): void {
    setIsProcessing(deps, true);
    deps.setPhase('working');
    emitIndicator(deps, { kind: 'working', message: 'Working' });
    deps.pendingToolIds.clear();
    deps.setStreamingId(undefined);
  }

export function handleAgentEnd(deps: TranscriptHandlerDeps, _event: AgentSessionRuntimeEvent): void {
    setIsProcessing(deps, false);
    deps.setPhase('working');
    emitIndicator(deps, { kind: 'none' });
    closeOrphanToolRows(deps, 'agent run ended before the tool finished');
    deps.setStreamingId(undefined);
    refreshStatusFromSession(deps);
  }

export function handleAgentSettled(deps: TranscriptHandlerDeps, _event: AgentSessionRuntimeEvent): void {
    setIsProcessing(deps, false);
    deps.setPhase('working');
    emitIndicator(deps, { kind: 'none' });
  }

export function handleMessageStart(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'message_start') return;
    const e = event as { type: 'message_start'; message: { role: string; id?: string } };
    setIsProcessing(deps, true);
    const role = e.message?.role;
    if (role === 'user') {
      const text = textOfMessage(e.message);
      const last = deps.getMessages()[deps.getMessages().length - 1];
      const isEcho =
        last?.role === 'user' && last.content === text && Date.now() - last.timestamp < MSG_ECHO_WINDOW_MS;
      if (!isEcho) addUserMessage(deps, text);
    } else if (role === 'assistant') {
      deps.setPhase('working');
      const id = addAssistantMessage(deps, '');
      deps.setStreamingId(id);
    }
  }

export function handleMessageUpdate(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'message_update') return;
    const e = event as { type: 'message_update'; message: { role: string; content?: unknown[] } };
    if (e.message?.role !== 'assistant') return;
    setPhase(deps, detectPhase(e.message?.content));
    handleAssistantUpdate(deps, e.message);
  }

  /** Xử lý cập nhật assistant message (tách khỏi handleMessageUpdate để giảm complexity). */
export function handleAssistantUpdate(deps: TranscriptHandlerDeps, message: { role: string; content?: unknown[] }): void {
    const id = deps.getStreamingId();
    const thinking = thinkingOfMessage(message);
    if (thinking && id) attachThinking(deps, id, thinking);
    if (!id) return;
    updateMessage(deps, id, textOfMessage(message));
    ensureToolCallMessages(deps, message);
  }

export function handleMessageEnd(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'message_end') return;
    const e = event as { type: 'message_end'; message: { role: string; stopReason?: string } };
    setIsProcessing(deps, false);
    const role = e.message?.role;
    if (role !== undefined && role !== 'assistant') return;
    const text = textOfMessage(e.message);
    const thinking = thinkingOfMessage(e.message);
    const streamingId = deps.getStreamingId();
    if (streamingId) {
      if (thinking) attachThinking(deps, streamingId, thinking);
      updateMessage(deps, streamingId, text);
    } else if (text.trim()) {
      const id = addAssistantMessage(deps, text);
      if (thinking) attachThinking(deps, id, thinking);
    }
    handleMessageEndStopReason(deps, e.message);
    deps.setStreamingId(undefined);
  }

  /** Xử lý stopReason khi message kết thúc (tách khỏi handleMessageEnd để giảm complexity). */
export function handleMessageEndStopReason(deps: TranscriptHandlerDeps, message: { role: string; stopReason?: string; errorMessage?: string }): void {
    const stopReason = message?.stopReason;
    if (typeof stopReason === 'string') {
      updateAssistantStopReason(deps, stopReason);
    }
    if (stopReason === 'length' || stopReason === 'error' || stopReason === 'aborted') {
      closeOrphanToolRows(deps, 'model output was cut off before execution');
    }
    if (stopReason === 'error' && message?.errorMessage) {
      deps.addToast(message.errorMessage, 'error');
    }
  }

  /** Cập nhật stopReason cho assistant message cuối (tách từ handleMessageEndStopReason). */
export function updateAssistantStopReason(deps: TranscriptHandlerDeps, stopReason: string): void {
    const targetId = deps.getStreamingId() ?? findLastAssistantId(deps.getMessages());
    if (!targetId) return;
    const found = deps.getMessages().find((m) => m.id === targetId);
    if (found && found.stopReason !== stopReason) {
      found.stopReason = stopReason;
      deps.dirtyMessageIds.add(found.id);
      // updateMessage() ở trên có thể no-op (text không đổi) nên phải
      // emit riêng để invalidate cache transcript.
      emitMessages(deps);
    }
  }

export function handleToolExecutionStart(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'tool_execution_start') return;
    const e = event as { type: 'tool_execution_start'; toolCallId: string; toolName: string; args?: unknown };
    setIsProcessing(deps, true);
    setPhase(deps, 'working');
    ensureToolMessage(deps, e.toolCallId, e.toolName, e.args);
  }

export function handleToolExecutionUpdate(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'tool_execution_update') return;
    const e = event as { type: 'tool_execution_update'; toolCallId: string; partialResult?: unknown; partial?: unknown };
    updateToolMessage(deps, e.toolCallId, e.partialResult ?? e.partial);
  }

export function handleToolExecutionEnd(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'tool_execution_end') return;
    const e = event as { type: 'tool_execution_end'; toolCallId: string; result: unknown; isError?: boolean; durationMs?: number };
    updateToolMessage(deps, e.toolCallId, e.result, {
      isError: e.isError,
      durationMs: e.durationMs,
    });
    deps.pendingToolIds.delete(e.toolCallId);
  }

export function handleToolError(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'tool:error') return;
    const e = event as { type: 'tool:error'; toolCallId: string; errorMessage?: string };
    updateToolMessage(deps, 
      e.toolCallId,
      { content: [{ type: 'text', text: e.errorMessage }] },
      { isError: true },
    );
    deps.pendingToolIds.delete(e.toolCallId);
  }

export function handleFatalError(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'error') return;
    const e = event as { type: 'error'; error?: string; message?: string };
    const message = typeof e.message === 'string' ? e.message
      : typeof e.error === 'string' ? e.error
      : String(e.message ?? e.error ?? 'Lỗi không rõ');
    setIsProcessing(deps, false);
    emitIndicator(deps, { kind: 'none' });
    closeOrphanToolRows(deps, 'stream error / aborted');
    if (message.trim()) {
      addSystemMessage(deps, `⚠ ${message}`);
      deps.addToast(message, 'error');
    }
  }

export function handleTruncatedContinue(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'truncated_continue') return;
    const e = event as { type: 'truncated_continue'; continuation: number; max: number };
    deps.addToast(
      `Output bị cắt do giới hạn token — tự động tiếp tục (${e.continuation}/${e.max})…`,
      'info',
    );
  }

export function handleCompactionStart(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'compaction_start') return;
    const e = event as { type: 'compaction_start'; reason?: string };
    emitIndicator(deps, { kind: 'compaction', reason: e.reason });
  }

export function handleCompactionEnd(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'compaction_end') return;
    const e = event as { type: 'compaction_end'; aborted?: boolean; reason?: string; errorMessage?: string; result?: { tokensBefore?: number } };
    emitIndicator(deps, { kind: 'none' });
    if (e.aborted) {
      deps.addToast(e.reason === 'manual' ? 'Đã hủy nén ngữ cảnh' : 'Tự động nén bị hủy', 'info');
    } else if (e.errorMessage) {
      deps.addToast(e.errorMessage, 'error');
    } else if (e.result) {
      deps.addToast(`Đã nén ngữ cảnh (${e.result.tokensBefore?.toLocaleString?.() ?? '?'} token)`, 'success');
    }
    // Sau khi nén, transcript bị thay thế: nạp lại từ session.
    loadTranscriptFromSession(deps);
  }

export function handleAutoRetryStart(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'auto_retry_start') return;
    const e = event as { type: 'auto_retry_start'; attempt?: number; maxAttempts?: number; delayMs?: number };
    emitIndicator(deps, {
      kind: 'retry',
      attempt: e.attempt ?? 1,
      maxAttempts: e.maxAttempts ?? 1,
      delayMs: e.delayMs ?? 0,
    });
  }

export function handleAutoRetryEnd(deps: TranscriptHandlerDeps, event: AgentSessionRuntimeEvent): void {
    if (event.type !== 'auto_retry_end') return;
    const e = event as { type: 'auto_retry_end'; success?: boolean; attempt?: number; finalError?: string };
    // Retry finished (success or not): back to normal working state.
    emitIndicator(deps, { kind: 'working', message: 'Working' });
    if (e.success === false) {
      deps.addToast(`Thử lại thất bại sau ${e.attempt ?? 1} lần: ${e.finalError || 'Không rõ'}`, 'error');
    }
  }

export type SessionEventHandlersTable = Record<string, (event: AgentSessionRuntimeEvent) => void>;

/**
 * Build the session-event dispatch table — extracted from
 * interactive-controller-base.ts (iteration 131 slice 6c — God Object split).
 * Base assigns `this.sessionEventHandlers = buildSessionEventHandlers(this._handlerDeps)`
 * in the ctor AFTER the _handlerDeps bag is wired (builder reads it immediately).
 */
export function buildSessionEventHandlers(deps: TranscriptHandlerDeps): SessionEventHandlersTable {
  return {
    agent_start: (e) => handleAgentStart(deps, e),
    'agent:start': (e) => handleAgentStart(deps, e),
    agent_end: (e) => handleAgentEnd(deps, e),
    'agent:end': (e) => handleAgentEnd(deps, e),
    agent_settled: (e) => handleAgentSettled(deps, e),
    'agent:settled': (e) => handleAgentSettled(deps, e),
    message_start: (e) => handleMessageStart(deps, e),
    'message:start': (e) => handleMessageStart(deps, e),
    message_update: (e) => handleMessageUpdate(deps, e),
    'message:update': (e) => handleMessageUpdate(deps, e),
    message_end: (e) => handleMessageEnd(deps, e),
    'message:end': (e) => handleMessageEnd(deps, e),
    tool_execution_start: (e) => handleToolExecutionStart(deps, e),
    'tool:call:start': (e) => handleToolExecutionStart(deps, e),
    tool_execution_update: (e) => handleToolExecutionUpdate(deps, e),
    'tool:progress': (e) => handleToolExecutionUpdate(deps, e),
    tool_execution_end: (e) => handleToolExecutionEnd(deps, e),
    'tool:call:end': (e) => handleToolExecutionEnd(deps, e),
    'tool:error': (e) => handleToolError(deps, e),
    error: (e) => handleFatalError(deps, e),
    truncated_continue: (e) => handleTruncatedContinue(deps, e),
    compaction_start: (e) => handleCompactionStart(deps, e),
    compaction_end: (e) => handleCompactionEnd(deps, e),
    auto_retry_start: (e) => handleAutoRetryStart(deps, e),
    auto_retry_end: (e) => handleAutoRetryEnd(deps, e),
    // queue_update: không cần xử lý.
  };
}
