// SPDX-License-Identifier: Apache-2.0

/**
 * Agent: main public API.
 * Different design: separates concerns with AgentLoop.
 */
// Iteration 128: file đã <500 dòng sau khi tách AgentRunPart (run/stream +
// queues + idle) và AgentLlmPart (config/model/providers/retry) — base-class
// depth 2. max-lines + complexity đã bỏ khỏi disable; chỉ giữ no-explicit-any
// (legacy boundaries: getConfig/transport/unregisterTool/subscribe — debt có sẵn).
/* eslint-disable @typescript-eslint/no-explicit-any */

import type {
  AgentConfig,
  AgentRuntimeState,
  AgentTool,
  LoopStrategy,
  LLMResponse,
  ToolRegistry,
  QueueMode,
  ToolDefinition,
} from "./types.js";
import { EventEmitter } from "../events/event-emitter.js";
import { ToolExecutor } from "./tool-executor.js";
import { ContextBuilder } from "./context-manager.js";
import { AgentLoop } from "./agent-loop.js";
import { MessageQueue } from "./message-queue.js";
import { AgentRunPart } from "./agent-run-part.js";

// Import from llm
import { type Model, type Context, type Tool } from "../llm/index.js";
import {
  resolveAgentConfig,
  resolveLegacyAgentConfig,
  prepareAgentModel,
  createAgentEventLogger,
  buildToolExecutor,
  registerLegacyExecutorHandlers,
  registerProvidedToolHandlers,
  createLoopStrategyForConfig,
  buildAgentContextBuilder,
} from "./agent-helpers.js";

/**
 * Agent orchestrates AI interactions with tools.
 */
// Hierarchy (base-class iter 128, depth 2): AgentBase extends AgentRunPart
// (run/resume/stream + queues + idle) extends AgentLlmPart (config/model/
// providers/retry). Instance members nằm trên instance nên test white-box
// `as any` không vỡ (pattern iter 117-123). AgentBase là facade public API +
// wiring (tool executor, context builder, strategy, runner, queues).
export class AgentBase extends AgentRunPart {
  // ============================================================================
  // Properties (all declared before methods)
  // ============================================================================

  private readonly emitter: EventEmitter;
  private toolExecutor!: ToolExecutor;
  private contextBuilder?: ContextBuilder | null;
  private strategy!: LoopStrategy;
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
    // AgentRunPart (kế thừa AgentLlmPart) default constructor: khởi tạo các
    // instance field của 2 part (_llmComplete/_llmStream closures) trước khi
    // body này chạy (TS17009).
    super();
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
    this.toolExecutor = buildToolExecutor(this.config, this.emitter);
    // Register any handlers from legacy executor config
    if (this.config.executor?.handlers) {
      registerLegacyExecutorHandlers(this.toolExecutor, this.toolRegistry, this.config.executor.handlers);
    }
  }

  /**
   * Đăng ký các tool được cung cấp (chỉ register nếu có handler).
   */
  private _registerProvidedTools(): void {
    registerProvidedToolHandlers(this.toolExecutor, this.toolRegistry, this.tools);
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
    this.strategy = createLoopStrategyForConfig(this.config);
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

  private _resolveConfig(input: Partial<AgentConfig>): AgentConfig {
    return resolveAgentConfig(input);
  }

  /** Prepare model for llm functions */
  // protected (không phải private): production không còn gọi trong class sau khi
  // tách sang prepareAgentModel, nhưng test white-box khóa hành vi qua `as any`
  // (precedent iter 124: protected không bị TS6133 report).
  protected _prepareModel(model: Model): Model {
    return prepareAgentModel(model);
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
    return buildAgentContextBuilder(this.config, model);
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

  /**
   * Dormant: bản sao cũ của _resolveConfig (defaults khác biệt); production dùng
   * _resolveConfig. Giữ ở mức protected vì test white-box khóa hành vi này —
   * chưa xác định được bộ defaults nào là chuẩn nên không xóa/gộp.
   */
  protected resolveConfig(config?: Partial<AgentConfig>): AgentConfig {
    return resolveLegacyAgentConfig(config);
  }

  private createLogger(verbose: boolean): EventEmitter {
    return createAgentEventLogger(verbose);
  }
}
