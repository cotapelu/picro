// SPDX-License-Identifier: Apache-2.0

/**
 * Event emitter for agent lifecycle events.
 * Uses typed event handlers with async emission.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type { AgentEvent } from './events.js';
import { getLogger } from '../observability/logger.js';
const NS_PER_US = 1e6;
const INITIAL_PROMPT_PREVIEW_LEN = 50;
const logger = getLogger('picro');

type EventHandler = (event: AgentEvent, signal: AbortSignal) => Promise<void> | void;

/**
 * Central event emitter for agent events.
 * Supports typed subscriptions and global listeners.
 */
export class EventEmitter {
  private typedListeners: Map<string, Set<EventHandler>> = new Map();
  private globalListeners: Set<EventHandler> = new Set();
  private eventMetrics: Map<string, { count: number; totalDurationNs: bigint }> = new Map();
  private abortController: AbortController | null = null;

  /**
   * Set the abort controller for the current run.
   */
  setAbortController(controller: AbortController): void {
    this.abortController = controller;
  }

  /**
   * Subscribe to a specific event type.
   * Returns unsubscribe function.
   */
  on<K extends AgentEvent['type']>(
    eventType: K,
    handler: (event: Extract<AgentEvent, { type: K }>, signal: AbortSignal) => Promise<void> | void
  ): () => void {
    const typedHandler = handler as EventHandler;
    let listeners = this.typedListeners.get(eventType);
    if (listeners === undefined) {
      listeners = new Set();
      this.typedListeners.set(eventType, listeners);
    }
    listeners.add(typedHandler);

    return () => {
      this.typedListeners.get(eventType)?.delete(typedHandler);
    };
  }

  /**
   * Subscribe to all events.
   */
  onAny(handler: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void): () => void {
    this.globalListeners.add(handler);
    return () => this.globalListeners.delete(handler);
  }

  /**
   * Unsubscribe from a specific event type.
   */
  off<K extends AgentEvent['type']>(
    eventType: K,
    handler: (event: Extract<AgentEvent, { type: K }>, signal: AbortSignal) => Promise<void> | void
  ): void {
    const typedHandler = handler as EventHandler;
    this.typedListeners.get(eventType)?.delete(typedHandler);
  }

  /**
   * Unsubscribe from all events.
   */
  offAny(handler: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void): void {
    this.globalListeners.delete(handler);
  }

  /**
   * Emit an event to all relevant listeners.
   * Waits for all async handlers to complete.
   */
  async emit(event: AgentEvent): Promise<void> {
    const start = process.hrtime.bigint();
    
    const signal = this.abortController?.signal ?? new AbortController().signal;
    
    // Type-specific listeners - sequential
    const typeSet = this.typedListeners.get(event.type);
    if (typeSet) {
      for (const handler of typeSet) {
        try {
          await handler(event, signal);
        } catch {
          // Swallow errors from individual handlers to isolate them
        }
      }
    }

    // Global listeners - sequential
    for (const handler of this.globalListeners) {
      try {
        await handler(event, signal);
      } catch {
        // Swallow errors from individual handlers to isolate them
      }
    }

    const durationNs = process.hrtime.bigint() - start;
    const existing = this.eventMetrics.get(event.type) ?? { count: 0, totalDurationNs: 0n };
    this.eventMetrics.set(event.type, { count: existing.count + 1, totalDurationNs: existing.totalDurationNs + durationNs });
  }

  /**
   * Emit multiple events in sequence.
   */
  async emitAll(events: AgentEvent[]): Promise<void> {
    for (const event of events) {
      await this.emit(event);
    }
  }

  /**
   * Remove all listeners.
   */
  clear(): void {
    this.typedListeners.clear();
    this.globalListeners.clear();
  }

  /**
   * Get listener count for an event type (or total if unspecified).
   */
  listenerCount(eventType?: AgentEvent['type']): number {
    if (eventType) {
      return this.typedListeners.get(eventType)?.size ?? 0;
    }
    let count = 0;
    for (const set of this.typedListeners.values()) {
      count += set.size;
    }
    return count + this.globalListeners.size;
  }

  /**
   * Check if there are any listeners.
   */
  get hasListeners(): boolean {
    if (this.globalListeners.size > 0) {
      return true;
    }
    for (const set of this.typedListeners.values()) {
      if (set.size > 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get event emission metrics.
   */
  getEventMetrics(): Map<string, { count: number; avgDurationMs: number }> {
    const result = new Map<string, { count: number; avgDurationMs: number }>();
    for (const [type, data] of this.eventMetrics) {
      const avgMs = data.count > 0 ? Number(data.totalDurationNs) / data.count / NS_PER_US : 0;
      result.set(type, { count: data.count, avgDurationMs: avgMs });
    }
    return result;
  }

  /**
   * Clear event metrics.
   */
  clearMetrics(): void {
    this.eventMetrics.clear();
  }
}

/**
 * Create a simple console logger emitter.
 * Logs events to console when verbose is true.
 */
export function createConsoleLogger(verbose: boolean = true): EventEmitter {
  const emitter = new EventEmitter();

  if (verbose) {
    emitter.onAny((event) => {
      logConsoleEvent(event);
    });
  }

  return emitter;
}

/** Xử lý log một sự kiện lên console. */
function logConsoleEvent(event: any): void {
  const formatTimestamp = (ts: number): string => {
    return new Date(ts).toISOString();
  };

  const time = formatTimestamp(event.timestamp);
  const roundPrefix = `[Round ${event.round}]`;
  const anyEvent = event as any;
  const messageRole = (payload: any): string => (payload?.role ?? "unknown");

  logEventByType(event.type, time, roundPrefix, anyEvent, messageRole);
}

/** Gán log theo loại sự kiện. */
function logEventByType(
  type: string,
  time: string,
  roundPrefix: string,
  anyEvent: any,
  messageRole: (payload: any) => string,
): void {
  switch (type) {
    case 'agent:start':
      logAgentStarted(time, roundPrefix, anyEvent);
      break;
    case 'agent:end':
      logger.info(`${time} ${roundPrefix} ✅ Agent completed`);
      break;
    case 'turn:start':
      logTurnStarted(time, roundPrefix, anyEvent);
      break;
    case 'turn:end':
      logTurnEnded(time, roundPrefix, anyEvent);
      break;
    case 'message:start':
      logMessageStart(time, roundPrefix, anyEvent, messageRole);
      break;
    case 'message:end':
      logMessageEnd(time, roundPrefix, anyEvent, messageRole);
      break;
    case 'tool:call:start':
      logToolCallStart(time, roundPrefix, anyEvent);
      break;
    case 'tool:call:end':
      logToolCallEnd(time, roundPrefix, anyEvent);
      break;
    case 'tool:error':
      logToolError(time, roundPrefix, anyEvent);
      break;
    case 'error':
      logError(time, roundPrefix, anyEvent);
      break;
    case 'memory:retrieve':
      logMemoryRetrieve(time, roundPrefix, anyEvent);
      break;
  }
}

/** Log sự kiện agent bắt đầu. */
function logAgentStarted(time: string, roundPrefix: string, anyEvent: any): void {
  logger.info(`${time} ${roundPrefix} 🚀 Agent started: ${(anyEvent.initialPrompt ?? "").substring(0, INITIAL_PROMPT_PREVIEW_LEN)}...`);
}

/** Log sự kiện turn bắt đầu. */
function logTurnStarted(time: string, roundPrefix: string, anyEvent: any): void {
  logger.info(`${time} ${roundPrefix} 🔄 New turn (prompt: ${(anyEvent.promptLength ?? 0)} chars)`);
}

/** Log sự kiện turn kết thúc. */
function logTurnEnded(time: string, roundPrefix: string, anyEvent: any): void {
  const toolCount = anyEvent.toolCallsExecuted;
  logger.info(`${time} ${roundPrefix} ⏹️ Turn finished (${toolCount} tools)`);
}

/** Log sự kiện message bắt đầu. */
function logMessageStart(
  time: string,
  roundPrefix: string,
  anyEvent: any,
  messageRole: (payload: any) => string,
): void {
  logger.info(
    `${time} ${roundPrefix} 📝 Message start: ${messageRole(anyEvent.turn ?? anyEvent.message)}`,
  );
}

/** Log sự kiện message kết thúc. */
function logMessageEnd(
  time: string,
  roundPrefix: string,
  anyEvent: any,
  messageRole: (payload: any) => string,
): void {
  logger.info(
    `${time} ${roundPrefix} ✅ Message end: ${messageRole(anyEvent.turn ?? anyEvent.message)}`,
  );
}

/** Log sự kiện tool call bắt đầu. */
function logToolCallStart(time: string, roundPrefix: string, anyEvent: any): void {
  logger.info(`${time} ${roundPrefix} 🔧 Tool call: ${anyEvent.toolName}`);
}

/** Log sự kiện tool call kết thúc. */
function logToolCallEnd(time: string, roundPrefix: string, anyEvent: any): void {
  const result = anyEvent.result;
  const status = result?.isError ? '❌' : '✅';
  logger.info(`${time} ${roundPrefix} ${status} Tool result: ${anyEvent.toolName}`);
}

/** Log lỗi tool. */
function logToolError(time: string, roundPrefix: string, anyEvent: any): void {
  logger.error(`${time} ${roundPrefix} 💥 Tool error: ${anyEvent.toolName} - ${anyEvent.errorMessage}`);
}

/** Log lỗi chung. */
function logError(time: string, roundPrefix: string, anyEvent: any): void {
  logger.error(`${time} ${roundPrefix} 💥 Error: ${anyEvent.message}`);
}

/** Log sự kiện truy xuất memory. */
function logMemoryRetrieve(time: string, roundPrefix: string, anyEvent: any): void {
  logger.info(`${time} ${roundPrefix} 🧠 Retrieved ${anyEvent.memoriesRetrieved} memories`);
}
