// SPDX-License-Identifier: Apache-2.0
//
// TẮT max-lines theo-file: AgentSession base class ~2556 dòng — sản phẩm của
// refactor(base) tách AgentSession thành base+subclass; phần lớn logic nằm ở
// subclass. Chia nhỏ tiếp là một refactor task riêng (L3, cần test coverage),
// không phải lỗi hành vi của file này. Rule vẫn bật nguyên trên toàn repo.
// (Precedent: commit bb1bb94 với interactive-controller-base.ts)
/* eslint-disable max-lines */
/**
 * AgentSession - Core abstraction for agent lifecycle and session management.
 *
 * This class provides:
 * - Agent state access and event subscription
 * - Model and thinking level management
 * - Compaction (manual and auto)
 * - Queue management (steering/follow-up)
 * - Session persistence via SessionManager
 *
 * Designed as a clean-room implementation inspired by pi-agent-legacy
 * but with different internal architecture.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */

import { randomUUID } from "node:crypto";
import type {
  AgentRuntimeState,
  ThinkingLevel,
  ConversationTurn,
  ToolDefinition
} from "../agent/types.js";
import { Agent } from "../agent/agent.js";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../runtime/auth-guidance.js";
import type { AgentTool } from "./agent-types.js";
import { PerformanceTracker } from "../runtime/performance-tracker.js";
import type { Model } from "../llm/index.js";
import type { ModelRegistry } from "./model-registry.js";

// Backward compatible alias
import type { SessionManager, BranchSummaryEntry, SessionTreeNode, SessionEntry } from "../session/session-manager.js";
import type { SettingsManager } from "../runtime/settings-manager.js";
import type { ResourceLoader } from "../runtime/resource-loader.js";
import {
  estimateContextUsage,
  shouldCompact,
  prepareCompaction,
  compact as performCompaction,
  calculateContextTokens,
} from "../session/compaction.js";
import { isContextOverflow } from "../agent/pi-ai-shim.js";
import { buildSystemPrompt } from "../runtime/system-prompt.js";
import { collectEntriesForBranchSummary, generateBranchSummary, type CollectEntriesResult } from "../session/branch-summarization.js";
import { executeBash as executeBashCommand } from "../tools/bash-tool.js";

// Re-export types
export type { AgentSessionEventListener, AgentSessionConfig } from "./agent-session-types.js";
export type {
  AgentSessionEvent,
  QueueUpdateEvent,
  CompactionStartEvent,
  CompactionEndEvent,
  AutoRetryStartEvent,
  AutoRetryEndEvent,
  CompactionResult,
  PromptOptions,
  ModelCycleResult,
  SessionStats,
  ParsedSkillBlock
} from "./agent-session-types.js";

import type { SessionStats } from "./agent-session-types.js";
import {
  isRetryableLLMError,
  isStreamRetryExhaustedMessage,
  stripStreamRetryMarker,
} from "../agent/retry-policy.js";

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";

const THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
];

const THINKING_LEVELS_WITH_XHIGH: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

// ============================================================================
// Helper Types
// ============================================================================

/**
 * Session event listener type
 */
type SessionEventListener = (event: any) => void;

// ============================================================================
// AgentSession Class
// ============================================================================

/**
 * AgentSession - High-level session management for the agent.
 *
 * Provides a clean API for:
 * - Sending prompts to the agent
 * - Managing model and thinking level
 * - Session persistence and branching
 * - Compaction and memory management
 * - Event subscription
 */
type AutoCompactionInput =
  | { ok: false }
  | {
      ok: true;
      preparation: NonNullable<ReturnType<typeof prepareCompaction>>;
      model: Model;
      auth: { apiKey: string; headers?: Record<string, string> };
    };

/** Outcome của extension hook session_before_tree trong navigateTree. */
interface TreeNavigationHookOutcome {
  cancelled?: boolean;
  summaryEntry?: BranchSummaryEntry;
  customInstructions?: string;
  replaceInstructions?: boolean;
  label?: string;
}

export class AgentSessionBase {
  // Core dependencies
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  readonly resourceLoader: ResourceLoader;
  readonly modelRegistry: ModelRegistry;

  // Config (subset of AgentSessionConfig)
  private _config: any;
  // Extension runner
  private _extensionRunner?: any;
  // Extension UI binding
  private _extensionUIContext?: any;
  private _extensionCommandContextActions?: any;
  private _extensionErrorListener?: (error: any) => void;
  private _sessionStartEvent?: any;
  // Queue size limits
  private _maxSteeringQueueSize?: number;
  private _maxFollowUpQueueSize?: number;
  // Performance tracking
  private _performanceTracker?: any;
  private _enablePerformanceTracking = false;

  // State
  private _scopedModels: Array<{ model: Model; thinkingLevel?: ThinkingLevel }>;
  private _cwd: string;
  // Dormant state: production không đọc, nhưng test white-box khóa hành vi
  // (protected để noUnusedLocals không báo while giữ khả năng nối lại sau).
  protected _initialActiveToolNames?: string[];
  protected _allowedToolNames?: Set<string>;

  // Event subscription state
  private _unsubscribeAgent?: () => void;
  private _eventListeners: SessionEventListener[] = [];

  // Cached agent state (when agent.runner.state not yet available)
  private _agentStateData: any = { history: [] };

  // Queue tracking for UI display
  private _steeringMessages: string[] = [];
  private _followUpMessages: string[] = [];

  // Compaction state
  private _compactionAbortController: AbortController | undefined;
  private _autoCompactionAbortController: AbortController | undefined;
  private _overflowRecoveryAttempted = false;

  // Bash execution state
  private _bashAbortController: AbortController | undefined;
  private _pendingBashMessages: any[] = [];

  // Branch summarization state
  private _branchSummaryAbortController: AbortController | undefined;

  // Retry state
  private _retryAbortController: AbortController | undefined;
  private _retryAttempt = 0;
  private _retryPromise: Promise<void> | undefined;
  private _retryResolve: (() => void) | undefined;
  protected _retryAborted = false;
  private _isPromptRunning = false;
  // Current retry metadata for correlation
  private _currentRetryRequestId: string | undefined;
  private _currentRetryCircuitBreakerKey: string | undefined;
  // Retry metrics for Prometheus
  // Tool registry
  private _toolRegistry: Map<string, AgentTool> = new Map();
  private _toolDefinitions: Map<string, ToolDefinition> = new Map();
  private _toolPromptSnippets: Map<string, string> = new Map();
  private _toolPromptGuidelines: Map<string, string[]> = new Map();
  private _toolPromptGuides: Map<string, string[]> = new Map();

  // System prompt
  private _baseSystemPrompt = "";

  // Current model (stored locally for session)
  private _model?: Model;
  private _thinkingLevel: ThinkingLevel = DEFAULT_THINKING_LEVEL;

  // Pending next turn messages (custom messages for next turn)
  private _pendingNextTurnMessages: any[] = [];

  // Last assistant message for auto-compaction check
  private _lastAssistantMessage: any | undefined = undefined;

  /**
   * Create a new AgentSession.
   *
   * @param config - Configuration for the session
   */
  constructor(config: {
    agent: Agent;
    sessionManager: SessionManager;
    settingsManager: SettingsManager;
    cwd: string;
    scopedModels?: Array<{ model: Model; thinkingLevel?: ThinkingLevel }>;
    resourceLoader: ResourceLoader;
    customTools?: ToolDefinition[];
    modelRegistry: ModelRegistry;
    initialActiveToolNames?: string[];
    allowedToolNames?: string[];
    extensionRunner?: any;
    maxSteeringQueueSize?: number;
    maxFollowUpQueueSize?: number;
    enablePerformanceTracking?: boolean;
  }) {
    this.agent = config.agent;
    this.sessionManager = config.sessionManager;
    this.settingsManager = config.settingsManager;
    this._cwd = config.cwd;
    this._scopedModels = config.scopedModels ?? [];
    this._config = config;
    // NOTE: Không set getSteeringMessages/getFollowUpMessages hooks.
    // AgentLoop sẽ dùng trực tiếp steeringQueue và followUpQueue từ Agent.
    // _steeringMessages và _followUpMessages chỉ để UI hiển thị.
    this.resourceLoader = config.resourceLoader;
    this.modelRegistry = config.modelRegistry;
    this._initialActiveToolNames = config.initialActiveToolNames;
    this._allowedToolNames = config.allowedToolNames
      ? new Set(config.allowedToolNames)
      : undefined;
    this._extensionRunner = config.extensionRunner;
    this._maxSteeringQueueSize = config.maxSteeringQueueSize;
    this._maxFollowUpQueueSize = config.maxFollowUpQueueSize;
    this._enablePerformanceTracking = config.enablePerformanceTracking ?? false;
    this._maybeCreatePerformanceTracker();

    this._createEmitterAndSubscribeAgent();

    // Register tools
    this._registerTools(config);

    this._populateToolDefinitionsFromAgent();

    // Build initial system prompt from registered tools and set on agent
    this._baseSystemPrompt = this._buildSystemPrompt();
    if (typeof this.agent.setSystemPrompt === 'function') {
      this.agent.setSystemPrompt(this._baseSystemPrompt);
    }
  }

  private _maybeCreatePerformanceTracker(): void {
    if (this._enablePerformanceTracking) {
      this._performanceTracker = new PerformanceTracker({ autoStart: true });
    }
  }

  private _createEmitterAndSubscribeAgent(): void {
    // Subscribe to agent events for internal handling
    this._unsubscribeAgent = this.agent.subscribe(this._handleAgentEvent);
  }

  private _populateToolDefinitionsFromAgent(): void {
    // Populate tool definitions from the agent (includes built-in tools)
    if (typeof this.agent.getTools === 'function') {
      for (const tool of this.agent.getTools()) {
        if (!this._toolDefinitions.has(tool.name)) {
          // Preserve the handler if the source definition carries one.
          // Built-in tools are registered on the Agent with a handler (see
          // wrapBuiltinTool); without copying it here, setActiveToolsByName()
          // would re-register a metadata-only definition into ToolExecutor,
          // overwriting the executable one and breaking tool execution.
          const anyToolDef = tool as any;
          const toolDef: ToolDefinition = {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          };
          if (anyToolDef.handler) {
            toolDef.handler = anyToolDef.handler;
          }
          // Capture optional fields if present
          if (tool.promptSnippet) toolDef.promptSnippet = tool.promptSnippet;
          if (tool.promptGuides) toolDef.promptGuides = tool.promptGuides;
          if (tool.label) toolDef.label = tool.label;
          this._toolDefinitions.set(tool.name, toolDef);
        }
        // Also populate prompt snippets and guides for system prompt
        if (tool.promptSnippet && !this._toolPromptSnippets.has(tool.name)) {
          this._toolPromptSnippets.set(tool.name, tool.promptSnippet);
        }
        if (tool.promptGuides && !this._toolPromptGuides.has(tool.name)) {
          this._toolPromptGuides.set(tool.name, tool.promptGuides);
        }
      }
    }
  }

  // =========================================================================
  // Public Properties
  // =========================================================================

  /** Current model (may be undefined if not yet selected) */
  get model(): Model | undefined {
    return this._model;
  }

  /** Current thinking level */
  get thinkingLevel(): ThinkingLevel {
    return this._thinkingLevel;
  }

  /** Whether agent is currently running (streaming mode) */
  get isStreaming(): boolean {
    // _isPromptRunning covers the period from prompt() call until agent.run() starts
    // Also check underlying agent state (works for both mocks and real runtime)
    const state = this._agentState;
    return this._isPromptRunning || !!state.isRunning;
  }

  /** Current effective system prompt */
  get systemPrompt(): string {
    return this._baseSystemPrompt;
  }

  /** Current retry attempt (0 if not retrying) */
  get retryAttempt(): number {
    return this._retryAttempt;
  }

  /** Current session file path, or undefined if sessions are disabled */
  get sessionFile(): string | undefined {
    return this.sessionManager.getSessionFile();
  }

  /** Current session ID */
  get sessionId(): string {
    return this.sessionManager.getSessionId();
  }

  /** Current session display name, if set */
  get sessionName(): string | undefined {
    return this.sessionManager.getSessionName();
  }

  /** Scoped models for cycling (from --models flag) */
   get scopedModels(): ReadonlyArray<{
    model: Model;
    thinkingLevel?: ThinkingLevel;
  }> {
    return this._scopedModels;
  }

  /** Extension runner for loaded extensions */
  get extensionRunner(): any {
    return this._extensionRunner;
  }

  /** Prompt templates for autocomplete (from resource loader) */
  get promptTemplates(): any[] {
    const rl = this.resourceLoader as any;
    if (rl.getPromptTemplates) {
      return rl.getPromptTemplates();
    }
    if (rl._promptTemplates) {
      return rl._promptTemplates;
    }
    return [];
  }

  // For pi-coding-agent InteractiveMode compatibility
  getBashExecutor(): any {
    return null;
  }

  getBashOperations(): any {
    return null;
  }

  /** Full agent state */
  get state(): AgentRuntimeState & { model?: Model } {
    return { ...this._agentState, model: this._model };
  }

  /** All messages */
  get messages(): any[] {
    return this._agentState.history;
  }

  /** Whether compaction or branch summarization is currently running */
  get isCompacting(): boolean {
    return (
      this._autoCompactionAbortController !== undefined ||
      this._compactionAbortController !== undefined ||
      this._branchSummaryAbortController !== undefined
    );
  }

  /** Number of pending messages */
  get pendingMessageCount(): number {
    return this._steeringMessages.length + this._followUpMessages.length;
  }

  /** Get pending steering messages (read-only) */
  getSteeringMessages(): readonly string[] {
    return this._steeringMessages;
  }

  /** Get pending follow-up messages (read-only) */
  getFollowUpMessages(): readonly string[] {
    return this._followUpMessages;
  }

  // =========================================================================
  // Tool Management
  // =========================================================================

  /**
   * Get the names of currently active tools.
   */
  getActiveToolNames(): string[] {
    return typeof this.agent.getToolNames === 'function' ? this.agent.getToolNames() : [];
  }

  /**
   * Get all configured tools with name, description, parameter schema.
   */
  getAllTools(): Array<{
    name: string;
    description: string;
    parameters?: any;
  }> {
    return Array.from(this._toolDefinitions.values()).map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
    }));
  }

  /**
   * Get tool definition by name.
   */
  getToolDefinition(name: string): ToolDefinition | undefined {
    return this._toolDefinitions.get(name);
  }

  /** Get all configured tools with description and parameters */
  getTools(): Array<{ name: string; description: string; parameters: any }> {
    return Array.from(this._toolDefinitions.values()).map(def => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
    }));
  }

  getActiveTools(): string[] {
    return this.getActiveToolNames();
  }

  setActiveTools(names: string[]): void {
    this.setActiveToolsByName(names);
  }

  /** Build system prompt from current tool snippets and guidelines */
  private _buildSystemPrompt(): string {
    const toolGuidelines = Array.from(this._toolPromptGuidelines.values()).flat();
    const toolGuides = Array.from(this._toolPromptGuides.values()).flat();
    const settingsGuidelines = typeof this.settingsManager.getPromptGuidelines === 'function'
      ? this.settingsManager.getPromptGuidelines()
      : [];
    const allGuidelines = [...toolGuides, ...toolGuidelines, ...settingsGuidelines];

    const getAgentsFiles = typeof this.resourceLoader.getAgentsFiles === 'function' ? this.resourceLoader.getAgentsFiles() : undefined;
    const getSkills = typeof this.resourceLoader.getSkills === 'function' ? this.resourceLoader.getSkills() : undefined;
    const getAppendSystemPrompt = typeof this.resourceLoader.getAppendSystemPrompt === 'function' ? this.resourceLoader.getAppendSystemPrompt() : undefined;

    return buildSystemPrompt({
      selectedTools: this.getActiveToolNames(),
      toolSnippets: Object.fromEntries(this._toolPromptSnippets),
      promptGuidelines: allGuidelines,
      cwd: this._cwd,
      contextFiles: getAgentsFiles?.agentsFiles,
      skills: getSkills?.skills,
      appendSystemPrompt: getAppendSystemPrompt?.join("\n\n"),
    });
  }

  /**
   * Set active tools by name.
   *
   * Registration alone is additive: calling this with a shorter list used to
   * leave every previously activated tool registered, so a tool the user had
   * disabled was still advertised to the model and still executable for the
   * rest of the session. Tools are now unregistered when they drop out of the
   * selection (only for tools this session owns, so extension-managed tools are
   * left untouched).
   */
  setActiveToolsByName(toolNames: string[]): void {
    const requested = new Set(toolNames);

    // Drop tools that are active but no longer selected.
    for (const name of this.getActiveToolNames()) {
      if (requested.has(name)) continue;
      if (!this._toolDefinitions.has(name)) continue; // not ours to manage
      if (typeof (this.agent as any).unregisterTool === 'function') {
        (this.agent as any).unregisterTool(name);
      }
    }

    // Register the requested tools.
    for (const name of toolNames) {
      const def = this._toolDefinitions.get(name);
      if (def) {
        this.agent.registerTool(def);
      }
    }

    // Rebuild system prompt with updated tool set
    this._baseSystemPrompt = this._buildSystemPrompt();
    this._agentState.systemPrompt = this._baseSystemPrompt;
    if (typeof this.agent.setSystemPrompt === 'function') {
      this.agent.setSystemPrompt(this._baseSystemPrompt);
    }
  }

  // =========================================================================
  // Model Management
  // =========================================================================

  /**
   * Set model directly.
   */
  async setModel(model: Model): Promise<void> {
    if (!this.modelRegistry.hasConfiguredAuth(model)) {
      throw new Error(`No API key for ${model.provider}/${model.id}`);
    }

    const previousModel = this._model;
    this._model = model;

    // Update the agent's LLM providers (if available)
    if (typeof this.agent.setModel === 'function') {
      this.agent.setModel(model);
    }

    this.sessionManager.appendModelChange(model.provider, model.id);
    this.settingsManager.setDefaultProvider(model.provider);
    this.settingsManager.setDefaultModel(model.id);

    // Emit model change event
    this._emit({
      type: "model_change",
      model,
      previousModel,
    });

    // Adjust thinking level if new model doesn't support it
    const availableLevels = this.getAvailableThinkingLevels();
    if (!availableLevels.includes(this._thinkingLevel)) {
      const clamped = this._clampThinkingLevel(this._thinkingLevel, availableLevels);
      this._thinkingLevel = clamped;
      this.sessionManager.appendThinkingLevelChange(clamped);
    }
  }

  /**
   * Cycle to next/previous model.
   */
  async cycleModel(
    direction: "forward" | "backward" = "forward"
  ): Promise<{ model: Model; thinkingLevel: ThinkingLevel; isScoped: boolean } | undefined> {
    if (this._scopedModels.length > 0) {
      return this._cycleScopedModel(direction);
    }
    return this._cycleAvailableModel(direction);
  }

  // =========================================================================
  // Thinking Level Management
  // =========================================================================

  /**
   * Set thinking level.
   */
  setThinkingLevel(level: ThinkingLevel): void {
    const availableLevels = this.getAvailableThinkingLevels();
    const effectiveLevel = availableLevels.includes(level)
      ? level
      : this._clampThinkingLevel(level, availableLevels);

    this._thinkingLevel = effectiveLevel;
    this.sessionManager.appendThinkingLevelChange(effectiveLevel);
  }

  /**
   * Cycle thinking level forward/backward.
   */
  cycleThinkingLevel(direction: "forward" | "backward" = "forward"): void {
    const availableLevels = this.getAvailableThinkingLevels();
    if (availableLevels.length === 0) return;

    const currentIndex = availableLevels.indexOf(this._thinkingLevel);
    const nextIndex = direction === "forward"
      ? (currentIndex + 1) % availableLevels.length
      : (currentIndex - 1 + availableLevels.length) % availableLevels.length;

    const nextLevel = availableLevels[nextIndex];
    if (nextLevel === undefined) return;
    this.setThinkingLevel(nextLevel);
  }

  /**
   * Get available thinking levels for current model.
   */
  getAvailableThinkingLevels(): ThinkingLevel[] {
    const model = this._model;
    if (model && model.reasoning) {
      return THINKING_LEVELS_WITH_XHIGH;
    }
    return THINKING_LEVELS;
  }

  // =========================================================================
  // Extension Flag Support
  // =========================================================================

  /**
   * Get extension flag value.
   */
  getExtensionFlag(name: string): string | boolean | undefined {
    return this._extensionRunner?.getFlag(name);
  }

  /**
   * Set extension flag value.
   */
  setExtensionFlag(name: string, value: string | boolean): void {
    this._extensionRunner?.setFlag(name, value);
  }

  // =========================================================================
  // Prompting
  // =========================================================================

  /**
   * Send a prompt to the agent.
   */
  async prompt(text: string, options?: {
    expandPromptTemplates?: boolean;
    images?: any[];
    streamingBehavior?: "steer" | "followUp";
  }): Promise<void> {
    // If streaming, queue and return early
    if (this.isStreaming) {
      await this._handleStreamingPrompt(text, options);
      return;
    }

    this._validatePromptPrerequisites();
    const userTurn = this._buildUserTurn(text, options?.images);
    const initialTurns = this._prepareInitialTurns(userTurn);
    this._flushPendingBashMessages();

    this._isPromptRunning = true;
    try {
      await this._executeAgentRun(initialTurns);
    } finally {
      this._isPromptRunning = false;
    }
    await this.waitForRetry();
  }

  /** Handle prompt when already streaming – queue appropriately */
  private async _handleStreamingPrompt(
    text: string,
    options?: { expandPromptTemplates?: boolean; images?: any[]; streamingBehavior?: "steer" | "followUp" }
  ): Promise<void> {
    if (!options?.streamingBehavior) {
      throw new Error(
        "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message."
      );
    }
    if (options.streamingBehavior === "followUp") {
      await this._queueFollowUp(text, options?.images);
    } else {
      await this._queueSteer(text, options?.images);
    }
  }

  /** Validate model and auth before running prompt */
  private _validatePromptPrerequisites(): void {
    if (!this._model) {
      throw new Error(formatNoModelSelectedMessage());
    }
    if (!this.modelRegistry.hasConfiguredAuth(this._model)) {
      throw new Error(formatNoApiKeyFoundMessage(this._model.provider));
    }
  }

  /** Build user conversation turn from text and optional images */
  private _buildUserTurn(text: string, images?: any[]): ConversationTurn {
    const userContent: any[] = [{ type: "text", text }];
    if (images) {
      userContent.push(...images);
    }
    return {
      id: randomUUID(),
      role: "user",
      content: userContent,
      timestamp: Date.now(),
    };
  }

  /** Prepare initial turns including any pending next-turn messages */
  private _prepareInitialTurns(userTurn: ConversationTurn): ConversationTurn[] {
    const initialTurns: ConversationTurn[] = [userTurn];
    for (const msg of this._pendingNextTurnMessages) {
      initialTurns.push(msg);
    }
    this._pendingNextTurnMessages = [];
    return initialTurns;
  }

  /**
   * Execute the agent run (with history or fresh) through the STREAMING path.
   *
   * This used to call agent.run() / agent.resume(), which execute with
   * isStreaming=false: the loop calls llmComplete and emits only message:start
   * and message:end, so no message:update ever reached the UI. On a reasoning
   * model that meant the thinking block was invisible for the whole turn and
   * text appeared in one lump when the turn finished. The yielded events are
   * discarded here on purpose — the UI is fed by the emitter events the loop
   * raises as it streams (message:start / message:update / message:end), which
   * this class forwards to session listeners.
   */
  private async _executeAgentRun(initialTurns: ConversationTurn[]): Promise<void> {
    const hasHistory = this._agentState?.history?.length > 0;
    // Streaming is required for thinking/text to reach the UI incrementally, but
    // it needs a stream provider. Legacy callers that injected only a
    // non-streaming provider via setLLMProvider() cannot stream, so fall back
    // rather than throwing "LLM stream provider not set".
    const canStream = typeof this.agent.canStream === 'function'
      ? this.agent.canStream()
      : true;

    if (hasHistory) {
      for (const turn of initialTurns) {
        this.agent.steer(turn);
      }
      if (canStream) {
        for await (const _event of this.agent.resumeStream()) {
          /* events reach the UI via the emitter */
        }
      } else {
        await this.agent.resume();
      }
    } else if (canStream) {
      for await (const _event of this.agent.runStream(initialTurns)) {
        /* events reach the UI via the emitter */
      }
    } else {
      await this.agent.run(initialTurns);
    }
  }

  /**
   * Queue a steering message (injected during next turn).
   */
  async steer(text: string, images?: any[]): Promise<void> {
    await this._queueSteer(text, images);
  }

  /**
   * Queue a follow-up message (runs after agent stops).
   */
  async followUp(text: string, images?: any[]): Promise<void> {
    await this._queueFollowUp(text, images);
  }

  /**
   * Send a custom message to the session.
   */
  async sendCustomMessage<T = unknown>(
    message: {
      customType: string;
      content: any;
      display?: string;
      details?: T;
    },
    options?: {
      triggerTurn?: boolean;
      deliverAs?: "steer" | "followUp" | "nextTurn";
    }
  ): Promise<void> {
    const customMsg = {
      role: "custom" as const,
      customType: message.customType,
      content: message.content,
      display: message.display,
      details: message.details,
      timestamp: Date.now(),
    };

    if (options?.deliverAs === "nextTurn") {
      this._pendingNextTurnMessages.push(customMsg);
    } else if (this.isStreaming) {
      const turn: ConversationTurn = {
        role: "user",
        content: [{ type: "text", text: JSON.stringify(customMsg) }],
        timestamp: Date.now(),
      };

      if (options?.deliverAs === "followUp") {
        this.agent.followUp(turn);
      } else {
        this.agent.steer(turn);
      }
    } else if (options?.triggerTurn) {
      await this.agent.run(JSON.stringify(customMsg));
    } else {
      // Just add to history
      const state = this._agentState;
      state.history.push(customMsg as any);
    }
  }

  /**
   * Clear all queued messages and return them.
   */
  clearQueue(): { steering: string[]; followUp: string[] } {
    const steering = [...this._steeringMessages];
    const followUp = [...this._followUpMessages];

    this._steeringMessages = [];
    this._followUpMessages = [];
    this.agent.clearAllQueues();

    return { steering, followUp };
  }

  // =========================================================================
  // Event Subscription
  // =========================================================================

  /**
   * Subscribe to agent events.
   */
  subscribe(listener: SessionEventListener): () => void {
    this._eventListeners.push(listener);

    return () => {
      const index = this._eventListeners.indexOf(listener);
      if (index !== -1) {
        this._eventListeners.splice(index, 1);
      }
    };
  }

  // =========================================================================
  // Compaction
  // =========================================================================

  /**
   * Manually trigger compaction.
   * Summarizes older conversation entries to keep context within limits.
   */
  async compact(): Promise<void> {
    if (this.isCompacting) return;

    const compactionConfig = this._config.compaction ?? {};
    const enabled = compactionConfig.enabled !== false;
    if (!enabled) return;

    this._disconnectFromAgent();
    this.abort();
    this._compactionAbortController = new AbortController();
    this._emit({ type: 'compaction_start', reason: 'manual' });

    try {
      await this._compactWithModel();
    } catch (error: any) {
      if (this._compactionAbortController?.signal.aborted) {
        this._emit({ type: 'compaction_end', reason: 'manual', result: undefined, aborted: true, willRetry: false });
      } else {
        this._emit({ type: 'compaction_end', reason: 'manual', result: undefined, aborted: false, willRetry: false, errorMessage: error.message });
        throw error;
      }
    } finally {
      this._compactionAbortController = undefined;
      this._reconnectToAgent();
    }
  }

  private async _compactWithModel(): Promise<void> {
    const model = this._model;
    if (!model) throw new Error('No model selected for compaction');

    const auth = await this.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok || !auth.apiKey) throw new Error(`No API key for ${model.provider}/${model.id}`);

    const entries = this.sessionManager.getBranch();
    const settings = this.settingsManager.getCompactionSettingsForModel(this._model);

    const preparation = prepareCompaction(entries, settings);
    if (!preparation) {
      this._emit({ type: 'compaction_end', reason: 'manual', result: undefined, aborted: false, willRetry: false });
      return;
    }

    const result = await performCompaction(
      preparation,
      model,
      auth.apiKey,
      auth.headers,
      undefined,
      this._compactionAbortController?.signal,
      this.thinkingLevel
    );

    this.sessionManager.appendCompaction(
      result.summary,
      result.firstKeptEntryId,
      result.tokensBefore,
      result.details,
      false
    );

    const sessionContext = this.sessionManager.buildSessionContext();
    this._agentState.history = sessionContext.messages;

    this._emit({
      type: 'compaction_end',
      reason: 'manual',
      result: { summary: result.summary, tokensBefore: result.tokensBefore, entriesAdded: 1 },
      aborted: false,
      willRetry: false,
    });
  }

  /**
   * Extract plain text from content blocks.
   */
  protected _extractTextFromTurn(content: any[]): string {
    return content
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join(' ');
  }

  // =========================================================================
  // Abort
  // =========================================================================

  /**
   * Abort current operation.
   */
  abort(): void {
    this.abortRetry();
    this.agent.abort();
  }

  /**
   * Abort any pending retry.
   */
  abortRetry(): void {
    this._retryAborted = true;
    if (this._retryAbortController) {
      this._retryAbortController.abort();
      this._retryAbortController = undefined;
    }
    this._resolveRetry();
  }

  /**
   * Abort any ongoing compaction (manual or auto).
   */
  abortCompaction(): void {
    this._compactionAbortController?.abort();
    this._autoCompactionAbortController?.abort();
  }

  /**
   * Wait for any pending retry to complete.
   */
  async waitForRetry(): Promise<void> {
    if (this._retryPromise) {
      await this._retryPromise;
    }
  }

  // =========================================================================
  // Bash Execution
  // =========================================================================

  /**
   * Record an in-app bash command result (!cmd / !!cmd) in session history.
   * Distinct from the LLM `bash` tool call (that goes through toolResult).
   * Used by executeBash and by extensions.
   */
  recordBashResult(command: string, output: string, exitCode: number, cancelled: boolean, truncated: boolean, fullOutputPath?: string, options?: { excludeFromContext?: boolean }): void {
    const bashMessage = {
      role: "inappExecution" as const,
      command,
      output,
      exitCode,
      cancelled,
      truncated,
      fullOutputPath,
      timestamp: Date.now(),
      excludeFromContext: options?.excludeFromContext,
    };

    if (this.isStreaming) {
      this._pendingBashMessages.push(bashMessage);
    } else {
      this._agentState.history.push(bashMessage);
      this.sessionManager.appendMessage(bashMessage as any);
    }
  }

  /**
   * Cancel running bash command.
   */
  abortBash(): void {
    this._bashAbortController?.abort();
  }

  /** Whether a bash command is currently running */
  get isBashRunning(): boolean {
    return this._bashAbortController !== undefined;
  }

  /** Whether there are pending bash messages waiting to be flushed */
  get hasPendingBashMessages(): boolean {
    return this._pendingBashMessages.length > 0;
  }

  /**
   * Flush pending bash messages to agent state and session.
   * Called after agent turn completes to maintain proper message ordering.
   */
  private _flushPendingBashMessages(): void {
    if (this._pendingBashMessages.length === 0) return;

    for (const bashMessage of this._pendingBashMessages) {
      this._agentState.history.push(bashMessage);
      this.sessionManager?.appendMessage(bashMessage);
    }

    this._pendingBashMessages = [];
  }

  // =========================================================================
  // Session Management
  // =========================================================================
  
  /**
   * Update scoped models for cycling.
   */
  setScopedModels(
    scopedModels: Array<{ model: Model; thinkingLevel?: ThinkingLevel }>
  ): void {
    this._scopedModels = scopedModels;
  }

  /**
   * Execute a bash command (`!cmd` / `!!cmd` in the TUI, extensions).
   *
   * Runs REAL bash through the same structured executor as the bash tool. The
   * previous implementation delegated to agent.executeBash / agent.getTool —
   * neither exists on Agent — so it always returned {output:'', exitCode:1}
   * and `!cmd` was silently broken. abortBash() now cancels the live command.
   */
  async executeBash(command: string, options?: { cwd?: string; timeout?: number; excludeFromContext?: boolean }): Promise<{ output: string; exitCode: number; cancelled?: boolean; truncated?: boolean; fullOutputPath?: string }> {
    const cwd = options?.cwd || this._cwd;
    const controller = new AbortController();
    this._bashAbortController = controller;
    try {
      const result = await executeBashCommand(command, cwd, {
        timeout: options?.timeout,
        signal: controller.signal,
      });
      return {
        output: result.output,
        exitCode: result.exitCode ?? 1,
        cancelled: result.aborted,
        truncated: result.truncated,
      };
    } finally {
      this._bashAbortController = undefined;
    }
  }

  /**
   * Export session to HTML.
   */
  async exportToHtml(): Promise<string> {
    return (this.sessionManager as any).exportToHtml?.() ?? '';
  }

  /**
   * Export session to JSONL.
   */
  async exportToJsonl(): Promise<string> {
    return (this.sessionManager as any).exportToJsonl?.() ?? '';
  }

  /**
   * Set session name.
   */
  setSessionName(name: string): void {
    (this.sessionManager as any).setSessionName?.(name);
  }

  /**
   * Get follow-up mode.
   */
  /**
   * Get follow-up mode.
   */
  get followUpMode(): "all" | "one-at-a-time" {
    return this.settingsManager.getFollowUpMode();
  }

  /**
   * Set follow-up mode.
   */
  setFollowUpMode(mode: "all" | "one-at-a-time"): void {
    this.settingsManager.setFollowUpMode(mode);
  }

  /**
   * Get steering mode.
   */
  get steeringMode(): "all" | "one-at-a-time" {
    return this.settingsManager.getSteeringMode();
  }

  /**
   * Set steering mode.
   */
  setSteeringMode(mode: "all" | "one-at-a-time"): void {
    this.settingsManager.setSteeringMode(mode);
  }

  /**
   * Reload session.
   */
  async reload(): Promise<void> {
    (this.sessionManager as any).reload?.();
  }

  // =========================================================================
  // Tree Navigation
  // =========================================================================

  /**
   * Navigate to a different node in the session tree.
   * Unlike fork() which creates a new session file, this stays in the same file.
   *
   * @param targetId The entry ID to navigate to
   * @param options.summarize Whether to summarize abandoned branch
   * @param options.customInstructions Custom instructions for summarizer
   * @param options.replaceInstructions If true, customInstructions replaces default prompt
   * @param options.label Label to attach to the branch summary entry
   * @returns Object with editorText (if user message) and cancelled status
   */
  async navigateTree(
    targetId: string,
    options: {
      summarize?: boolean;
      customInstructions?: string;
      replaceInstructions?: boolean;
      label?: string;
    } = {}
  ): Promise<{ editorText?: string; cancelled: boolean; aborted?: boolean; summaryEntry?: BranchSummaryEntry }> {
    const oldLeafId = this.sessionManager.getLeafId();

    if (targetId === oldLeafId) {
      return { cancelled: false };
    }

    const targetEntry = this._getValidatedTreeTarget(targetId, options);

    const { entries: entriesToSummarize, commonAncestorId } = collectEntriesForBranchSummary(
      this.sessionManager,
      oldLeafId,
      targetId
    );

    // Phase 1: extension hook session_before_tree
    const hook = await this._runTreeNavigationHook(
      targetId, oldLeafId, commonAncestorId, entriesToSummarize, options,
    );
    if (hook?.cancelled) {
      return { cancelled: true };
    }
    if (hook?.summaryEntry) {
      return { cancelled: false, summaryEntry: hook.summaryEntry };
    }
    const customInstructions = hook && hook.customInstructions !== undefined ? hook.customInstructions : options.customInstructions;
    const replaceInstructions = hook && hook.replaceInstructions !== undefined ? hook.replaceInstructions : options.replaceInstructions;
    const label = hook && hook.label !== undefined ? hook.label : options.label;

    // Phase 2: LLM summary (nếu được yêu cầu)
    const summary = await this._generateNavigationSummary(
      options.summarize, entriesToSummarize, { customInstructions, replaceInstructions },
    );
    if (summary.aborted) {
      return { cancelled: true, aborted: true };
    }

    // Phase 3: resolve target + apply branch + emit
    const target = this._resolveTreeNavigationTarget(targetEntry, targetId);
    return this._applyTreeNavigation(target, label, summary, oldLeafId);
  }

  /** Validate target entry tồn tại + model có sẵn cho summarize; trả targetEntry. */
  private _getValidatedTreeTarget(
    targetId: string,
    options: { summarize?: boolean },
  ): SessionEntry {
    const targetEntry = this.sessionManager.getEntry(targetId);
    if (!targetEntry) {
      throw new Error(`Entry ${targetId} not found`);
    }
    if (options.summarize && !this._model) {
      throw new Error('No model available for summarization');
    }
    return targetEntry;
  }

  /**
   * Extension hook session_before_tree: có thể cancel, trả summary-entry sẵn
   * (kèm branchWithSummary + label), hoặc cập nhật instructions/label.
   * Lỗi extension → bỏ qua, đi tiếp với mặc định (hành vi cũ).
   */
  private async _runTreeNavigationHook(
    targetId: string,
    oldLeafId: string | null,
    commonAncestorId: string | null,
    entriesToSummarize: CollectEntriesResult["entries"],
    options: {
      summarize?: boolean;
      customInstructions?: string;
      replaceInstructions?: boolean;
      label?: string;
    },
  ): Promise<TreeNavigationHookOutcome | undefined> {
    if (!this._extensionRunner?.hasHandlers('session_before_tree')) {
      return undefined;
    }

    const preparation = {
      targetId,
      oldLeafId,
      commonAncestorId,
      entriesToSummarize,
      userWantsSummary: options.summarize ?? false,
      customInstructions: options.customInstructions,
      replaceInstructions: options.replaceInstructions,
      label: options.label,
    };

    try {
      const result = await this._extensionRunner.emit({
        type: 'session_before_tree',
        preparation,
      });

      if (result?.cancel) {
        return { cancelled: true };
      }
      if (result?.summary && options.summarize) {
        const summaryEntry = this._createHookSummaryEntry(commonAncestorId, result, options.label);
        return { cancelled: false, summaryEntry };
      }
      return {
        customInstructions: result?.customInstructions,
        replaceInstructions: result?.replaceInstructions,
        label: result?.label,
      };
    } catch (err) {
      // Extension error - continue with default
      return undefined;
    }
  }

  /** Hook trả summary sẵn: branchWithSummary + label + đọc entry vừa tạo. */
  private _createHookSummaryEntry(
    commonAncestorId: string | null,
    result: { summary: string; details?: any },
    label: string | undefined,
  ): BranchSummaryEntry {
    const summaryEntryId = this.sessionManager.branchWithSummary(
      commonAncestorId,
      result.summary,
      result.details,
      true
    );
    if (label) {
      this.sessionManager.appendLabelChange(summaryEntryId, label);
    }
    return this.sessionManager.getEntry(summaryEntryId) as BranchSummaryEntry;
  }

  /**
   * Sinh branch summary qua LLM khi được yêu cầu. Trả {} khi không sinh;
   * { aborted: true } khi bị abort; throw khi thiếu API key / LLM lỗi.
   */
  private async _generateNavigationSummary(
    shouldSummarize: boolean | undefined,
    entriesToSummarize: CollectEntriesResult["entries"],
    instructions: { customInstructions?: string; replaceInstructions?: boolean },
  ): Promise<{ aborted?: boolean; summaryText?: string; summaryDetails?: any }> {
    if (!shouldSummarize || entriesToSummarize.length === 0 || this._model === undefined) {
      return {};
    }
    const model = this._model;
    const auth = await this.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok || !auth.apiKey) {
      throw new Error(`No API key for ${model.provider}/${model.id}`);
    }

    const result = await generateBranchSummary(entriesToSummarize, {
      model,
      apiKey: auth.apiKey,
      headers: auth.headers,
      signal: new AbortController().signal,
      customInstructions: instructions.customInstructions,
      replaceInstructions: instructions.replaceInstructions,
      reserveTokens: 16384,
    });

    if (result.aborted) {
      return { aborted: true };
    }
    if (result.error) {
      throw new Error(result.error);
    }
    return { summaryText: result.summary, summaryDetails: result.details };
  }

  /** Xác định newLeafId + editorText theo loại target entry (message user / custom_message / khác). */
  private _resolveTreeNavigationTarget(
    targetEntry: SessionEntry,
    targetId: string,
  ): { newLeafId: string | null; editorText?: string } {
    if (targetEntry.type === 'message' && targetEntry.message.role === 'user') {
      // Extract text from message content
      const msg = targetEntry.message;
      let editorText: string | undefined;
      if (typeof msg.content === 'string') {
        editorText = msg.content;
      } else if (Array.isArray(msg.content)) {
        const textBlocks = msg.content.filter((c: any) => c.type === 'text');
        editorText = textBlocks.map((c: any) => c.text).join('');
      }
      return { newLeafId: targetEntry.parentId, editorText };
    }
    if (targetEntry.type === 'custom_message') {
      const editorText =
        typeof targetEntry.content === 'string'
          ? targetEntry.content
          : (targetEntry.content)
              .filter(c => c.type === 'text')
              .map(c => c.text)
              .join('');
      return { newLeafId: targetEntry.parentId, editorText };
    }
    return { newLeafId: targetId };
  }

  /** Apply branch (summary/resetLeaf/branch) + cập nhật agent history + emit session_tree. */
  private _applyTreeNavigation(
    target: { newLeafId: string | null; editorText?: string },
    label: string | undefined,
    summary: { summaryText?: string; summaryDetails?: any },
    oldLeafId: string | null,
  ): { editorText?: string; cancelled: boolean; summaryEntry?: BranchSummaryEntry } {
    let summaryEntry: BranchSummaryEntry | undefined;

    if (summary.summaryText) {
      const summaryEntryId = this.sessionManager.branchWithSummary(
        target.newLeafId,
        summary.summaryText,
        summary.summaryDetails,
        false
      );
      if (label) {
        this.sessionManager.appendLabelChange(summaryEntryId, label);
      }
      summaryEntry = this.sessionManager.getEntry(summaryEntryId) as BranchSummaryEntry;
    } else if (target.newLeafId === null) {
      this.sessionManager.resetLeaf();
    } else {
      this.sessionManager.branch(target.newLeafId);
    }

    const sessionContext = this.sessionManager.buildSessionContext();
    this._agentState.history = sessionContext.messages;

    this._emit({
      type: 'session_tree',
      newLeafId: this.sessionManager.getLeafId(),
      oldLeafId,
      // Emit the created branch-summary entry so listeners can highlight it.
      summaryEntry: summary.summaryText ? summaryEntry : undefined,
      fromExtension: false,
    });

    return { cancelled: false, editorText: target.editorText, summaryEntry };
  }

  /**
   * Dispose the session and clean up resources.
   */
  dispose(): void {
    if (this._unsubscribeAgent) {
      this._unsubscribeAgent();
      this._unsubscribeAgent = undefined;
    }

    this._eventListeners = [];
    this.abortRetry();
    this._compactionAbortController?.abort();
    this._autoCompactionAbortController?.abort();
    this._branchSummaryAbortController?.abort();
  }

  // =========================================================================
  // Private Methods
  // =========================================================================

  private _registerTools(config: any): void {
    // Register custom tools if provided
    if (config.customTools) {
      for (const def of config.customTools) {
        this._toolDefinitions.set(def.name, def);
        // Capture snippets and guides for system prompt
        if (def.promptSnippet) {
          this._toolPromptSnippets.set(def.name, def.promptSnippet);
        }
        if (def.promptGuides) {
          this._toolPromptGuides.set(def.name, def.promptGuides);
        }
        if (def.handler) {
          const tool: AgentTool = {
            name: def.name,
            description: def.description,
            parameters: def.parameters,
            handler: def.handler,
          };
          this._toolRegistry.set(def.name, tool);
          this.agent.registerTool(def);
        }
      }
    }
  }

  // =========================================================================
  // Extension Binding
  // =========================================================================

  async bindExtensions(bindings: {
    uiContext?: any;
    commandContextActions?: any;
    shutdownHandler?: () => void;
    onError?: (error: any) => void;
  }): Promise<void> {
    if (bindings.uiContext !== undefined) this._extensionUIContext = bindings.uiContext;
    if (bindings.commandContextActions !== undefined) this._extensionCommandContextActions = bindings.commandContextActions;
    if (bindings.onError !== undefined) this._extensionErrorListener = bindings.onError;

    this._applyExtensionBindings(this._extensionRunner);
    await this._extensionRunner?.emit(this._sessionStartEvent ?? { type: "session_start", reason: "startup" });
  }

  private _applyExtensionBindings(runner: any): void {
    if (runner.setUIContext && this._extensionUIContext) {
      runner.setUIContext(this._extensionUIContext);
    }
    if (runner.bindCommandContext && this._extensionCommandContextActions) {
      runner.bindCommandContext(this._extensionCommandContextActions);
    }
    if (this._extensionErrorListener && runner.onError) {
      runner.onError(this._extensionErrorListener);
    }
  }

  private _getThinkingLevelForModelSwitch(override?: ThinkingLevel): ThinkingLevel {
    const level = override ?? this._thinkingLevel;
    const available = this.getAvailableThinkingLevels();

    if (available.includes(level)) {
      return level;
    }

    return this._clampThinkingLevel(level, available);
  }

  private _clampThinkingLevel(
    level: ThinkingLevel,
    available: ThinkingLevel[]
  ): ThinkingLevel {
    if (available.includes(level)) {
      return level;
    }

    const idx = THINKING_LEVELS.indexOf(level);
    if (idx === -1) {
      return "off";
    }

    for (let i = idx - 1; i >= 0; i--) {
      const level = THINKING_LEVELS[i];
      if (level !== undefined && available.includes(level)) {
        return level;
      }
    }

    return available[0] ?? "off";
  }

  private async _cycleScopedModel(
    direction: "forward" | "backward"
  ): Promise<{ model: Model; thinkingLevel: ThinkingLevel; isScoped: boolean } | undefined> {
    const scopedModels = this._scopedModels.filter((scoped) =>
      this.modelRegistry.hasConfiguredAuth(scoped.model)
    );

    if (scopedModels.length <= 1) return undefined;

    const currentModel = this._model;
    let currentIndex = scopedModels.findIndex((sm) => this._modelsEqual(sm.model, currentModel));
    if (currentIndex === -1) currentIndex = 0;

    const len = scopedModels.length;
    const nextIndex = direction === "forward"
      ? (currentIndex + 1) % len
      : (currentIndex - 1 + len) % len;

    const next = scopedModels[nextIndex];
    if (next === undefined) return undefined;
    const thinkingLevel = this._getThinkingLevelForModelSwitch(next.thinkingLevel);

    this._model = next.model;
    // Update the agent's LLM providers
    this.agent.setModel(next.model);
    this.sessionManager.appendModelChange(next.model.provider, next.model.id);
    this.settingsManager.setDefaultProvider(next.model.provider);
    this.settingsManager.setDefaultModel(next.model.id);
    this.setThinkingLevel(thinkingLevel);

    return {
      model: next.model,
      thinkingLevel: this._thinkingLevel,
      isScoped: true,
    };
  }

  private async _cycleAvailableModel(
    direction: "forward" | "backward"
  ): Promise<{ model: Model; thinkingLevel: ThinkingLevel; isScoped: boolean } | undefined> {
    const availableModels = (await this.modelRegistry.getAvailable()).filter((m) =>
      this.modelRegistry.hasConfiguredAuth(m)
    );
    if (availableModels.length <= 1) return undefined;

    const currentModel = this._model;
    let currentIndex = availableModels.findIndex((m) => this._modelsEqual(m, currentModel));
    if (currentIndex === -1) currentIndex = 0;

    const len = availableModels.length;
    const nextIndex = direction === "forward"
      ? (currentIndex + 1) % len
      : (currentIndex - 1 + len) % len;

    const nextModel = availableModels[nextIndex];
    if (nextModel === undefined) return undefined;
    const thinkingLevel = this._getThinkingLevelForModelSwitch();

    this._model = nextModel;
    // Update the agent's LLM providers
    this.agent.setModel(nextModel);
    this.sessionManager.appendModelChange(nextModel.provider, nextModel.id);
    this.settingsManager.setDefaultProvider(nextModel.provider);
    this.settingsManager.setDefaultModel(nextModel.id);
    this.setThinkingLevel(thinkingLevel);

    return {
      model: nextModel,
      thinkingLevel: this._thinkingLevel,
      isScoped: false,
    };
  }

  private _modelsEqual(a: Model, b: Model | undefined): boolean {
    if (!b) return false;
    return a.provider === b.provider && a.id === b.id;
  }

  protected _findLastAssistantMessage(): any | undefined {
    return this._findLastAssistantInMessages(this._agentState.history);
  }

  protected _findLastAssistantInMessages(messages: { role: string; content?: string }[]): { role: string; content?: string } | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg !== undefined && msg.role === "assistant") {
        return msg;
      }
    }
    return undefined;
  }


  private async _queueSteer(text: string, images?: any[]): Promise<void> {
    // Congestion control: evict oldest if exceeding max size
    if (this._maxSteeringQueueSize && this._maxSteeringQueueSize > 0) {
      while (this._steeringMessages.length >= this._maxSteeringQueueSize) {
        this._steeringMessages.shift();
      }
    }
    this._steeringMessages.push(text);
    this._emitQueueUpdate();

    const content: any[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }

    const turn: ConversationTurn = {
      id: randomUUID(),
      role: "user",
      content,
      timestamp: Date.now(),
    };

    this.agent.steer(turn);
  }

  private async _queueFollowUp(text: string, images?: any[]): Promise<void> {
    // Congestion control: evict oldest if exceeding max size
    if (this._maxFollowUpQueueSize && this._maxFollowUpQueueSize > 0) {
      while (this._followUpMessages.length >= this._maxFollowUpQueueSize) {
        this._followUpMessages.shift();
      }
    }
    this._followUpMessages.push(text);
    this._emitQueueUpdate();

    const content: any[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }

    const turn: ConversationTurn = {
      id: randomUUID(),
      role: "user",
      content,
      timestamp: Date.now(),
    };

    this.agent.followUp(turn);
  }

  private _emitQueueUpdate(): void {
    const event = {
      type: "queue_update",
      steering: [...this._steeringMessages],
      followUp: [...this._followUpMessages],
    };

    for (const l of this._eventListeners) {
      l(event);
    }
  }

  private _handleAgentEvent = (event: any): void => {
    // Sync agent state to session state
    this._agentState = this.agent.getState();

    // Create retry promise synchronously
    this._createRetryPromiseForAgentEnd(event);

    // Emit to extension runner if available
    if (this._extensionRunner) {
      const extEvent = this._convertAgentEventToExtensionEvent(event);
      if (extEvent) {
        this._extensionRunner.emit(extEvent).catch(() => { /* fire-and-forget: lỗi thông báo extension không được phá luồng sự kiện chính */ });
      }
    }

    this._forwardAgentEventToSessionListeners(event);
    // Process event internally (uses colon event types)
    void this._processAgentEvent(event);
  };

  private _forwardAgentEventToSessionListeners(event: any): void {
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

      type = this._mapMessageAndTurnEvents(event, converted, type);
      type = this._mapAgentStartEndEvents(event, converted, type);
      type = this._mapToolExecutionEvents(event, converted, type);
      type = this._mapErrorEvent(event, converted, type);
      type = this._mapMemoryRetrieveEvent(event, converted, type);

      converted.type = type;
      this._emit(converted);
    }
  }

  private _mapMessageAndTurnEvents(event: any, converted: any, type: string): string {
    switch (event.type) {
      case 'message:start':
      case 'message:end':
      case 'message:update':
        converted.turn = event.message || event.turn;
        converted.message = converted.turn;
        break;
      case 'turn:start':
      case 'turn:end':
        converted.round = event.round;
        if (event.type === 'turn:end') converted.toolCallsExecuted = event.toolCallsExecuted;
        if (event.type === 'turn:start') converted.promptLength = event.promptLength;
        break;
    }
    return type;
  }

  private _mapAgentStartEndEvents(event: any, converted: any, type: string): string {
    if (event.type === 'agent:start') {
      type = 'agent_start';
      converted.prompt = event.initialPrompt;
    } else if (event.type === 'agent:end') {
      type = 'agent_end';
      converted.result = event.result;
    }
    return type;
  }

  private _mapToolExecutionEvents(event: any, converted: any, type: string): string {
    switch (event.type) {
      case 'tool:call:start':
        type = 'tool_execution_start';
        converted.toolCallId = event.toolCallId;
        converted.toolName = event.toolName;
        converted.args = event.arguments;
        break;
      case 'tool:call:end':
        type = 'tool_execution_end';
        converted.toolCallId = event.result?.toolCallId;
        converted.toolName = event.result?.toolName;
        converted.result = event.result?.result || event.result?.error;
        converted.isError = event.result?.isError;
        break;
      case 'tool:progress':
        type = 'tool_execution_update';
        converted.toolCallId = event.toolCallId;
        converted.partialResult = event.partialResult;
        if (event.details) converted.details = event.details;
        break;
      case 'tool:error':
        type = 'tool_execution_end';
        converted.toolCallId = event.toolCallId;
        converted.toolName = event.toolName;
        converted.result = event.errorMessage;
        converted.isError = true;
        break;
    }
    return type;
  }

  private _mapErrorEvent(event: any, converted: any, type: string): string {
    if (event.type === 'error') {
      const rawErr = event.message || event.errorMessage || event.error;
      // Sanitize generic 'error' messages to provide more context
      converted.error = typeof rawErr === 'string' && rawErr.toLowerCase() === 'error'
        ? 'Unknown error (see logs for details)'
        : rawErr;
      // Consumers read both field names: interactive-mode reads event.message,
      // the controller reads event.error. Emitting only one of them made the
      // message unreachable, and the UI fell back to a generic 'Lỗi'.
      converted.message = converted.error;
    }
    return type;
  }

  private _mapMemoryRetrieveEvent(event: any, converted: any, type: string): string {
    if (event.type === 'memory:retrieve') {
      type = 'memory_retrieve';
      converted.query = event.query;
      converted.memoriesRetrieved = event.memoriesRetrieved;
    }
    return type;
  }
  // =========================================================================
  // Agent Connection Management
  // =========================================================================

  private _disconnectFromAgent(): void {
    if (this._unsubscribeAgent) {
      this._unsubscribeAgent();
      this._unsubscribeAgent = undefined;
    }
  }

  private _reconnectToAgent(): void {
    if (this._unsubscribeAgent) return; // Already connected
    this._unsubscribeAgent = this.agent.subscribe(this._handleAgentEvent);
  }

  private _createRetryPromiseForAgentEnd(_event: any): void {
    // Session-level retry is disabled — agent-loop is the single retry layer.
    return;
  }

  private async _processAgentEvent(event: any): Promise<void> {
    // Reset retry abort flag when retry ends
    if (event.type === 'auto_retry_end') {
      this._retryAborted = false;
    }

    // Streaming runs emit `message`; non-streaming runs emit `turn`. Both name the
    // same payload, and reading only `turn` dropped every streamed turn from
    // persistence, auto-retry bookkeeping and queue draining.
    const speaker: any = event.turn || event.message;

    // When a user message starts, check queue and remove it
    if (event.type === "message:start" && speaker?.role === "user") {
      this._handleUserMessageQueueRemoval(speaker);
    }

    // Emit to listeners (skip colon events and raw error—already converted)
    if (!event.type.includes(':') && event.type !== 'error') {
      this._emit(event);
    }

    // Handle session persistence
    if (event.type === "message:end" && speaker) {
      this._handleMessageEndPersistence(speaker);
    }

    this._persistErrorEventForForensics(event);

    // Check auto-retry and auto-compaction after agent completes
    if (event.type === "agent:end" && this._lastAssistantMessage) {
      const msg = this._lastAssistantMessage;
      this._lastAssistantMessage = undefined;

      await this._handleAgentEndCompleted(msg);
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
  private _persistErrorEventForForensics(event: any): void {
    if (event.type !== "error" || typeof event.message !== "string" || event.message.length === 0) {
      return;
    }
    try {
      this.sessionManager.appendCustomEntry("agent_error", {
        message: event.message,
        round: event.round,
        ...(typeof event.stack === "string" ? { stack: event.stack } : {}),
      });
    } catch {
      // Best-effort: persistence failure must not break the event flow.
    }
  }

  private _handleUserMessageQueueRemoval(speaker: any): void {
    this._overflowRecoveryAttempted = false;
    const messageText = this._getUserMessageText(speaker);
    if (messageText) {
      const steeringIndex = this._steeringMessages.indexOf(messageText);
      if (steeringIndex !== -1) {
        this._steeringMessages.splice(steeringIndex, 1);
        this._emitQueueUpdate();
      } else {
        const followUpIndex = this._followUpMessages.indexOf(messageText);
        if (followUpIndex !== -1) {
          this._followUpMessages.splice(followUpIndex, 1);
          this._emitQueueUpdate();
        }
      }
    }
  }

  private _handleMessageEndPersistence(speaker: any): void {
    if (speaker.role === "user" || speaker.role === "assistant" || speaker.role === "tool") {
      this.sessionManager.appendMessage(speaker);
    }

    if (speaker.role === "assistant") {
      this._lastAssistantMessage = speaker;
      const assistantMsg = speaker;
      if (assistantMsg.stopReason !== "error") {
        this._overflowRecoveryAttempted = false;
      }

      if (assistantMsg.stopReason !== "error" && this._retryAttempt > 0) {
        this._emit({
          type: "auto_retry_end",
          success: true,
          attempt: this._retryAttempt,
          requestId: this._currentRetryRequestId,
          circuitBreakerKey: this._currentRetryCircuitBreakerKey,
        });
        this._retryAttempt = 0;
        this._currentRetryRequestId = undefined;
        this._currentRetryCircuitBreakerKey = undefined;
      }
    }
  }

  private async _handleAgentEndCompleted(message: any): Promise<void> {
    if (this._isRetryableError(message)) {
      const didRetry = await this._handleRetryableError(message);
      if (didRetry) return;
    }

    this._resolveRetry();

    // Flush any pending bash messages from streaming
    this._flushPendingBashMessages();

    // Record performance metrics if tracking enabled
    if (this._enablePerformanceTracking && this._performanceTracker) {
      this._performanceTracker.record();
    }

    // Auto-compaction if enabled (handles both overflow and threshold)
    const compactionConfig = this._config.compaction ?? {};
    const autoCompact = compactionConfig.autoCompact !== false; // default true
    if (autoCompact && message) {
      await this._checkCompaction(message, false);
    }
  }

  private _getUserMessageText(message: any): string {
    if (message.role !== "user") return "";

    const content = message.content;
    if (typeof content === "string") return content;

    const textBlocks = (content as any[]).filter((c) => c.type === "text");
    return textBlocks.map((c) => c.text).join("");
  }

  private _emit(event: any): void {
    for (const l of this._eventListeners) {
      l(event);
    }
  }

  /**
   * Check if error has already been retried at stream level (AgentLoop).
   * Prevents double-retry between Layer 1 (stream) and Layer 2 (turn).
   */
  private _isStreamRetryExhausted(errorMessage: string): boolean {
    return isStreamRetryExhaustedMessage(errorMessage);
  }

  /**
   * Extract the original error message without the stream retry marker.
   */
  private _stripStreamRetryMarker(errorMessage: string): string {
    return stripStreamRetryMarker(errorMessage);
  }

  private _isRetryableError(message: any): boolean {
    if (!message?.errorMessage) return false;

    // Don't retry if stream-level retries were already exhausted
    if (this._isStreamRetryExhausted(message.errorMessage)) {
      return false;
    }

    // Use shared retry policy for consistent error classification
    const originalError = this._stripStreamRetryMarker(message.errorMessage);
    const err: any = new Error(originalError);
    // Preserve status/code from original message if available
    if (message.status) err.status = message.status;
    if (message.code) err.code = message.code;

    return isRetryableLLMError(err);
  }

  private async _handleRetryableError(_message: any): Promise<boolean> {
    // Session-level retry is disabled — agent-loop is the single retry layer.
    return false;
  }

  private _resolveRetry(): void {
    if (this._retryResolve) {
      this._retryResolve();
      this._retryResolve = undefined;
      this._retryPromise = undefined;
    }
  }

  // =========================================================================
  // Agent state accessors (circumvent strict typing)
  // =========================================================================

  private get _agentState(): any {
    const agent = this.agent as any;
    // Prefer agent.runner.state (the actual runtime state)
    if (agent?.runner?.state) {
      const state = agent.runner.state;
      if (!state.messages && state.history) {
        state.messages = state.history; // alias for compatibility
      }
      return state;
    }
    // Also check agent.state (for mocks and direct assignment)
    if (agent?.state) {
      const state = agent.state;
      if (!state.messages && state.history) {
        state.messages = state.history;
      }
      return state;
    }
    // Fallback to cached local state
    return this._agentStateData;
  }

  private set _agentState(val: any) {
    // Update cached state
    this._agentStateData = val;
    // Also try to update agent's state if possible
    const agent = this.agent as any;
    if (agent?.runner) {
      agent.runner.state = val;
    } else if (agent?.state) {
      agent.state = val;
    }
  }

  // =========================================================================
  // Compaction Logic
  // =========================================================================

  /**
   * Check if auto-compaction should run based on context usage or overflow.
   * Called after agent_end.
   */
  private async _checkCompaction(assistantMessage: any, skipAbortedCheck = true): Promise<void> {
    const settings = this.settingsManager.getCompactionSettingsForModel(this._model);
    if (!settings.enabled) return;

    // Skip if aborted (user cancelled) unless explicitly checking
    if (skipAbortedCheck && assistantMessage.stopReason === 'aborted') return;

    const contextWindow = this._model?.contextWindow ?? 0;

    // Skip overflow check if message from different model
    const sameModel = this._model && assistantMessage.provider === this._model.provider && assistantMessage.model === this._model.id;

    // Skip if this assistant message is older than the latest compaction boundary
    const compactionEntry = this.sessionManager.getLatestCompactionEntry(this.sessionManager.getBranch());
    const assistantIsFromBeforeCompaction = compactionEntry && assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
    if (assistantIsFromBeforeCompaction) return;

    // Case 1: Overflow - LLM returned context overflow error
    if (sameModel && isContextOverflow(assistantMessage, contextWindow)) {
      await this.handleOverflowRecovery(assistantMessage);
      return;
    }

    // Case 2: Threshold - context size approaching limit
    let contextTokens: number;
    if (assistantMessage.stopReason === 'error') {
      // Estimate from all messages since no usage data
      const estimate = estimateContextUsage(this._agentState.history);
      if (estimate.lastUsageIndex === null) return; // No usage at all
      // Verify usage is after latest compaction
      if (compactionEntry && estimate.lastUsageIndex !== null) {
        const usageMsg = this._agentState.history[estimate.lastUsageIndex];
        if (usageMsg.role === 'assistant' && usageMsg.timestamp <= new Date(compactionEntry.timestamp).getTime()) {
          return; // Usage is stale (pre-compaction)
        }
      }
      contextTokens = estimate.tokens;
    } else {
      contextTokens = calculateContextTokens(assistantMessage.usage);
    }

    if (shouldCompact(contextTokens, contextWindow, settings)) {
      await this._runAutoCompaction('threshold', false);
    }
  }

  private async handleOverflowRecovery(_assistantMessage: any): Promise<void> {
    if (this._overflowRecoveryAttempted) {
      this._emit({
        type: 'compaction_end',
        reason: 'overflow',
        result: undefined,
        aborted: false,
        willRetry: false,
        errorMessage: 'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.',
      });
      return;
    }

    this._overflowRecoveryAttempted = true;
    // Remove error message from agent state (it remains in session history)
    const messages = this._agentState.history;
    if (messages.length > 0 && messages[messages.length - 1].role === 'assistant') {
      this._agentState.history = messages.slice(0, -1);
    }

    await this._runAutoCompaction('overflow', true);
  }

  /**
   * Run auto-compaction with given reason.
   * @param reason 'overflow' | 'threshold'
   * @param willRetry If true, calls agent.continue() after compaction
   */
  private async _runAutoCompaction(reason: 'overflow' | 'threshold', willRetry: boolean): Promise<void> {
    if (this.isCompacting) return;

    this._emit({ type: 'compaction_start', reason });
    this._autoCompactionAbortController = new AbortController();

    try {
      const input = await this._resolveAutoCompactionInput(reason, willRetry);
      if (!input.ok) return;
      const { preparation, model, auth } = input;

      const compactResult = await this._callAutoCompactionModel(
        preparation,
        model,
        auth.apiKey,
        this._autoCompactionAbortController.signal,
        auth.headers
      );

      await this._applyAutoCompactionResult(reason, willRetry, compactResult);

      this._scheduleAutoCompactionRecovery(willRetry);
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : 'compaction failed';
      this._emit({
        type: 'compaction_end',
        reason,
        result: undefined,
        aborted: false,
        willRetry,
        errorMessage: reason === 'overflow' ? `Context overflow recovery failed: ${errorMessage}` : `Auto-compaction failed: ${errorMessage}`,
      });
    } finally {
      this._autoCompactionAbortController = undefined;
    }
  }

  private async _resolveAutoCompactionInput(
    reason: 'overflow' | 'threshold',
    willRetry: boolean,
  ): Promise<AutoCompactionInput> {
    const entries = this.sessionManager.getBranch();
    const settings = this.settingsManager.getCompactionSettingsForModel(this._model);

    const model = this._model;
    if (!model) {
      this._emitAutoCompactionUnavailableEnd(reason, willRetry);
      return { ok: false };
    }

    const auth = await this.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok || !auth.apiKey) {
      this._emitAutoCompactionUnavailableEnd(reason, willRetry);
      return { ok: false };
    }

    const preparation = prepareCompaction(entries, settings);
    if (!preparation) {
      this._emitAutoCompactionUnavailableEnd(reason, willRetry);
      return { ok: false };
    }

    return { ok: true, preparation, model, auth: { apiKey: auth.apiKey, headers: auth.headers } };
  }

  private _emitAutoCompactionUnavailableEnd(reason: 'overflow' | 'threshold', willRetry: boolean): void {
    this._emit({
      type: 'compaction_end',
      reason,
      result: undefined,
      aborted: false,
      willRetry,
    });
  }

  private async _callAutoCompactionModel(
    preparation: NonNullable<ReturnType<typeof prepareCompaction>>,
    model: Model,
    apiKey: string,
    signal: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<Awaited<ReturnType<typeof performCompaction>>> {
    // Call compact (calls LLM via performCompaction)
    return performCompaction(
      preparation,
      model,
      apiKey,
      headers,
      undefined,
      signal,
      this.thinkingLevel
    );
  }

  private async _applyAutoCompactionResult(
    reason: 'overflow' | 'threshold',
    willRetry: boolean,
    compactResult: Awaited<ReturnType<typeof performCompaction>>,
  ): Promise<void> {
    // Append compaction entry to session
    this.sessionManager.appendCompaction(
      compactResult.summary,
      compactResult.firstKeptEntryId,
      compactResult.tokensBefore,
      compactResult.details,
      false // fromExtension
    );

    // Update compaction metrics via AgentLoop
    const tokensSaved = compactResult.tokensBefore - compactResult.tokensAfter;
    this.agent?.getRunner()?.recordCompaction(tokensSaved);

    // Rebuild agent state messages from session
    const sessionContext = this.sessionManager.buildSessionContext();
    this._agentState.history = sessionContext.messages;

    this._emit({
      type: 'compaction_end',
      reason,
      result: {
        summary: compactResult.summary,
        tokensBefore: compactResult.tokensBefore,
        entriesAdded: 1,
      },
      aborted: false,
      willRetry,
    });
  }

  private _scheduleAutoCompactionRecovery(willRetry: boolean): void {
    if (willRetry) {
      // Remove any error message that triggered overflow (already done above, but double-check)
      this._resumeAgentAfterCompaction();
    } else if (this.isStreaming) {
      // Kick the loop if queued messages exist
      this._resumeAgentAfterCompaction();
    }
  }

  private _resumeAgentAfterCompaction(): void {
    setTimeout(() => {
      this.agent.resume().catch(() => { /* fire-and-forget: lỗi resume được agent tự log/xử lý nội bộ */ });
    }, 0);
  }

  /**
   * Convert AgentEvent to ExtensionEvent for extension consumption.
   * Returns undefined if event should not be forwarded.
   */
  private _convertAgentEventToExtensionEvent(event: any): any {
    // Map event types
    switch (event.type) {
      case 'agent:start':
        return { type: 'agent_start', prompt: event.initialPrompt, model: this._model };
      case 'agent:end':
        return { type: 'agent_end', messages: this._agentState.history, success: event.result?.success };
      case 'turn:start':
        return { type: 'turn_start', round: event.round, promptLength: event.promptLength };
      case 'turn:end':
        return { type: 'turn_end', round: event.round, toolCallsExecuted: event.toolCallsExecuted };
      case 'message:start':
        return { type: 'message_start', turn: event.turn };
      case 'message:end':
        return { type: 'message_end', turn: event.turn };
      case 'tool:call:start':
        return { type: 'tool_call', toolName: event.toolName, toolCallId: event.toolCallId, input: event.arguments };
      case 'tool:call:end': {
        const result = event.result;
        let payload: string | undefined;
        if (result.isError) {
          payload = result.error;
        } else {
          // Prefer 'result' field for backward compatibility, else use 'content'
          if (result.result !== undefined) {
            payload = result.result;
          } else if (Array.isArray(result.content)) {
            payload = result.content
              .filter((c: any) => c.type === 'text')
              .map((c: any) => c.text)
              .join('\n');
          } else {
            payload = result.content;
          }
        }
        return {
          type: 'tool_result',
          toolName: result.toolName,
          toolCallId: result.toolCallId,
          result: payload,
          isError: result.isError,
        };
      }
      case 'memory:retrieve':
        return { type: 'memory_retrieve', query: event.query, memoriesRetrieved: event.memoriesRetrieved };
      default:
        return undefined;
    }
  }



  /**
   * Get performance tracking statistics (if enabled)
   */
  getPerformanceStats(): {
    sampleCount: number;
    timeSpanMS: number;
    avgCpuUserMS: number;
    avgCpuSystemMS: number;
    avgRSSMB: number;
    avgHeapUsedMB: number;
    peakRSSMB: number;
    peakHeapUsedMB: number;
  } | null {
    if (!this._performanceTracker) return null;
    return this._performanceTracker.getStats();
  }

  /**
   * Stop performance tracking and destroy internal tracker
   */
  stopPerformanceTracking(): void {
    this._performanceTracker?.stop();
  }

  // =========================================================================
  // Additional Interface Methods (for TUI compatibility)
  // =========================================================================

  get autoCompactionEnabled(): boolean {
    return this.settingsManager.getCompactionEnabled();
  }

  setAutoCompactionEnabled(enabled: boolean): void {
    this.settingsManager.setCompactionEnabled(enabled);
  }

  abortBranchSummary(): void {
    this._branchSummaryAbortController?.abort();
  }

  getTree(): SessionTreeNode[] {
    return this.sessionManager.getTree();
  }

  getLeafId(): string | null {
    return this.sessionManager.getLeafId();
  }

  getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
    const entries = this.sessionManager.getEntries();
    const result: Array<{ entryId: string; text: string }> = [];

    for (const entry of entries) {
      if (entry.type !== "message") continue;
      if (entry.message.role !== "user") continue;
      const text = this._extractUserMessageText(entry.message.content);
      if (text) {
        result.push({ entryId: entry.id, text });
      }
    }

    return result;
  }

  private _extractUserMessageText(content: string | Array<{ type: string; text?: string }>): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .filter((c): c is { type: "text"; text: string } => c.type === "text")
        .map((c) => c.text)
        .join("");
    }
    return "";
  }

  getLastAssistantText(): string | undefined {
    const messages = this.messages.slice().reverse();
    for (const msg of messages) {
      if (msg.role !== "assistant") continue;
      const assistantMsg = msg;
      if (assistantMsg.stopReason === "aborted" && (!assistantMsg.content || assistantMsg.content.length === 0)) continue;
      const contentBlocks = assistantMsg.content || [];
      const text = contentBlocks
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("");
      if (text) return text.trim();
    }
    return undefined;
  }

  getSessionStats(): SessionStats {
    const msgs = this.messages;
    const userMessages = msgs.filter(m => m.role === "user").length;
    const assistantMessages = msgs.filter(m => m.role === "assistant").length;
    // The live loop records tool turns with role 'tool' (ConversationTurn
    // shape), while a session restored from disk goes through
    // convertSessionMessagesToLlm and carries role 'toolResult'. Counting only
    // one of them reported 0 tool results for any session that had not been
    // resumed.
    const toolResults = msgs.filter(m => m.role === "tool" || m.role === "toolResult").length;

    let toolCalls = 0;
    let totalInput = 0;
    let totalOutput = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalCost = 0;

    for (const msg of msgs) {
      if (msg.role === "assistant") {
        toolCalls += (msg.content || []).filter((c: any) => c.type === "toolCall").length;
        const usage = msg.usage || {};
        totalInput += usage.input || 0;
        totalOutput += usage.output || 0;
        totalCacheRead += usage.cacheRead || 0;
        totalCacheWrite += usage.cacheWrite || 0;
        totalCost += usage.cost?.total || 0;
      }
    }

    return {
      sessionFile: this.sessionManager.getSessionFile(),
      sessionId: this.sessionManager.getSessionId(),
      userMessages,
      assistantMessages,
      toolCalls,
      toolResults,
      totalMessages: msgs.length,
      tokens: {
        input: totalInput,
        output: totalOutput,
        cacheRead: totalCacheRead,
        cacheWrite: totalCacheWrite,
        total: totalInput + totalOutput + totalCacheRead + totalCacheWrite,
      },
      cost: totalCost,
      contextUsage: this.getContextUsage(),
    };
  }

  getContextUsage(): { tokens: number; contextWindow: number; percent: number } | undefined {
    const model = this._model;
    if (!model) return undefined;
    const contextWindow = model.contextWindow ?? 0;
    if (contextWindow <= 0) return undefined;
    const estimate = estimateContextUsage(this._agentState.history);
    const percent = (estimate.tokens / contextWindow) * 100;
    return { tokens: estimate.tokens, contextWindow, percent };
  }

}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Parse a skill block from message text.
 */
export function parseSkillBlock(text: string): {
  name: string;
  location: string;
  content: string;
  userMessage: string | undefined;
} | null {
  const match = text.match(
    /^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/
  );

  if (!match) return null;

  const name = match[1];
  const location = match[2];
  const content = match[3];
  if (name === undefined || location === undefined || content === undefined) return null;

  return {
    name,
    location,
    content,
    userMessage: match[4]?.trim() || undefined,
  };
}
