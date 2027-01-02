// SPDX-License-Identifier: Apache-2.0

/**
 * Proxy stream function for routing LLM calls through a server.
 * Moved from agent/ to runtime/ as it's not core agent logic.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */

import type { LLMStreamEvent, AssistantTurn } from './types.js';
import { getLogger } from '../observability/logger.js';
const SSE_DATA_PREFIX_LEN = 6;
const logger = getLogger('picro');

export interface ProxyOptions {
  authToken: string;
  proxyUrl: string;
  temperature?: number;
  maxTokens?: number;
  reasoning?: string;
  signal?: AbortSignal;
}

/** Trích thông báo lỗi từ phản hồi JSON của proxy. */
function extractProxyError(data: unknown, status: number, statusText: string): string {
  let errorMsg = `Proxy error: ${status} ${statusText}`;
  try {
    if (typeof data === "object" && data !== null && "error" in data) {
      const rawError = (data as { error: string }).error;
      errorMsg =
        rawError && rawError.toLowerCase() === "error"
          ? `Proxy error: ${status} ${statusText} (server returned generic error)`
          : rawError || errorMsg;
    }
  } catch {
    // ignore
  }
  return errorMsg;
}

/** Xử lý một dòng SSE 'data: ...', yield event nếu có. */
function* processStreamLine(
  line: string,
  _decoder: TextDecoder,
  _buffer: string,
  partial: AssistantTurn,
  _signal?: AbortSignal
): Generator<LLMStreamEvent, void, unknown> {
  if (!line.startsWith("data: ")) return;
  const data = line.slice(SSE_DATA_PREFIX_LEN).trim();
  if (!data) return;
  try {
    const event = JSON.parse(data) as ProxyStreamEvent;
    const result = processProxyEvent(event, partial);
    if (result) yield result;
  } catch (e) {
    logger.warn("Failed to parse proxy event:", { error: e });
  }
}

/**
 * Stream function that proxies requests through a server.
 * Reconstructs assistant message from delta events.
 */
/** Thời gian tối đa (ms) stream được phép im lặng không có event nào đến trước khi coi như treo. */
const STREAM_IDLE_TIMEOUT_MS = 60_000;

/** Đợi đọc từ reader với giới hạn thời gian idle. Nếu quá thời gian mà không có dữ liệu, ném lỗi để dừng stream. */
async function readWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  _signal?: AbortSignal
): Promise<{ done: boolean; value: Uint8Array | null }> {
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const idlePromise = new Promise<never>((_resolve, reject) => {
    idleTimer = setTimeout(() => {
      reject(new Error('Stream idle timeout: no data from provider'));
    }, STREAM_IDLE_TIMEOUT_MS);
  });

  const readPromise = reader.read();

  try {
    const result = await Promise.race([readPromise, idlePromise]);
    return { done: result.done, value: result.value ?? null };
  } finally {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
    }
  }
}

/** State chia sẻ giữa các ranh giới generator: đã thấy terminal event (done/error) chưa. */
interface ProxyStreamRunState {
  sawTerminalEvent: boolean;
}

/** Dựng body JSON gửi tới proxy. */
function buildProxyRequestBody(
  options: ProxyOptions,
  model: any,
  context: any,
  streamOptions: any,
): unknown {
  return {
    model,
    context,
    options: {
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      reasoning: options.reasoning,
      sessionId: streamOptions?.sessionId,
    },
  };
}

/** POST tới proxy + kiểm tra response + extract reader. Throw khi !ok / không có body. */
async function openProxyResponse(
  options: ProxyOptions,
  model: any,
  context: any,
  streamOptions: any,
): Promise<ReadableStreamDefaultReader<Uint8Array>> {
  const response = await fetch(`${options.proxyUrl}/api/stream`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(buildProxyRequestBody(options, model, context, streamOptions)),
    signal: options.signal,
  });

  if (!response.ok) {
    throw new Error(extractProxyError(await response.json().catch(() => null), response.status, response.statusText));
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('No response body');
  }
  return reader;
}

/** Vòng đọc SSE: decode → tách dòng → processStreamLine → yield event; đánh dấu terminal event. */
async function* readProxySSE(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  options: ProxyOptions,
  partial: AssistantTurn,
  state: ProxyStreamRunState,
): AsyncGenerator<LLMStreamEvent, void, unknown> {
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    if (options.signal?.aborted) {
      throw new Error('Request aborted');
    }

    const { done, value } = await readWithIdleTimeout(reader, options.signal);

    if (done || !value) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      for (const event of processStreamLine(line, decoder, buffer, partial, options.signal)) {
        if (event.type === 'done' || event.type === 'error') {
          state.sawTerminalEvent = true;
        }
        yield event;
      }
    }
  }
}

/** Event done cuối cùng khi stream kết thúc không có terminal event từ provider. */
function buildProxyDoneEvent(partial: AssistantTurn): LLMStreamEvent {
  return {
    type: 'done',
    reason: 'stop',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    message: partial,
  };
}

/** Event error yield khi stream thất bại (phân biệt aborted vs error). */
function buildProxyErrorEvent(options: ProxyOptions, partial: AssistantTurn, error: any): LLMStreamEvent {
  return {
    type: 'error',
    reason: options.signal?.aborted ? 'aborted' : 'error',
    error: {
      ...partial,
      errorMessage: error.message,
      stopReason: 'error',
    },
  };
}

/**
 * Stream function that proxies requests through a server.
 * Reconstructs assistant message from delta events.
 */
export function createProxyStream(
  options: ProxyOptions
): (model: any, context: any, streamOptions?: any) => AsyncIterable<LLMStreamEvent> {
  return async function* (model: any, context: any, streamOptions?: any): AsyncIterable<LLMStreamEvent> {
    const partial: AssistantTurn = {
      role: 'assistant',
      content: [],
      timestamp: Date.now(),
      stopReason: 'stop',
    };

    let onAbort: (() => void) | undefined;

    try {
      const reader = await openProxyResponse(options, model, context, streamOptions);

      // Setup abort
      onAbort = () => {
        reader.cancel('Aborted').catch(() => { /* best-effort: reader có thể đã đóng trước khi abort đến nơi */ });
      };
      if (options.signal) {
        options.signal.addEventListener('abort', onAbort);
      }

      const state: ProxyStreamRunState = { sawTerminalEvent: false };
      for await (const event of readProxySSE(reader, options, partial, state)) {
        yield event;
      }

      if (!state.sawTerminalEvent) {
        throw new Error('Stream ended without terminal event (no done/error from provider)');
      }

      // Emit final done
      yield buildProxyDoneEvent(partial);
    } catch (error: any) {
      yield buildProxyErrorEvent(options, partial, error);
    } finally {
      if (options.signal && onAbort) {
        options.signal.removeEventListener('abort', onAbort);
      }
    }
  };
}

type ProxyStreamEvent =
  | { type: 'start' }
  | { type: 'text_delta'; delta: string }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'toolcall_delta'; id: string; name: string; delta: string }
  | { type: 'done'; usage: any }
  | { type: 'error'; message: string };

function ensureTextContent(partial: AssistantTurn): void {
  const first = partial.content[0];
  if (partial.content.length === 0 || first === undefined || first.type !== 'text') {
    partial.content.unshift({ type: 'text', text: '' });
  }
}

function ensureThinkingContent(partial: AssistantTurn): void {
  const first = partial.content[0];
  if (partial.content.length === 0 || first === undefined || first.type !== 'thinking') {
    partial.content.unshift({ type: 'thinking', thinking: '' });
  }
}

function applyToolcallDelta(
  partial: AssistantTurn,
  event: Extract<ProxyStreamEvent, { type: 'toolcall_delta' }>,
): LLMStreamEvent {
  const existingIdx = partial.content.findIndex(
    (c: any) => c.type === 'toolCall' && c.id === event.id
  );
  if (existingIdx >= 0) {
    const tc = partial.content[existingIdx] as any;
    tc.partialJson = (tc.partialJson || '') + event.delta;
    try {
      tc.arguments = JSON.parse(tc.partialJson);
    } catch {
      // incomplete JSON, keep parsing
    }
  } else {
    partial.content.push({
      type: 'toolCall',
      id: event.id,
      name: event.name,
      arguments: {},
      partialJson: event.delta,
    } as any);
  }
  return {
    type: 'toolcall_delta',
    contentIndex: partial.content.length - 1,
    delta: event.delta,
    partial,
  };
}

export function processProxyEvent(
  event: ProxyStreamEvent,
  partial: AssistantTurn
): LLMStreamEvent | null {
  switch (event.type) {
    case 'start':
      return { type: 'start', partial };

    case 'text_delta':
      ensureTextContent(partial);
      (partial.content[0] as any).text += event.delta;
      // Trả về cùng ref partial (không shallow copy) để consumer không tạo object mới mỗi delta.
      return { type: 'text_delta', contentIndex: 0, delta: event.delta, partial };

    case 'thinking_delta':
      ensureThinkingContent(partial);
      (partial.content[0] as any).thinking += event.delta;
      return { type: 'thinking_delta', contentIndex: 0, delta: event.delta, partial };

    case 'toolcall_delta':
      return applyToolcallDelta(partial, event);

    case 'done':
      partial.stopReason = 'stop';
      partial.usage = event.usage;
      return { type: 'done', reason: 'stop', usage: event.usage, message: partial };

    case 'error':
      partial.stopReason = 'error';
      partial.errorMessage = event.message;
      return {
        type: 'error',
        reason: 'error',
        error: partial,
      };

    default:
      return null;
  }
}
