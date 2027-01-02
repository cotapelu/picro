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
  ToolHandler,
} from './types.js';
import { EventEmitter } from '../events/event-emitter.js';
import { getLogger } from '../observability/logger.js';
import {
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_TOOL_CACHE_SIZE,
  createToolErrorResult,
  callWithRetry,
  combineSignals,
  normalizeToolResultContent,
  executeWithTimeout,
  checkToolCache,
  storeToolResultInCache,
  runBeforeToolCallHook,
  resolveExecutableTool,
  prepareToolArguments,
  validateToolArgs,
  emitToolCallStart,
  emitToolCallEnd,
  emitProgress,
  emitToolError,
} from './tool-executor-helpers.js';
const DEFAULT_TIMEOUT_MS = 30000;
const logger = getLogger('picro');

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
      cacheSize: config?.cacheSize ?? DEFAULT_TOOL_CACHE_SIZE,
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

  /** Execute a single tool call. */
  async execute(
    toolCall: ToolCallData,
    context: ToolContext,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const startTime = Date.now();

    const resolved = resolveExecutableTool(this.tools, toolCall, startTime);
    if (!resolved.ok) return resolved.result;
    const { tool, handler } = resolved;

    // Build metadata (keep original arguments for logging)
    const metadata: ToolExecutionMetadata = {
      toolName: toolCall.name,
      toolCallId: toolCall.id,
      arguments: toolCall.arguments,
    };

    // Prepare arguments (if tool defines prepareArguments)
    const prepared = await prepareToolArguments(toolCall, tool, context, startTime);
    if (!prepared.ok) return prepared.result;
    const actualArgs = prepared.args;

    // Validate tool arguments against schema if available (use prepared args)
    const invalidArgs = validateToolArgs(toolCall, tool, actualArgs, startTime);
    if (invalidArgs) return invalidArgs;

    // Before hook (use prepared args)
    const blocked = await runBeforeToolCallHook(this.config, toolCall, actualArgs, context, signal, startTime);
    if (blocked) return blocked;

    // Idempotency check - deduplicate tool calls on retry (only when LLM provides a key)
    const idempotencyKey = toolCall.idempotencyKey;
    const idempotentResult = idempotencyKey ? this.idempotencyStore.get(idempotencyKey) : undefined;
    if (idempotentResult) return idempotentResult; // cached result from previous execution

    // Cache check (use prepared args for cache key)
    const cachedResult = checkToolCache(this.cache, this.config, toolCall, actualArgs);
    if (cachedResult) return cachedResult;

    try {
      return await this._executeToolSuccessPath(
        toolCall, tool, handler, actualArgs, metadata, context, signal, startTime, idempotencyKey,
      );
    } catch (error: any) {
      return this._handleExecuteError(error, toolCall, actualArgs, metadata, context, signal, startTime);
    }
  }

  /**
   * Success path: emit start → execute (retry+timeout+combined signal) → normalize
   * → after hook → cache/idempotency store → emit end.
   */
  private async _executeToolSuccessPath(
    toolCall: ToolCallData,
    tool: ToolDefinition,
    handler: ToolHandler,
    actualArgs: Record<string, unknown>,
    metadata: ToolExecutionMetadata,
    context: ToolContext,
    signal: AbortSignal | undefined,
    startTime: number,
    idempotencyKey: string | undefined,
  ): Promise<SuccessfulToolResult> {
    // Emit tool call start
    await emitToolCallStart(this.emitter, metadata, context.round);

    // The executor timeout must ALSO abort the handler: rejecting the
    // promise alone left spawned processes (bash) running orphaned after
    // the model was already told "timeout". handlerContext carries a
    // combined signal (external abort OR executor-timeout abort).
    const handlerAbort = new AbortController();
    const handlerSignal = combineSignals(signal, context?.signal, handlerAbort.signal);
    const handlerContext = handlerSignal ? { ...context, signal: handlerSignal } : context;
    const rawResult = await this._runHandlerWithRetryAndTimeout(
      handler, actualArgs, handlerContext, metadata, toolCall, signal,
      () => handlerAbort.abort(),
    );

    const result: SuccessfulToolResult = {
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      content: normalizeToolResultContent(rawResult),
      executionTime: Date.now() - startTime,
      isError: false,
      metadata,
      terminate: false,
    };

    // After hook (success)
    const finalResult = await this._applyAfterHookSuccess(toolCall, actualArgs, result, metadata, context, signal);

    // Cache if enabled (use the same key as cache check)
    storeToolResultInCache(this.cache, this.config, toolCall, actualArgs, tool, finalResult);

    // Store in idempotency store for deduplication on retry (only if key provided)
    if (idempotencyKey) {
      this.idempotencyStore.set(idempotencyKey, finalResult);
    }

    await emitToolCallEnd(this.emitter, metadata, finalResult, false, context.round);
    return finalResult;
  }

  /** callWithRetry(executeWithTimeout(invoke+debugLog)) — đúng thứ tự retry/timeout/signal như cũ. */
  private async _runHandlerWithRetryAndTimeout(
    handler: ToolHandler,
    actualArgs: Record<string, unknown>,
    handlerContext: ToolContext,
    metadata: ToolExecutionMetadata,
    toolCall: ToolCallData,
    signal: AbortSignal | undefined,
    onTimeout: () => void,
  ): Promise<any> {
    return callWithRetry(
      async () =>
        executeWithTimeout(
          async () => this._invokeHandlerWithDebugLog(handler, actualArgs, handlerContext, metadata, toolCall),
          this.config.timeout,
          signal,
          onTimeout,
        ),
      signal,
      this.config.toolMaxRetries,
      this.config.toolRetryDelayMs
    ).catch((err: any) => {
      // Xem ghi chú ở executeInner: chỉ log khi PICRO_DEBUG_TOOLS.
      if (process.env["PICRO_DEBUG_TOOLS"]) {
        logger.error('ToolExecutor executeAfter retry caught error:', { tool: toolCall.name, error: err, args: actualArgs });
      }
      throw err;
    });
  }

  /** invokeHandler + debug log khi PICRO_DEBUG_TOOLS (lỗi được rethrow). */
  private async _invokeHandlerWithDebugLog(
    handler: ToolHandler,
    actualArgs: Record<string, unknown>,
    handlerContext: ToolContext,
    metadata: ToolExecutionMetadata,
    toolCall: ToolCallData,
  ): Promise<any> {
    try {
      return await this._invokeHandler(handler, actualArgs, handlerContext, metadata);
    } catch (e: any) {
      // Log thô chỉ khi bật PICRO_DEBUG_TOOLS: lỗi được rethrow và UI
      // đã hiển thị (dòng ✗ trong transcript); console.error vô điều
      // kiện làm bẩn timeline TUI giữa các frame (user report).
      if (process.env["PICRO_DEBUG_TOOLS"]) {
        logger.error('ToolExecutor executeInner caught error:', { tool: toolCall.name, error: e, args: actualArgs });
      }
      throw e;
    }
  }

  /** Gọi handler: có onProgress wrapper nếu handler nhận >2 tham số. */
  private async _invokeHandler(
    handler: ToolHandler,
    actualArgs: Record<string, unknown>,
    handlerContext: ToolContext,
    metadata: ToolExecutionMetadata,
  ): Promise<any> {
    // Check if the tool handler accepts an onProgress callback
    if (handler.length > 2) {
      // Create a wrapper for onProgress that emits events
      const onProgressWrapper = (update: ToolProgressUpdate) => {
        if (this.config.emitProgressUpdates !== false) {
          void emitProgress(this.emitter, metadata, update);
        }
        // Call original onProgress if provided, but don't return its value
        // We just call it for side effects
        return;
      };
      return await handler(actualArgs, handlerContext, onProgressWrapper);
    }
    // Tool handler doesn't accept onProgress, call it normally
    return await handler(actualArgs, handlerContext);
  }

  /** After hook (success): áp dụng result/isError/details/terminate — trả kết quả cuối. */
  private async _applyAfterHookSuccess(
    toolCall: ToolCallData,
    actualArgs: Record<string, unknown>,
    result: SuccessfulToolResult,
    metadata: ToolExecutionMetadata,
    context: ToolContext,
    signal: AbortSignal | undefined,
  ): Promise<SuccessfulToolResult> {
    if (!this.config.afterToolCall) return result;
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
    if (!after) return result;

    let updated = result;
    if (after.result !== undefined) {
      updated = {
        ...updated,
        content: typeof after.result === 'string'
          ? [{ type: 'text', text: after.result }]
          : after.result,
      };
    }
    if (after.isError) {
      updated = {
        ...updated,
        isError: true,
        error: after.errorMessage ?? 'Tool marked as error by after hook',
      } as any;
    }
    if (after.details) updated = { ...updated, metadata: { ...metadata, ...after.details } };
    if (after.terminate !== undefined) (updated as any).terminate = after.terminate;
    return updated;
  }

  /** Error path: FailedToolResult + after hook (error) + emit tool:error. */
  private async _handleExecuteError(
    error: any,
    toolCall: ToolCallData,
    actualArgs: Record<string, unknown>,
    metadata: ToolExecutionMetadata,
    context: ToolContext,
    signal: AbortSignal | undefined,
    startTime: number,
  ): Promise<FailedToolResult> {
    const errorMessage = error?.message ?? String(error);
    const result: FailedToolResult = createToolErrorResult(toolCall, errorMessage, startTime);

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

    await emitToolError(this.emitter, metadata, errorMessage, context.round);
    return result;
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

}
