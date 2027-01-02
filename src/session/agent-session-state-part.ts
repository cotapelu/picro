// SPDX-License-Identifier: Apache-2.0

/**
 * AgentSessionStatePart — instance state, core deps, state getters, agent-state
 * cache, event emission and performance tracking, extracted from
 * agent-session-base.ts (iteration 130 slice 2 — God Object split, pattern
 * iter 128/129: AgentSessionBase extends AgentSessionStatePart).
 *
 * Bodies verbatim from agent-session-base.ts (private → protected where
 * cross-part). Core deps stay `readonly` — assigned here via the deps
 * constructor so AgentBase's constructor (subclass) cannot assign them.
 * Instance members nằm trên instance → test white-box `as any` không vỡ.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { Agent } from "../agent/agent.js";
import type { SessionManager } from "./session-manager.js";
import type { SettingsManager } from "../runtime/settings-manager.js";
import type { ResourceLoader } from "../runtime/resource-loader.js";
import type { ModelRegistry } from "./model-registry.js";
import type { Model } from "../llm/index.js";
import { randomUUID } from "node:crypto";
import type { AgentRuntimeState, ThinkingLevel, ToolDefinition, ConversationTurn } from "../agent/types.js";
import type { AgentTool } from "./agent-types.js";
import { DEFAULT_THINKING_LEVEL, type SessionEventListener, emitQueueUpdateTo, isStreamRetryExhausted, stripStreamRetryMarker } from "./agent-session-helpers.js";
import { isRetryableLLMError } from "../agent/retry-policy.js";

/** 5 core deps readonly — gán trong constructor part (subclass không assign được readonly). */
export interface AgentSessionCoreDeps {
  agent: Agent;
  sessionManager: SessionManager;
  settingsManager: SettingsManager;
  resourceLoader: ResourceLoader;
  modelRegistry: ModelRegistry;
}

export class AgentSessionStatePart {
  // Core dependencies (readonly; gán qua constructor deps — xem AgentSessionCoreDeps)
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  readonly resourceLoader: ResourceLoader;
  readonly modelRegistry: ModelRegistry;

  // Core dependencies

  // Config (subset of AgentSessionConfig)
  protected _config!: any;
  // Extension runner
  protected _extensionRunner?: any;
  // Extension UI binding
  protected _extensionUIContext?: any;
  protected _extensionCommandContextActions?: any;
  protected _extensionErrorListener?: (error: any) => void;
  protected _sessionStartEvent?: any;
  // Queue size limits
  protected _maxSteeringQueueSize?: number;
  protected _maxFollowUpQueueSize?: number;
  // Performance tracking
  protected _performanceTracker?: any;
  protected _enablePerformanceTracking = false;

  // State
  protected _scopedModels!: Array<{ model: Model; thinkingLevel?: ThinkingLevel }>;
  protected _cwd!: string;
  // Dormant state: production không đọc, nhưng test white-box khóa hành vi
  // (protected để noUnusedLocals không báo while giữ khả năng nối lại sau).
  protected _initialActiveToolNames?: string[];
  protected _allowedToolNames?: Set<string>;

  // Event subscription state
  protected _unsubscribeAgent?: () => void;
  protected _eventListeners: SessionEventListener[] = [];

  // Cached agent state (when agent.runner.state not yet available)
  protected _agentStateData: any = { history: [] };

  // Queue tracking for UI display
  protected _steeringMessages: string[] = [];
  protected _followUpMessages: string[] = [];

  // Compaction state
  protected _compactionAbortController: AbortController | undefined;
  protected _autoCompactionAbortController: AbortController | undefined;
  protected _overflowRecoveryAttempted = false;

  // Bash execution state
  protected _bashAbortController: AbortController | undefined;
  protected _pendingBashMessages: any[] = [];

  // Branch summarization state
  protected _branchSummaryAbortController: AbortController | undefined;

  // Retry state
  protected _retryAbortController: AbortController | undefined;
  protected _retryAttempt = 0;
  protected _retryPromise: Promise<void> | undefined;
  protected _retryResolve: (() => void) | undefined;
  protected _retryAborted = false;
  protected _isPromptRunning = false;
  // Current retry metadata for correlation
  protected _currentRetryRequestId: string | undefined;
  protected _currentRetryCircuitBreakerKey: string | undefined;
  // Retry metrics for Prometheus
  // Tool registry
  protected _toolRegistry: Map<string, AgentTool> = new Map();
  protected _toolDefinitions: Map<string, ToolDefinition> = new Map();
  protected _toolPromptSnippets: Map<string, string> = new Map();
  protected _toolPromptGuidelines: Map<string, string[]> = new Map();
  protected _toolPromptGuides: Map<string, string[]> = new Map();

  // System prompt
  protected _baseSystemPrompt = "";

  // Current model (stored locally for session)
  protected _model?: Model;
  protected _thinkingLevel: ThinkingLevel = DEFAULT_THINKING_LEVEL;

  // Pending next turn messages (custom messages for next turn)
  protected _pendingNextTurnMessages: any[] = [];

  // Last assistant message for auto-compaction check
  protected _lastAssistantMessage: any | undefined = undefined;

  constructor(deps: AgentSessionCoreDeps) {
    this.agent = deps.agent;
    this.sessionManager = deps.sessionManager;
    this.settingsManager = deps.settingsManager;
    this.resourceLoader = deps.resourceLoader;
    this.modelRegistry = deps.modelRegistry;
  }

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

  /** Whether a bash command is currently running */
  get isBashRunning(): boolean {
    return this._bashAbortController !== undefined;
  }

  /** Whether there are pending bash messages waiting to be flushed */
  get hasPendingBashMessages(): boolean {
    return this._pendingBashMessages.length > 0;
  }

  get autoCompactionEnabled(): boolean {
    return this.settingsManager.getCompactionEnabled();
  }

  // For pi-coding-agent InteractiveMode compatibility
  getBashExecutor(): any {
    return null;
  }

  getBashOperations(): any {
    return null;
  }

  /** Get pending steering messages (read-only) */
  getSteeringMessages(): readonly string[] {
    return this._steeringMessages;
  }

  /** Get pending follow-up messages (read-only) */
  getFollowUpMessages(): readonly string[] {
    return this._followUpMessages;
  }

  /**
   * Get performance tracking statistics (if enabled)
   */

  /**
   * Stop performance tracking and destroy internal tracker
   */

  setAutoCompactionEnabled(enabled: boolean): void {
    this.settingsManager.setCompactionEnabled(enabled);
  }

  protected get _agentState(): any {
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

  protected set _agentState(val: any) {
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

  protected _emit(event: any): void {
    for (const l of this._eventListeners) {
      l(event);
    }
  }

  async steer(text: string, images?: any[]): Promise<void> {
    await this._queueSteer(text, images);
  }

  async followUp(text: string, images?: any[]): Promise<void> {
    await this._queueFollowUp(text, images);
  }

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

  clearQueue(): { steering: string[]; followUp: string[] } {
    const steering = [...this._steeringMessages];
    const followUp = [...this._followUpMessages];

    this._steeringMessages = [];
    this._followUpMessages = [];
    this.agent.clearAllQueues();

    return { steering, followUp };
  }

  protected async _queueSteer(text: string, images?: any[]): Promise<void> {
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

  protected async _queueFollowUp(text: string, images?: any[]): Promise<void> {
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

  protected _emitQueueUpdate(): void {
    emitQueueUpdateTo({
      eventListeners: this._eventListeners,
      steeringMessages: this._steeringMessages,
      followUpMessages: this._followUpMessages,
    });
  }

  abortRetry(): void {
    this._retryAborted = true;
    if (this._retryAbortController) {
      this._retryAbortController.abort();
      this._retryAbortController = undefined;
    }
    this._resolveRetry();
  }

  async waitForRetry(): Promise<void> {
    if (this._retryPromise) {
      await this._retryPromise;
    }
  }

  protected _createRetryPromiseForAgentEnd(_event: any): void {
    // Session-level retry is disabled — agent-loop is the single retry layer.
    return;
  }

  protected _isStreamRetryExhausted(errorMessage: string): boolean {
    return isStreamRetryExhausted(errorMessage);
  }

  protected _stripStreamRetryMarker(errorMessage: string): string {
    return stripStreamRetryMarker(errorMessage);
  }

  protected _isRetryableError(message: any): boolean {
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

  protected async _handleRetryableError(_message: any): Promise<boolean> {
    // Session-level retry is disabled — agent-loop is the single retry layer.
    return false;
  }

  protected _resolveRetry(): void {
    if (this._retryResolve) {
      this._retryResolve();
      this._retryResolve = undefined;
      this._retryPromise = undefined;
    }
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
}
