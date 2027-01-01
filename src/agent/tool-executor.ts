// SPDX-License-Identifier: Apache-2.0

/**
 * Tool executor with timeout, caching, and hooks.
 * Different architecture: single entry point, internal timeout handling.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type {
  ToolDefinition,
  ToolContext,
  ToolResult,
  SuccessfulToolResult,
  FailedToolResult,
  ToolExecutionMetadata,
  ToolProgressUpdate,
  ToolExecutorConfig,
  ToolCallData,
  TextBlock,
  ImageBlock,
} from './types.js';
import { EventEmitter } from '../events/event-emitter.js';
import { retryDelayMs } from './retry-policy.js';
import { validateToolArguments } from '../llm/validation.js';
import { truncateHeadTail } from '../utils/text-truncate.js';
import { getLogger } from '../observability/logger.js';
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_RETRY_DELAY_MS = 500;
const STATUS_5XX_MIN = 500;
const STATUS_5XX_MAX = 600;
const RATE_LIMIT_STATUS = 429;
const logger = getLogger('picro');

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
function capToolText(text: string, maxChars: number = MAX_TOOL_TEXT_CHARS): string {
  return truncateHeadTail(text, maxChars).text;
}

/**
 * Manages tool registration and execution.
 * Handles timeouts, caching, idempotency, before/after hooks.
 */
export class ToolExecutor {
  private tools: Map<string, ToolDefinition> = new Map();
  private config: ToolExecutorConfig;
  /** Cache entry wraps the result with an optional absolute expiry timestamp. */
  private cache: Map<string, { result: ToolResult; expiryMs: number | undefined }> = new Map();
  /** Idempotency store: maps idempotencyKey -> ToolResult */
  private idempotencyStore: Map<string, ToolResult> = new Map();
  private emitter?: EventEmitter;

   constructor(config?: Partial<ToolExecutorConfig>) {
     this.config = {
       timeout: config?.timeout ?? DEFAULT_TIMEOUT_MS,
       cacheEnabled: config?.cacheEnabled ?? false,
      cacheSize: config?.cacheSize ?? 1000,
       cacheTtlMs: config?.cacheTtlMs,
       toolExecutionStrategy: config?.toolExecutionStrategy ?? 'parallel',
       emitter: config?.emitter,
       beforeToolCall: config?.beforeToolCall,
       afterToolCall: config?.afterToolCall,
       emitProgressUpdates: config?.emitProgressUpdates ?? false,
       toolMaxRetries: config?.toolMaxRetries ?? 1,
       toolRetryDelayMs: config?.toolRetryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
     };
     this.emitter = config?.emitter;
   }

  /**
   * Determine if an error is retryable.
   * Retryable: network errors, 5xx, 429, I/O transient errors.
   * Not retryable: aborts, validation, permission errors.
   */
  private _isRetryableError(error: any): boolean {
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
  private async _callWithRetry<T>(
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
        if (!this._isRetryableError(error)) throw error;
        // Max retries reached?
        const maxRetry = maxRetries ?? this.config.toolMaxRetries ?? 1;
        if (n >= maxRetry) throw error;
        // Delay with jitter (shared policy with LLM retries)
        const base = (baseDelayMs ?? this.config.toolRetryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
        const delay = retryDelayMs(n, { baseDelayMs: base });
        await new Promise(resolve => setTimeout(resolve, delay));
        return attempt(n + 1);
      }
    };
    return attempt(0);
  }

  /**
   * Register a single tool.
   */
  register(tool: ToolDefinition): void {
    if (this.tools.has(tool.name)) {
      logger.warn(`Tool '${tool.name}' is already registered, overwriting.`);
    }
    this.tools.set(tool.name, tool);
  }

  /**
   * Alias for register (legacy compatibility)
   */
  registerTool(tool: ToolDefinition): void {
    this.register(tool);
  }

  /**
   * Register multiple tools.
   */
  registerAll(tools: ToolDefinition[]): void {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  /**
   * Alias for registerAll
   */
  registerTools(tools: ToolDefinition[]): void {
    this.registerAll(tools);
  }

  /**
   * Check if a tool is available.
   */
  has(name: string): boolean {
    return this.tools.has(name);
  }

  /**
   * Alias for has
  getTool(name: string): ToolDefinition | undefined {
    return this.getDefinition(name);
  }
   */
  hasTool(name: string): boolean {
    return this.has(name);
  }

  /**
   * Remove a tool from the registry.
   *
   * Needed by the session's tool allowlist: registering is additive, so without
   * a removal path a tool that the user disabled stayed executable (and stayed in
   * the tool list advertised to the model) for the rest of the session.
   */
  unregister(name: string): boolean {
    const existed = this.tools.delete(name);
    if (existed) {
      // Drop cached results of the removed tool too, so re-enabling it later
      // cannot serve a stale entry.
      for (const key of this.cache.keys()) {
        if (key === `${name}:` || key.startsWith(`${name}:`)) {
          this.cache.delete(key);
        }
      }
    }
    return existed;
  }

  /**
   * Get all registered tool names.
   */
  getNames(): string[] {
    return Array.from(this.tools.keys());
  }

  /**
   * Alias for getNames (legacy)
   */
  getToolNames(): string[] {
    return this.getNames();
  }

  /**
   * Get tool definition by name.
   */
  getDefinition(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /**
   * Alias for getDefinition
   */
  getTool(name: string): ToolDefinition | undefined {
    return this.getDefinition(name);
  }

  /**
   * TTL helper: returns true when a cache entry has passed its absolute expiry.
   * Returns false when the entry has no TTL (expiryMs === undefined).
   */
  private _isCacheEntryExpired(entry: { result: ToolResult; expiryMs: number | undefined }): boolean {
    if (entry.expiryMs === undefined) return false;
    return Date.now() >= entry.expiryMs;
  }

  /**
   * Build the absolute expiry timestamp for a new cache entry, or undefined
   * when caching is TTL-less.
   */
  private _computeExpiryMs(): number | undefined {
    const ttl = this.config.cacheTtlMs;
    if (!ttl || ttl <= 0) return undefined;
    return Date.now() + ttl;
  }

   /**
    * Execute a single tool call.
    */
   async execute(
     toolCall: ToolCallData,
     context: ToolContext,
     signal?: AbortSignal
   ): Promise<ToolResult> {
     const startTime = Date.now();
     const tool = this.tools.get(toolCall.name);

     if (!tool) {
       return this.createErrorResult(toolCall, `Tool '${toolCall.name}' not found`, startTime);
     }
     // A tool can legitimately be registered as metadata-only (e.g. via
     // AgentSession.setActiveToolsByName, which copies a metadata-only
     // ToolDefinition into the executor). Such an entry can overwrite a
     // previously-registered executable tool in ToolExecutor.register(),
     // leaving a definition without a handler. Return a controlled error
     // instead of crashing inside executeWithTimeout().
     if (!tool.handler) {
       return this.createErrorResult(
         toolCall,
         `Tool '${toolCall.name}' has no handler registered (metadata-only definition)`, startTime
       );
     }
     const handler = tool.handler;

     // Build metadata (keep original arguments for logging)
     const metadata: ToolExecutionMetadata = {
       toolName: toolCall.name,
       toolCallId: toolCall.id,
       arguments: toolCall.arguments,
     };

     // Prepare arguments (if tool defines prepareArguments)
     let actualArgs = toolCall.arguments;
     if (tool.prepareArguments) {
       try {
         actualArgs = await tool.prepareArguments(toolCall.arguments, context);
       } catch (error: any) {
         const errorMsg = error?.message ?? String(error);
         return this.createErrorResult(toolCall, `prepareArguments failed: ${errorMsg}`, startTime);
       }
     }

     // Validate tool arguments against schema if available (use prepared args)
     if (tool.parameters) {
       const validation = validateToolArguments(tool.parameters, actualArgs);
       if (!validation.valid) {
         const errorMsg = `Invalid arguments for tool '${toolCall.name}': ${validation.errors?.join('; ') || 'validation failed'}`;
         return this.createErrorResult(toolCall, errorMsg, startTime);
       }
     }

     // Before hook (use prepared args)
     if (this.config.beforeToolCall) {
       const before = await this.config.beforeToolCall(
         {
           toolCall: toolCall,
           args: actualArgs,
           round: context.round,
         },
         signal
       );
       if (before?.block) {
         return this.createErrorResult(
           toolCall,
           before.reason ?? 'Tool execution blocked by before hook',
           startTime
         );
       }
     }

     // Idempotency check - deduplicate tool calls on retry
     // Only apply when LLM explicitly provides an idempotencyKey (indicating a retry)
     const idempotencyKey = toolCall.idempotencyKey;
     if (idempotencyKey) {
       const idempotentResult = this.idempotencyStore.get(idempotencyKey);
       if (idempotentResult) {
         // Return cached result from previous execution
         return idempotentResult;
       }
     }

      // Cache check (use prepared args for cache key)
      if (this.config.cacheEnabled) {
        const cacheKey = this.buildCacheKey(toolCall, actualArgs);
        const cachedEntry = this.cache.get(cacheKey);
        if (cachedEntry && !this._isCacheEntryExpired(cachedEntry)) {
          // LRU touch: re-insert so eviction order reflects last-used, not
          // first-inserted (Map iterates in insertion order).
          this.cache.delete(cacheKey);
          this.cache.set(cacheKey, cachedEntry);
          return cachedEntry.result;
        }
        if (cachedEntry) {
          // Expired: drop so it doesn't accumulate / block the key.
          this.cache.delete(cacheKey);
        }
      }

     try {
       // Emit tool call start
       await this.emitToolCallStart(metadata, context.round);

        // Execute with retry, timeout, and signal (use prepared args).
        // The executor timeout must ALSO abort the handler: rejecting the
        // promise alone left spawned processes (bash) running orphaned after
        // the model was already told "timeout". handlerContext carries a
        // combined signal (external abort OR executor-timeout abort).
        const handlerAbort = new AbortController();
        const handlerSignal = this._combineSignals(signal, context?.signal, handlerAbort.signal);
        const handlerContext = handlerSignal ? { ...context, signal: handlerSignal } : context;
        const rawResult = await this._callWithRetry(
         async () =>
           this.executeWithTimeout(
             async () => {
               try {
                 // Check if the tool handler accepts an onProgress callback
                 if (handler.length > 2) {
                   // Create a wrapper for onProgress that emits events
                   const onProgressWrapper = (update: ToolProgressUpdate) => {
                     if (this.config.emitProgressUpdates !== false) {
                       void this.emitProgress(metadata, update);
                     }
                     // Call original onProgress if provided, but don't return its value
                     // We just call it for side effects
                     return;
                   };
                    return await handler(actualArgs, handlerContext, onProgressWrapper);
                  } else {
                    // Tool handler doesn't accept onProgress, call it normally
                    return await handler(actualArgs, handlerContext);
                  }
               } catch (e: any) {
                 // Log thô chỉ khi bật PICRO_DEBUG_TOOLS: lỗi được rethrow và UI
                 // đã hiển thị (dòng ✗ trong transcript); console.error vô điều
                 // kiện làm bẩn timeline TUI giữa các frame (user report).
                 if (process.env.PICRO_DEBUG_TOOLS) {
                   logger.error('ToolExecutor executeInner caught error:', { tool: toolCall.name, error: e, args: actualArgs });
                 }
                 throw e;
               }
              },
              this.config.timeout,
              signal,
              () => handlerAbort.abort(),
            ),
          signal,
          this.config.toolMaxRetries,
          this.config.toolRetryDelayMs
       ).catch((err: any) => {
         // Xem ghi chú ở executeInner: chỉ log khi PICRO_DEBUG_TOOLS.
         if (process.env.PICRO_DEBUG_TOOLS) {
           logger.error('ToolExecutor executeAfter retry caught error:', { tool: toolCall.name, error: err, args: actualArgs });
         }
         throw err;
       });

       // Convert rawResult to (TextBlock|ImageBlock)[] or string
       let resultContent: string | (TextBlock | ImageBlock)[];
       if (typeof rawResult === 'string') {
         resultContent = [{ type: 'text', text: capToolText(rawResult) }];
       } else if (Array.isArray(rawResult) && rawResult.every(item => item.type === 'text' || item.type === 'image')) {
         resultContent = rawResult.map((item: any) =>
           item?.type === 'text' && typeof item.text === 'string'
             ? { ...item, text: capToolText(item.text) }
             : item
         );
       } else {
         resultContent = [{ type: 'text', text: capToolText(this.normalizeResult(rawResult)) }];
       }

       let result: SuccessfulToolResult = {
         toolCallId: toolCall.id,
         toolName: toolCall.name,
         content: resultContent,
         executionTime: Date.now() - startTime,
         isError: false,
         metadata,
         terminate: false,
       };

       // After hook (success)
       if (this.config.afterToolCall) {
         const after = await this.config.afterToolCall(
           {
             toolCall: toolCall,
             args: actualArgs,
             result,
             isError: false,
             round: context.round,
           },
           signal
         );
         if (after) {
           if (after.result !== undefined) {
             result.content = typeof after.result === 'string'
               ? [{ type: 'text', text: after.result }]
               : after.result;
           }
           if (after.isError) {
             result = {
               ...result,
               isError: true,
               error: after.errorMessage ?? 'Tool marked as error by after hook',
             } as any;
           }
           if (after.details) result.metadata = { ...metadata, ...after.details };
           if (after.terminate !== undefined) (result as any).terminate = after.terminate;
         }
       }

        // Cache if enabled (use the same key as cache check)
        if (this.config.cacheEnabled) {
          if (tool.readOnly === true) {
            // Only read-only tools are cached. A mutating tool (write/edit/bash...)
            // must never be served from cache — re-running it is the safe default.
            const cacheKey = this.buildCacheKey(toolCall, actualArgs);
            // LRU eviction: remove least-recently-used entry if at capacity
            const maxSize = this.config.cacheSize ?? 1000;
            if (maxSize !== 0 && this.cache.size >= maxSize) {
              const firstKey = this.cache.keys().next().value;
              if (firstKey !== undefined) {
                this.cache.delete(firstKey);
              }
            }
            this.cache.set(cacheKey, { result, expiryMs: this._computeExpiryMs() });
          } else {
            // Mutating tool: invalidate the whole cache so any later read with
            // identical args observes the NEW state, not the pre-mutation result.
            this.cache.clear();
          }
        }

       // Store in idempotency store for deduplication on retry (only if key provided)
       if (idempotencyKey) {
         this.idempotencyStore.set(idempotencyKey, result);
       }

       await this.emitToolCallEnd(metadata, result, false, context.round);
       return result;
     } catch (error: any) {
       const errorMessage = error?.message ?? String(error);
       const result: FailedToolResult = {
         toolCallId: toolCall.id,
         toolName: toolCall.name,
         error: errorMessage,
         executionTime: Date.now() - startTime,
         isError: true,
         metadata,
       };

       // After hook (error)
       if (this.config.afterToolCall) {
         const after = await this.config.afterToolCall(
           {
             toolCall: toolCall,
             args: actualArgs,
             result,
             isError: true,
             round: context.round,
           },
           signal
         );
         if (after) {
           if (after.result !== undefined) (result as any).result = after.result;
           if (after.errorMessage !== undefined) (result as any).error = after.errorMessage;
           if (after.details) result.metadata = { ...metadata, ...after.details };
           if (after.terminate !== undefined) (result as any).terminate = after.terminate;
         }
       }

       await this.emitToolError(metadata, errorMessage, context.round);
       return result;
     }
   }

  /**
   * Execute multiple tool calls.
   */
  async executeAll(
    toolCalls: ToolCallData[],
    context: ToolContext,
    signal?: AbortSignal
  ): Promise<ToolResult[]> {
    if (toolCalls.length === 0) {
      return [];
    }

    // Determine execution mode: if global sequential OR any tool has executionMode 'sequential', use sequential
    const forceSequential = this.config.toolExecutionStrategy === 'sequential' ||
      toolCalls.some(call => {
        const tool = this.tools.get(call.name);
        return tool?.executionMode === 'sequential';
      });

    if (forceSequential) {
      const results: ToolResult[] = [];
      for (const call of toolCalls) {
        if (signal?.aborted) {
          break;
        }
        const result = await this.execute(call, context, signal);
        results.push(result);
      }
      return results;
    }

    // Parallel execution
    const promises = toolCalls.map((call) => this.execute(call, context, signal));
    return Promise.all(promises);
  }

  /**
   * Clear the internal cache.
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Clear the idempotency store.
   */
  clearIdempotencyStore(): void {
    this.idempotencyStore.clear();
  }

  /**
   * Get the idempotency store size (for testing/monitoring).
   */
  getIdempotencyStoreSize(): number {
    return this.idempotencyStore.size;
  }

  /**
   * Clear all tools (for testing).
   */
  reset(): void {
    this.tools.clear();
    this.cache.clear();
    this.idempotencyStore.clear();
  }

  // ============================================================================
  // Private helpers
  // ============================================================================

  private createErrorResult(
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

  private buildCacheKey(toolCall: ToolCallData, actualArgs: Record<string, unknown>): string {
    return `${toolCall.name}:${JSON.stringify(actualArgs)}`;
  }

  /**
   * Combine multiple AbortSignals into one. Returns undefined when none are
   * present, the single signal when only one exists (no wrapper overhead), or
   * a controller-backed signal that fires when ANY input aborts.
   */
  private _combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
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

  private normalizeResult(result: unknown): string {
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

  private async executeWithTimeout<T>(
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

  private async emitToolCallStart(
    metadata: ToolExecutionMetadata,
    round?: number,
  ): Promise<void> {
    await this.emitter?.emit({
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

  private async emitToolCallEnd(
    metadata: ToolExecutionMetadata,
    result: ToolResult,
    isError: boolean,
    round?: number,
  ): Promise<void> {
    await this.emitter?.emit({
      type: 'tool:call:end',
      timestamp: Date.now(),
      round: round ?? 0,
      toolName: metadata.toolName,
      toolCallId: metadata.toolCallId,
      result,
    } as any);
  }

  private async emitProgress(
    metadata: ToolExecutionMetadata,
    update: ToolProgressUpdate
  ): Promise<void> {
    await this.emitter?.emit({
      type: 'tool:progress',
      timestamp: Date.now(),
      round: 0,
      toolName: metadata.toolName,
      toolCallId: metadata.toolCallId,
      partialResult: update.partialResult,
      details: update.details,
    } as any);
  }

  private async emitToolError(
    metadata: ToolExecutionMetadata,
    errorMessage: string,
    round?: number,
  ): Promise<void> {
    await this.emitter?.emit({
      type: 'tool:error',
      timestamp: Date.now(),
      round: round ?? 0,
      toolName: metadata.toolName,
      toolCallId: metadata.toolCallId,
      errorMessage,
    } as any);
  }
}
