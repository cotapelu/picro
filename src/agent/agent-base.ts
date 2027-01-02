// SPDX-License-Identifier: Apache-2.0

/**
 * Agent: main public API.
 * Different design: separates concerns with AgentLoop.
 */
// max-lines: Agent base class ~1040 dòng — facade public API tách concern sang
// AgentLoop; chia nhỏ tiếp là refactor task riêng (L3). Rule vẫn bật toàn repo.
/* eslint-disable complexity, max-lines, @typescript-eslint/no-explicit-any */

import type {
  ConversationTurn,
  AgentConfig,
  AgentRuntimeState,
  AgentRunResult,
  AgentTool,
  LoopStrategy,
  LLMResponse,
  ToolHandler,
  ToolRegistry,
  QueueMode,
  ToolDefinition,
} from "./types.js";
import { EventEmitter } from "../events/event-emitter.js";
import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  isRetryableLLMError,
  retryDelayFor,
  abortableSleep,
} from "./retry-policy.js";
import { ToolExecutor } from "./tool-executor.js";
import { DEFAULT_TOOL_CACHE_SIZE } from "./tool-executor-helpers.js";
import { ContextBuilder } from "./context-manager.js";
import { AgentLoop } from "./agent-loop.js";
import { LoopStrategyFactory } from "./loop-strategy.js";
import { MessageQueue } from "./message-queue.js";

// Import from llm
import { complete, stream, type Model, type Context, type Tool } from "../llm/index.js";
import { getLogger } from '../observability/logger.js';
const DEFAULT_TOOL_TIMEOUT_MS = 30000;
const logger = getLogger('picro');

/**
 * Agent orchestrates AI interactions with tools.
 */
/**
 * The provider's complete() returns content already joined into a string
 * plus a separate toolCalls array. Tolerate the raw block-array shape too
 * (some providers/tests return content as blocks): concatenate text +
 * thinking and extract toolCall blocks.
 */
function normalizeLLMResult(result: any) {
  let textContent: string;
  let toolCalls: any[];
  if (typeof result.content === 'string') {
    textContent = result.content;
    toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
  } else if (Array.isArray(result.content)) {
    textContent = result.content
      .filter((c: any) => c.type === 'text' || c.type === 'thinking')
      .map((c: any) => c.text ?? c.thinking)
      .join('');
    // Prefer the explicit array, but only when it actually carries calls:
    // `toolCalls: []` is an ambiguous "no separate array supplied" signal
    // (legacy setLLMProvider providers return blocks + an empty array), so it
    // must not shadow the inline toolCall blocks — that would silently stop
    // the agent from calling tools without any error.
    const inlineToolCalls = result.content
      .filter((c: any) => c.type === 'toolCall')
      .map((c: any) => ({ id: c.id, name: c.name, arguments: c.arguments }));
    const explicitToolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
    toolCalls = explicitToolCalls.length > 0 ? explicitToolCalls : inlineToolCalls;
  } else {
    textContent = String(result.content ?? '');
    toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
  }
  return {
    content: textContent,
    stopReason: result.stopReason ?? "stop",
    usage: result.usage,
    toolCalls,
    errorMessage: result.errorMessage,
  };
}

export class AgentBase {
  // ============================================================================
  // Properties (all declared before methods)
  // ============================================================================

  private readonly config: AgentConfig;
  private readonly emitter: EventEmitter;
  private toolExecutor!: ToolExecutor;
  private contextBuilder?: ContextBuilder | null;
  private strategy!: LoopStrategy;
  private runner!: AgentLoop;
  private steeringQueue!: MessageQueue;
  private followUpQueue!: MessageQueue;
  private model?: Model;
  private llmComplete?: (
    context: Context,
    options?: any,
  ) => Promise<LLMResponse>;
  private llmStream?: (
    context: Context,
    options?: any,
  ) => AsyncIterable<any> | Promise<AsyncIterable<any>>;
  private _currentRunIdlePromise: Promise<void> | null = null;
  private toolRegistry: ToolRegistry = {};
  private tools: AgentTool[];

  /**
   * Constructs a new Agent instance.
   * @param model - The AI model configuration.
   * @param tools - Array of tool definitions.
   * @param config - Optional configuration (maxRounds, verbose, etc.).
   */
  constructor(
    model?: Model,
    tools: AgentTool[] = [],
    config: AgentConfig = { maxRounds: 10 },
  ) {
    this.model = model;
    this.tools = tools.map(tool => ({
      ...tool,
      parameters: tool.parameters ?? {},
    }));
    this.config = this._resolveConfig(config);
    // Provide setModel callback for dynamic model changes from prepareNextTurn
    this.config.setModel = (model: Model) => this.setModel(model);
    this.emitter = this.config.enableLogging
      ? this.createLogger(this.config.verbose ?? false)
      : new EventEmitter();

    this._initToolExecutor();
    this._registerProvidedTools();
    this._initContextBuilder(model);
    this._initStrategy();
    this._initQueues();
    this._initRunner();

    // Set model if provided
    if (model) {
      this.setModel(model);
    }
  }

  /**
   * Khởi tạo ToolExecutor từ config; đăng ký handler legacy từ config.executor.handlers.
   */
  private _initToolExecutor(): void {
    this.toolExecutor = new ToolExecutor({
      timeout: this.config.toolTimeout ?? DEFAULT_TOOL_TIMEOUT_MS,
      cacheEnabled: this.config.cacheResults ?? false,
      cacheSize: 1000,
      toolExecutionStrategy: this.config.toolExecutionStrategy ?? 'parallel',
      toolMaxRetries: this.config.toolMaxRetries,
      toolRetryDelayMs: this.config.toolRetryDelayMs,
      emitter: this.emitter, // Pass emitter for tool execution events
    });
    // Register any handlers from legacy executor config
    if (this.config.executor?.handlers) {
      for (const [name, handler] of Object.entries(this.config.executor.handlers)) {
        (this.toolRegistry as any)[name] = handler;
        this.toolExecutor.register({
          name,
          description: "",
          parameters: {},
          handler: handler,
        });
      }
    }
  }

  /**
   * Đăng ký các tool được cung cấp (chỉ register nếu có handler).
   */
  private _registerProvidedTools(): void {
    for (const tool of this.tools) {
      // Only register if a handler is present
      const anyTool = tool as any;
      if (anyTool.handler) {
        // Also add to toolRegistry for legacy checks if needed
        (this.toolRegistry as any)[tool.name] = anyTool.handler as ToolHandler;
        const toolDef: ToolDefinition = {
          name: tool.name,
          description: tool.description || "",
          parameters: tool.parameters || {},
          handler: anyTool.handler as ToolHandler,
          executionMode: tool.executionMode,
          prepareArguments: anyTool.prepareArguments,
        };
        // Preserve readOnly so the executor knows whether this tool's results
        // are cache-safe (read-only) or must invalidate the cache (mutating).
        if (anyTool.readOnly !== undefined) {
          (toolDef as any).readOnly = anyTool.readOnly;
        }
        this.toolExecutor.register(toolDef);
      }
    }
  }

  /**
   * Tạo context builder (undefined khi convertToLlm owns message conversion).
   */
  private _initContextBuilder(model?: Model): void {
    this.contextBuilder = this._createContextBuilder(model) ?? undefined;
  }

  /**
   * Chọn loop strategy theo config.
   */
  private _initStrategy(): void {
    let strategyName:
      | "react"
      | "plan-solve"
      | "reflection"
      | "simple"
      | "self-refine";
    if (this.config.loopStrategy) {
      strategyName = this.config.loopStrategy;
    } else {
      strategyName =
        this.config.toolExecutionMode === "sequential" ? "simple" : "react";
    }
    this.strategy = LoopStrategyFactory.create(strategyName);
  }

  /**
   * Tạo steering/followUp queues (map queueMode sang mode nội bộ).
   */
  private _initQueues(): void {
    const mapQueue = (mode: QueueMode) =>
      mode === "all" ? "drain-all" : "dequeue-one";
    this.steeringQueue = new MessageQueue(
      mapQueue(this.config.queueMode ?? "all"),
    );
    this.followUpQueue = new MessageQueue(
      mapQueue(this.config.followUpMode ?? "all"),
    );
  }

  /**
   * Tạo runner – pass wrappers that forward to the current llmComplete/llmStream providers.
   */
  private _initRunner(): void {
    this.runner = new AgentLoop(
      this.config,
      this.emitter,
      this.toolExecutor,
      this.contextBuilder ?? null,
      this.strategy,
      async (context: Context, options?: any): Promise<LLMResponse> => {
        if (!this.llmComplete) throw new Error("LLM provider not set");
        return this.llmComplete(context, options);
      },
      async (context: Context, options?: any): Promise<AsyncIterable<any>> => {
        if (!this.llmStream) throw new Error("LLM stream provider not set");
        // llmStream may return AsyncIterable directly or a Promise of it.
        return this.llmStream(context, options) as Promise<AsyncIterable<any>>;
      },
      this.tools,
    );
  }

  /** Get the underlying AgentLoop (for metrics, advanced control) */
  public getRunner(): AgentLoop {
    return this.runner;
  }

  /**
   * Convert agent's Tool metadata to llm's Tool format.
   * Dormant: production không gọi trực tiếp, nhưng test white-box khóa hành vi.
   */
  protected _convertToolsToLlm(tools: AgentTool[]): Tool[] {
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description || "",
      parameters: tool.parameters || {},
    }));
  }

  // LLM call implementations using src/llm
  private _isRetryableError(err: any): boolean {
    // Thin wrapper kept for backward compatibility (tests hit this path).
    return isRetryableLLMError(err);
  }

  private async _callWithRetry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const maxRetries = this.config.maxRetries ?? DEFAULT_MAX_RETRIES;
    const baseDelayMs = this.config.retryDelayMs ?? DEFAULT_BASE_DELAY_MS;
    const maxDelayMs = this.config.maxRetryDelayMs ?? DEFAULT_MAX_DELAY_MS;
    let lastError: any;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        return await fn();
      } catch (err: any) {
        lastError = err;
        // Convert AbortError to a standard abort signal
        if (err?.name === 'AbortError') throw new Error('Aborted', { cause: err });
        if (attempt === maxRetries) break;
        if (!this._isRetryableError(err)) break;
        if (signal?.aborted) throw new Error('Aborted', { cause: err });
        // attempt is 0-based for the retry that just failed; attempt+1 is the retry number (1-based).
        const delay = retryDelayFor(attempt + 1, err, { baseDelayMs, maxDelayMs });
        await abortableSleep(delay, signal);
      }
    }
    throw lastError;
  }

  private _llmComplete = async (
    context: Context,
    options?: any,
  ): Promise<LLMResponse> => {
    if (!this.model) throw new Error("Model not set");
    const signal = options?.signal;
    const model = this.model; // capture to avoid undefined during retries
    return this._callWithRetry(async () => {
      const llmOptions: any = { ...options };
      if (this.config.getApiKey) {
        const apiKey = await this.config.getApiKey(model.provider);
        if (apiKey) llmOptions.apiKey = apiKey;
      }
      const result = await complete(model, context, llmOptions);
      return normalizeLLMResult(result);
    }, signal);
  };

  private _llmStream = async (
    context: Context,
    options?: any,
  ): Promise<AsyncIterable<any>> => {
    if (!this.model) throw new Error("Model not set");
    const model = this.model;
    // No inner retry here: the agent loop's stream path (AgentLoop.executeLoop)
    // already retries pre-first-token failures with backoff, circuit breaking
    // and auto_retry_start events. Retrying here too would double the attempts.
    const llmOptions: any = { ...options };
    if (this.config.getApiKey) {
      const apiKey = await this.config.getApiKey(model.provider);
      if (apiKey) llmOptions.apiKey = apiKey;
    }
    return stream(model, context, llmOptions);
  };

  private _resolveConfig(input: Partial<AgentConfig>): AgentConfig {
    return {
      maxRounds: input.maxRounds ?? 10,
      toolTimeout: input.toolTimeout ?? DEFAULT_TOOL_TIMEOUT_MS,
      cacheResults: input.cacheResults ?? true,
      enableLogging: input.enableLogging ?? false,
      verbose: input.verbose ?? false,
      toolExecutionMode:
        input.toolExecutionMode ?? input.toolExecutionStrategy ?? "sequential",
      queueMode:
        input.queueMode ??
        (input.steeringMode === "all"
          ? "all"
          : input.steeringMode === "one-at-a-time"
            ? "one-at-a-time"
            : "all"),
      followUpMode: input.followUpMode ?? input.queueMode ?? "all",
      convertToLlm: input.convertToLlm,
      getApiKey: input.getApiKey,
      shouldStopAfterTurn: input.shouldStopAfterTurn,
      onBeforeToolCall: input.onBeforeToolCall,
      onAfterToolCall: input.onAfterToolCall,
      onTurnEnd: input.onTurnEnd,
      reasoningLevel: input.reasoningLevel,
      thinkingBudgets: input.thinkingBudgets,
      transformContext: input.transformContext,
      compaction: input.compaction,
      contextBuilder: input.contextBuilder,
      executor: input.executor,
      loopStrategy: input.loopStrategy,
      debug: input.debug,
      sessionId: input.sessionId,
      maxRetries: input.maxRetries,
      retryDelayMs: input.retryDelayMs,
    };
  }

  /** Prepare model for llm functions */
  private _prepareModel(model: Model): Model {
    return {
      id: model.id || model.name,
      name: model.name || model.id,
      api: "openai-completions",
      provider: (model as any).provider || "openai",
      baseUrl: (model as any).baseUrl || "",
      reasoning: (model as any).reasoning || false,
      input: (model as any).input || ["text"],
      cost: (model as any).cost || {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      },
      contextWindow: (model as any).contextWindow,
      maxTokens: (model as any).maxTokens,
    };
  }

  // ============================================================================
  // Public API
  // ============================================================================

  /**
   * Subscribe to all agent events.
   */
  subscribe(handler: (event: any) => Promise<void> | void): () => void {
    return this.emitter.onAny(handler);
  }

  /**
   * Get current runtime state.
   */
  getState(): Readonly<AgentRuntimeState> {
    return this.runner.getState();
  }

  /**
   * Get current loop strategy.
   */
  getStrategy(): LoopStrategy {
    return this.strategy;
  }

  /**
   * Get configured max rounds.
   */
  getMaxRounds(): number {
    return this.config.maxRounds;
  }

  /**
   * Get the event emitter.
   */
  getEmitter(): EventEmitter {
    return this.emitter;
  }

  /**
   * Register a new tool dynamically.
   */
  registerTool(tool: ToolDefinition): void {
    this.toolExecutor.register(tool);
    // Add to tools array for LLM context, replacing if exists
    const existingIndex = this.tools.findIndex(t => t.name === tool.name);
    const toolMeta: AgentTool = {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? {},
      executionMode: tool.executionMode,
    };
    if (existingIndex >= 0) {
      this.tools[existingIndex] = toolMeta;
    } else {
      this.tools.push(toolMeta);
    }
  }

  /**
   * Remove a tool: its executor entry and the metadata entry that is advertised
   * to the LLM. Returns true when the tool was registered.
   */
  unregisterTool(name: string): boolean {
    const removed = (this.toolExecutor as any).unregister?.(name) ?? false;
    const index = this.tools.findIndex((t) => t.name === name);
    if (index >= 0) {
      this.tools.splice(index, 1);
    }
    return removed || index >= 0;
  }

  /**
   * Get all registered tools (for LLM context).
   */
  getTools(): AgentTool[] {
    return this.tools;
  }

  /**
   * Get all available tool names.
   */
  getToolNames(): string[] {
    return this.toolExecutor.getNames();
  }

  /**
   * Check if a tool is registered.
   */
  hasTool(name: string): boolean {
    return this.toolExecutor.has(name);
  }

  /** (legacy) Set LLM provider using old signature; wraps into llmComplete */
  setLLMProvider(
    provider: (
      prompt: string,
      tools: any[],
      options?: any,
    ) => Promise<LLMResponse>,
  ): void {
    this.llmComplete = async (context: Context, options?: any) => {
      const prompt = context.messages.map((m) => (m as any).content).join(""); // simplistic
      const toolDefs = context.tools || [];
      return provider(prompt, toolDefs, options);
    };
  }

  /** (legacy) Set stream provider using old signature; wraps into llmStream */
  setStreamProvider(
    provider: (
      prompt: string,
      tools: any[],
      options?: any,
    ) => AsyncIterable<any> | Promise<AsyncIterable<any>>,
  ): void {
    this.llmStream = async (context: Context, options?: any) => {
      const prompt = context.messages.map((m) => (m as any).content).join("");
      const toolDefs = context.tools || [];
      return provider(prompt, toolDefs, options);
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
    if (this.runner.getState().isRunning) {
      throw new Error("Agent is already running");
    }

    if (!this.llmComplete) {
      throw new Error(
        "LLM provider not set. Provide a model or setModel() first.",
      );
    }

    const turns: ConversationTurn[] =
      typeof arg === "string"
        ? [
            {
              role: "user",
              content: [{ type: "text", text: arg }],
              timestamp: Date.now(),
            },
          ]
        : arg;


    // Track completion for waitForIdle()
    const p = this.execute(turns, signal);
    const idle = p.then(() => undefined);
    this._currentRunIdlePromise = idle;
    void p.finally(() => {
      if (this._currentRunIdlePromise === idle)
        this._currentRunIdlePromise = null;
    });
    return p;
  }

  /**
   * Resume execution from the current state.
   * Used after steering/follow-up messages have been queued.
   * @param signal - Optional AbortSignal to cancel execution.
   * @returns A promise that resolves with the final result.
   */
  private resolveResumeInitialTurns(lastTurn: ConversationTurn): ConversationTurn[] {
    if (lastTurn.role !== "assistant") {
      // Continue with empty initial turns (uses existing history)
      return [];
    }
    // Check steering queue first, then follow-up queue.
    if (this.steeringQueue.hasPending) {
      return this.steeringQueue.drainAll();
    }
    if (this.followUpQueue.hasPending) {
      return this.followUpQueue.drainAll();
    }
    throw new Error(
      "Cannot resume: last message is assistant and no queued messages",
    );
  }

  async resume(signal?: AbortSignal): Promise<AgentRunResult> {
    if (this.runner.getState().isRunning) {
      throw new Error("Agent is already running");
    }

    if (!this.llmComplete) {
      throw new Error(
        "LLM provider not set. Provide a model or setModel() first.",
      );
    }

    const state = this.runner.getState();
    const lastTurn = state.history[state.history.length - 1];

    if (!lastTurn) {
      throw new Error("No conversation history to resume from");
    }

    const initialTurns = this.resolveResumeInitialTurns(lastTurn);

    // Track completion for waitForIdle()
    const p = this.runner.resume(
      initialTurns,
      this.steeringQueue,
      this.followUpQueue,
      signal,
    );
    const idle = p.then(() => undefined);
    this._currentRunIdlePromise = idle;
    void p.finally(() => {
      if (this._currentRunIdlePromise === idle)
        this._currentRunIdlePromise = null;
    });
    return p;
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
    if (this.runner.getState().isRunning) {
      throw new Error("Agent is already running");
    }

    if (!this.llmStream) {
      throw new Error(
        "LLM stream provider not set. Provide a model or setModel() first.",
      );
    }

    const userTurn: ConversationTurn = {
      role: "user",
      content: [{ type: "text", text: prompt }],
      timestamp: Date.now(),
    };

    // Track completion for waitForIdle()
    let resolveIdle!: () => void;
    const idlePromise = new Promise<void>((resolve) => {
      resolveIdle = resolve;
    });
    this._currentRunIdlePromise = idlePromise;
    try {
      const result = yield* this.streamExecute([userTurn], signal);
      return result;
    } finally {
      resolveIdle();
      if (this._currentRunIdlePromise === idlePromise)
        this._currentRunIdlePromise = null;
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
    if (this.runner.getState().isRunning) {
      throw new Error("Agent is already running");
    }
    if (!this.llmStream) {
      throw new Error(
        "LLM stream provider not set. Provide a model or setModel() first.",
      );
    }
    const turns: ConversationTurn[] =
      typeof arg === "string"
        ? [
            {
              role: "user",
              content: [{ type: "text", text: arg }],
              timestamp: Date.now(),
            },
          ]
        : arg;

    let resolveIdle!: () => void;
    const idlePromise = new Promise<void>((resolve) => {
      resolveIdle = resolve;
    });
    this._currentRunIdlePromise = idlePromise;
    try {
      return yield* this.streamExecute(turns, signal);
    } finally {
      resolveIdle();
      if (this._currentRunIdlePromise === idlePromise)
        this._currentRunIdlePromise = null;
    }
  }

  /**
   * Resume with streaming. Streaming twin of resume(): keeps the previous
   * state (resetState=false) so queued steering/follow-up turns continue the
   * existing history instead of starting a fresh one.
   */
  async *resumeStream(signal?: AbortSignal): AsyncGenerator<any, AgentRunResult> {
    if (this.runner.getState().isRunning) {
      throw new Error("Agent is already running");
    }
    if (!this.llmStream) {
      throw new Error(
        "LLM stream provider not set. Provide a model or setModel() first.",
      );
    }

    const state = this.runner.getState();
    const lastTurn = state.history[state.history.length - 1];
    if (!lastTurn) {
      throw new Error("No conversation history to resume from");
    }

    let initialTurns: ConversationTurn[];
    if (lastTurn.role === "assistant") {
      if (this.steeringQueue.hasPending) {
        initialTurns = this.steeringQueue.drainAll();
      } else if (this.followUpQueue.hasPending) {
        initialTurns = this.followUpQueue.drainAll();
      } else {
        throw new Error(
          "Cannot resume: last message is assistant and no queued messages",
        );
      }
    } else {
      initialTurns = [];
    }

    let resolveIdle!: () => void;
    const idlePromise = new Promise<void>((resolve) => {
      resolveIdle = resolve;
    });
    this._currentRunIdlePromise = idlePromise;
    try {
      return yield* this.streamExecute(initialTurns, signal, false);
    } finally {
      resolveIdle();
      if (this._currentRunIdlePromise === idlePromise)
        this._currentRunIdlePromise = null;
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

  /**
   * Set the model for the agent.
   * Updates the LLM providers for both streaming and non-streaming calls.
   * @param model - The model to use, or undefined to clear.
   */
  setModel(model: Model | undefined): void {
    this.model = model;
    if (model) {
      this.llmComplete = this._llmComplete;
      this.llmStream = this._llmStream;
      // Re-derive the context limits from the NEW model and push them into the
      // loop, so switching to a 1M-window model actually enlarges the window.
      const nextBuilder = this._createContextBuilder(model) ?? undefined;
      this.contextBuilder = nextBuilder;
      this.runner.setContextBuilder(nextBuilder ?? null);
    } else {
      this.llmComplete = undefined;
      this.llmStream = undefined;
    }
  }

  /**
   * Get the current model.
   */
  getModel(): Model | undefined {
    return this.model;
  }

  /**
   * Build a ContextBuilder whose limits come from the model
   * (contextWindow / maxTokens). Returns null when a custom convertToLlm is
   * configured — the caller then owns message conversion entirely.
   */
  private _createContextBuilder(
    model?: Model,
  ): ContextBuilder | null {
    if (this.config.convertToLlm) return null;
    // No model yet: build anyway so the object exists, but WITHOUT limits —
    // setModel() rebuilds it with the model's real contextWindow / maxTokens.
    const prepared = model ? this._prepareModel(model) : undefined;
    return new ContextBuilder({
      maxTokens: prepared?.contextWindow,
      reservedTokens: prepared?.maxTokens,
      minMessages: this.config.contextBuilder?.minMessages ?? 5,
    });
  }

  /** Set the system prompt for the agent (injected into LLM context). */
  setSystemPrompt(prompt: string): void {
    this.config.systemPrompt = prompt;
  }

  // ============================================================================
  // Interactive Mode Compatibility
  // ============================================================================

  /** Get abort signal for current operation (if any) */
  get signal(): AbortSignal | undefined {
    return undefined;
  }

  /** Get transport (unused) */
  /** Get agent config (for session integration) */
  getConfig(): any {
    return this.config;
  }

  get transport(): any {
    return null;
  }

  // ============================================================================
  // Private methods
  // ============================================================================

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

  /**
   * Dormant: bản sao cũ của _resolveConfig (defaults khác biệt); production dùng
   * _resolveConfig. Giữ ở mức protected vì test white-box khóa hành vi này —
   * chưa xác định được bộ defaults nào là chuẩn nên không xóa/gộp.
   */
  protected resolveConfig(config?: Partial<AgentConfig>): AgentConfig {
    return {
      maxRounds: config?.maxRounds ?? 10,
      verbose: config?.verbose ?? false,
      toolTimeout: config?.toolTimeout ?? DEFAULT_TOOL_TIMEOUT_MS,
      cacheResults: config?.cacheResults ?? false,
      toolExecutionStrategy: config?.toolExecutionStrategy ?? "parallel",
      loopStrategy: config?.loopStrategy,
      contextBuilder: {
        maxTokens: config?.contextBuilder?.maxTokens,
        reservedTokens: config?.contextBuilder?.reservedTokens,
        minMessages: config?.contextBuilder?.minMessages ?? 5,
      },
      executor: {
        timeout: config?.executor?.timeout ?? DEFAULT_TOOL_TIMEOUT_MS,
        cacheEnabled: config?.executor?.cacheEnabled ?? false,
        cacheSize: config?.executor?.cacheSize ?? DEFAULT_TOOL_CACHE_SIZE,
        toolExecutionStrategy:
          config?.executor?.toolExecutionStrategy ?? "parallel",
        beforeToolCall: config?.executor?.beforeToolCall,
        afterToolCall: config?.executor?.afterToolCall,
      },
      enableLogging: config?.enableLogging ?? true,
      sessionId: config?.sessionId,
      thinkingBudgets: config?.thinkingBudgets,
      reasoningLevel: config?.reasoningLevel,
      transformContext: config?.transformContext,
      steeringMode: config?.steeringMode ?? "one-at-a-time",
      followUpMode: config?.followUpMode ?? "one-at-a-time",
      debug: config?.debug ?? false,
      compaction: config?.compaction ?? { enabled: true, autoCompact: true },
    };
  }

  private createLogger(verbose: boolean): EventEmitter {
    const emitter = new EventEmitter();

    if (verbose) {
      emitter.onAny((event) => {
        const time = new Date(event.timestamp).toISOString();
        const round = `[R${event.round}]`;
        switch (event.type) {
          case "agent:start":
            logger.info(`${time} ${round} 🚀 Agent started`);
            break;
          case "agent:end":
            logger.info(`${time} ${round} ✅ Agent finished`);
            break;
          case "turn:end": {
            const tc = (event as any).toolCallsExecuted;
            logger.info(`${time} ${round} ⏹️ Turn (${tc} tools)`);
            break;
          }
          case "tool:error":
            logger.error(
              `${time} ${round} 💥 Tool error: ${(event as any).toolName}`,
            );
            break;
          case "error":
            logger.error(
              `${time} ${round} 💥 Error: ${(event as any).message}`,
            );
            break;
        }
      });
    }

    return emitter;
  }
}
