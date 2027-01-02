// SPDX-License-Identifier: Apache-2.0
/**
 * Pure helpers cho ToolExecutor (tách từ tool-executor.ts — Iteration 96,
 * file-level max-lines). Không giữ state: mọi phụ thuộc được truyền vào tường minh.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type {
  ToolDefinition,
  ToolContext,
  ToolResult,
  FailedToolResult,
  ToolExecutionMetadata,
  ToolProgressUpdate,
  ToolExecutorConfig,
  ToolCallData,
  ToolHandler,
  TextBlock,
  ImageBlock,
} from './types.js';
import type { EventEmitter } from '../events/event-emitter.js';
import { retryDelayMs } from './retry-policy.js';
import { validateToolArguments } from '../llm/validation.js';
import { truncateHeadTail } from '../utils/text-truncate.js';

const STATUS_5XX_MIN = 500;
const STATUS_5XX_MAX = 600;
const RATE_LIMIT_STATUS = 429;

export const DEFAULT_RETRY_DELAY_MS = 500;

/** Default LRU cache size cho tool execution (số entry). */
export const DEFAULT_TOOL_CACHE_SIZE = 1000;

/**
 * Hard cap on a single text block produced by a tool.
 *
 * Why a cap here: this is the single choke point every tool result flows through
 * (tool-executor.execute), so capping once bounds session history, compaction,
 * token counting and the provider request together. Without it a recursive `ls`
 * returns megabytes verbatim → LLM context → HTTP 400 (agent aborts after one
 * tool call).
 *
 * Why 100k and not lower: the bash tool self-truncates at 1MB / 10_000 lines
 * (see tools/truncate.ts DEFAULT_MAX_BYTES / DEFAULT_MAX_LINES), so a single
 * bash call legitimately reaches ~1M chars; this cap is the only bound for every
 * other tool (ls, read, grep) and for custom tools that self-truncate nothing.
 * The provider then re-truncates each tool message to 30k chars
 * (openai-compatible.ts MAX_TOOL_RESULT_CHARS), which is what actually limits
 * the request; 100k only bounds what session history has to retain.
 */
const MAX_TOOL_TEXT_CHARS = 100_000;

/**
 * Bound one tool's text output. Head+tail (not head-only) so the tail that the
 * provider layer later tries to preserve still exists by the time it runs —
 * see utils/text-truncate.ts.
 */
export function capToolText(text: string, maxChars: number = MAX_TOOL_TEXT_CHARS): string {
  return truncateHeadTail(text, maxChars).text;
}

/** FailedToolResult chuẩn cho mọi early-return path của execute. */
export function createToolErrorResult(
  toolCall: ToolCallData,
  message: string,
  startTime: number
): FailedToolResult {
  return {
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    error: message,
    executionTime: Date.now() - startTime,
    isError: true,
    metadata: {
      toolName: toolCall.name,
      toolCallId: toolCall.id,
      arguments: toolCall.arguments,
    },
  };
}

/**
 * Determine if an error is retryable.
 * Retryable: network errors, 5xx, 429, I/O transient errors.
 * Not retryable: aborts, validation, permission errors.
 */
export function isRetryableError(error: any): boolean {
  if (!error) return false;
  // Abort – do not retry
  if (error.name === 'AbortError' || error.message?.includes('aborted')) return false;
  // HTTP status codes
  if (error.status !== undefined) {
    if (error.status >= STATUS_5XX_MIN && error.status < STATUS_5XX_MAX) return true; // 5xx
    if (error.status === RATE_LIMIT_STATUS) return true; // rate limit
    return false; // 4xx (except 429)
  }
  // Network error codes (Node.js)
  const retryableCodes = [
    'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EPIPE', 'ECONNABORTED', 'EAI_AGAIN',
    'EIO', 'EBUSY', 'ETIME',
  ];
  if (error.code && retryableCodes.includes(error.code)) return true;
  // Generic network/timeouts
  const msg = String(error.message || error).toLowerCase();
  if (msg.includes('network') || msg.includes('timeout') || msg.includes('econnreset')) return true;
  return false;
}

/**
 * Execute a function with exponential backoff retry.
 */
export async function callWithRetry<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
  maxRetries?: number,
  baseDelayMs?: number
): Promise<T> {
  const attempt = async (n: number): Promise<T> => {
    try {
      return await fn();
    } catch (error: any) {
      // Abort check
      if (signal?.aborted) throw error;
      // Not retryable?
      if (!isRetryableError(error)) throw error;
      // Max retries reached?
      const maxRetry = maxRetries ?? 1;
      if (n >= maxRetry) throw error;
      // Delay with jitter (shared policy with LLM retries)
      const base = (baseDelayMs ?? DEFAULT_RETRY_DELAY_MS);
      const delay = retryDelayMs(n, { baseDelayMs: base });
      await new Promise(resolve => setTimeout(resolve, delay));
      return attempt(n + 1);
    }
  };
  return attempt(0);
}

/**
 * Combine multiple AbortSignals into one. Returns undefined when none are
 * present, the single signal when only one exists (no wrapper overhead), or
 * a controller-backed signal that fires when ANY input aborts.
 */
export function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => !!s);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const controller = new AbortController();
  for (const s of present) {
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

/** Chuẩn hóa kết quả tool (undefined/string/Error/object) thành string. */
export function normalizeToolResult(result: unknown): string {
  if (result === undefined || result === null) {
    return '';
  }
  if (typeof result === 'string') {
    return result;
  }
  if (result instanceof Error) {
    return result.message;
  }
  // Convert objects to JSON string
  try {
    return JSON.stringify(result);
  } catch {
    return '';
  }
}

/** Convert rawResult to (TextBlock|ImageBlock)[] với capToolText áp dụng. */
export function normalizeToolResultContent(rawResult: any): (TextBlock | ImageBlock)[] {
  if (typeof rawResult === 'string') {
    return [{ type: 'text', text: capToolText(rawResult) }];
  }
  if (Array.isArray(rawResult) && rawResult.every(item => item.type === 'text' || item.type === 'image')) {
    return rawResult.map((item: any) =>
      item?.type === 'text' && typeof item.text === 'string'
        ? { ...item, text: capToolText(item.text) }
        : item
    );
  }
  return [{ type: 'text', text: capToolText(normalizeToolResult(rawResult)) }];
}

/** Chạy fn với timeout + abort signal; onTimeout gọi trước khi reject timeout. */
export async function executeWithTimeout<T>(
  fn: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
  onTimeout?: () => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      onTimeout?.();
      reject(new Error(`Execution timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const onAbort = () => {
      clearTimeout(timeoutId);
      reject(new Error('Execution aborted'));
    };

    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeoutId);
        reject(new Error('Execution aborted'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    fn()
      .then((result) => {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(result);
      })
      .catch((error) => {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(error);
      });
  });
}

/** TTL helper: true khi cache entry đã quá hạn tuyệt đối; false khi không TTL. */
export function isCacheEntryExpired(entry: { result: ToolResult; expiryMs: number | undefined }): boolean {
  if (entry.expiryMs === undefined) return false;
  return Date.now() >= entry.expiryMs;
}

/** Absolute expiry timestamp cho cache entry mới, hoặc undefined khi không TTL. */
export function computeExpiryMs(ttl: number | undefined): number | undefined {
  if (!ttl || ttl <= 0) return undefined;
  return Date.now() + ttl;
}

export function buildCacheKey(toolCall: ToolCallData, actualArgs: Record<string, unknown>): string {
  return `${toolCall.name}:${JSON.stringify(actualArgs)}`;
}

/**
 * Resolve tool + handler từ registry.
 * A tool can legitimately be registered as metadata-only (e.g. via
 * AgentSession.setActiveToolsByName, which copies a metadata-only
 * ToolDefinition into the executor). Such an entry can overwrite a
 * previously-registered executable tool in ToolExecutor.register(),
 * leaving a definition without a handler. Return a controlled error
 * instead of crashing inside executeWithTimeout().
 */
export function resolveExecutableTool(
  tools: Map<string, ToolDefinition>,
  toolCall: ToolCallData,
  startTime: number,
): { ok: true; tool: ToolDefinition; handler: ToolHandler } | { ok: false; result: FailedToolResult } {
  const tool = tools.get(toolCall.name);
  if (!tool) {
    return { ok: false, result: createToolErrorResult(toolCall, `Tool '${toolCall.name}' not found`, startTime) };
  }
  if (!tool.handler) {
    return {
      ok: false,
      result: createToolErrorResult(
        toolCall,
        `Tool '${toolCall.name}' has no handler registered (metadata-only definition)`, startTime
      ),
    };
  }
  return { ok: true, tool, handler: tool.handler };
}

/** Prepare args qua tool.prepareArguments (nếu có); lỗi → FailedToolResult. */
export async function prepareToolArguments(
  toolCall: ToolCallData,
  tool: ToolDefinition,
  context: ToolContext,
  startTime: number,
): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; result: FailedToolResult }> {
  if (!tool.prepareArguments) {
    return { ok: true, args: toolCall.arguments };
  }
  try {
    const args = await tool.prepareArguments(toolCall.arguments, context);
    return { ok: true, args };
  } catch (error: any) {
    const errorMsg = error?.message ?? String(error);
    return { ok: false, result: createToolErrorResult(toolCall, `prepareArguments failed: ${errorMsg}`, startTime) };
  }
}

/** Validate args theo schema (dùng prepared args); undefined nếu hợp lệ. */
export function validateToolArgs(
  toolCall: ToolCallData,
  tool: ToolDefinition,
  actualArgs: Record<string, unknown>,
  startTime: number,
): FailedToolResult | undefined {
  if (!tool.parameters) return undefined;
  const validation = validateToolArguments(tool.parameters, actualArgs);
  if (validation.valid) return undefined;
  const errorMsg = `Invalid arguments for tool '${toolCall.name}': ${validation.errors?.join('; ') || 'validation failed'}`;
  return createToolErrorResult(toolCall, errorMsg, startTime);
}

/** Entry cache: kết quả + hạn tuyệt đối (undefined = không TTL). */
export interface ToolCacheEntry {
  result: ToolResult;
  expiryMs: number | undefined;
}

/** Before hook: trả FailedToolResult nếu bị block, undefined nếu cho chạy. */
export async function runBeforeToolCallHook(
  config: ToolExecutorConfig,
  toolCall: ToolCallData,
  actualArgs: Record<string, unknown>,
  context: ToolContext,
  signal: AbortSignal | undefined,
  startTime: number,
): Promise<FailedToolResult | undefined> {
  if (!config.beforeToolCall) return undefined;
  const before = await config.beforeToolCall(
    {
      toolCall: toolCall,
      args: actualArgs,
      round: context.round,
    },
    signal
  );
  if (before?.block) {
    return createToolErrorResult(
      toolCall,
      before.reason ?? 'Tool execution blocked by before hook',
      startTime
    );
  }
  return undefined;
}

/** Cache check: trả cached result nếu có (LRU touch + drop expired); undefined = miss. */
export function checkToolCache(
  cache: Map<string, ToolCacheEntry>,
  config: ToolExecutorConfig,
  toolCall: ToolCallData,
  actualArgs: Record<string, unknown>,
): ToolResult | undefined {
  if (!config.cacheEnabled) return undefined;
  const cacheKey = buildCacheKey(toolCall, actualArgs);
  const cachedEntry = cache.get(cacheKey);
  if (cachedEntry && !isCacheEntryExpired(cachedEntry)) {
    // LRU touch: re-insert so eviction order reflects last-used, not
    // first-inserted (Map iterates in insertion order).
    cache.delete(cacheKey);
    cache.set(cacheKey, cachedEntry);
    return cachedEntry.result;
  }
  if (cachedEntry) {
    // Expired: drop so it doesn't accumulate / block the key.
    cache.delete(cacheKey);
  }
  return undefined;
}

/** Cache store sau execute: readOnly → LRU set; mutating → clear cache. */
export function storeToolResultInCache(
  cache: Map<string, ToolCacheEntry>,
  config: ToolExecutorConfig,
  toolCall: ToolCallData,
  actualArgs: Record<string, unknown>,
  tool: ToolDefinition,
  result: ToolResult,
): void {
  if (!config.cacheEnabled) return;
  if (tool.readOnly === true) {
    // Only read-only tools are cached. A mutating tool (write/edit/bash...)
    // must never be served from cache — re-running it is the safe default.
    const cacheKey = buildCacheKey(toolCall, actualArgs);
    // LRU eviction: remove least-recently-used entry if at capacity
    const maxSize = config.cacheSize ?? DEFAULT_TOOL_CACHE_SIZE;
    if (maxSize !== 0 && cache.size >= maxSize) {
      const firstKey = cache.keys().next().value;
      if (firstKey !== undefined) {
        cache.delete(firstKey);
      }
    }
    cache.set(cacheKey, { result, expiryMs: computeExpiryMs(config.cacheTtlMs) });
  } else {
    // Mutating tool: invalidate the whole cache so any later read with
    // identical args observes the NEW state, not the pre-mutation result.
    cache.clear();
  }
}

export async function emitToolCallStart(
  emitter: EventEmitter | undefined,
  metadata: ToolExecutionMetadata,
  round?: number,
): Promise<void> {
  await emitter?.emit({
    type: 'tool:call:start',
    timestamp: Date.now(),
    // round was hardcoded to 0, so every tool event claimed to come from the
    // first round even mid-run.
    round: round ?? 0,
    toolName: metadata.toolName,
    toolCallId: metadata.toolCallId,
    arguments: metadata.arguments,
  } as any);
}

export async function emitToolCallEnd(
  emitter: EventEmitter | undefined,
  metadata: ToolExecutionMetadata,
  result: ToolResult,
  _isError: boolean,
  round?: number,
): Promise<void> {
  await emitter?.emit({
    type: 'tool:call:end',
    timestamp: Date.now(),
    round: round ?? 0,
    toolName: metadata.toolName,
    toolCallId: metadata.toolCallId,
    result,
  } as any);
}

export async function emitProgress(
  emitter: EventEmitter | undefined,
  metadata: ToolExecutionMetadata,
  update: ToolProgressUpdate
): Promise<void> {
  await emitter?.emit({
    type: 'tool:progress',
    timestamp: Date.now(),
    round: 0,
    toolName: metadata.toolName,
    toolCallId: metadata.toolCallId,
    partialResult: update.partialResult,
    details: update.details,
  } as any);
}

export async function emitToolError(
  emitter: EventEmitter | undefined,
  metadata: ToolExecutionMetadata,
  errorMessage: string,
  round?: number,
): Promise<void> {
  await emitter?.emit({
    type: 'tool:error',
    timestamp: Date.now(),
    round: round ?? 0,
    toolName: metadata.toolName,
    toolCallId: metadata.toolCallId,
    errorMessage,
  } as any);
}