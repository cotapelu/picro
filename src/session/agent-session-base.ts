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
  ThinkingLevel,
  ConversationTurn,
  ToolDefinition
} from "../agent/types.js";
import { Agent } from "../agent/agent.js";
// Iteration 130 slice 2: state/getters/_agentState/_emit/performance moved to
// agent-session-state-part.ts (AgentSessionStatePart) — instance members nằm
// trên instance nên test white-box `as any` không vỡ (pattern iter 128/129).
// Iteration 130c slice 3: tools + models/thinking + extensions clusters moved to
// agent-session-tooling-part.ts (AgentSessionToolingPart extends AgentSessionStatePart).
import { AgentSessionToolingPart } from "./agent-session-tooling-part.js";
// Iteration 130e slice 4b: tree navigation → agent-session-tree.ts (deps-bag functions).
import { navigateTreeTo, type NavigateTreeOptions, type NavigateTreeResult } from "./agent-session-tree.js";
// Iteration 130f slice 4c: compaction → agent-session-compaction.ts (deps-bag functions).
import { compactSession, checkCompaction, runAutoCompaction as runAutoCompactionModule, type CompactionDeps } from "./agent-session-compaction.js";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../runtime/auth-guidance.js";
import type { Model } from "../llm/index.js";
import type { ModelRegistry } from "./model-registry.js";
import { PerformanceTracker } from "../runtime/performance-tracker.js";

// Backward compatible alias
import type { SessionManager, SessionTreeNode } from "../session/session-manager.js";
import type { SettingsManager } from "../runtime/settings-manager.js";
import type { ResourceLoader } from "../runtime/resource-loader.js";
import { estimateContextUsage } from "../session/compaction.js";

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
// Iteration 130: pure helpers + constants moved to agent-session-helpers.ts
// (behavior-preserving; class delegates — pattern iter 128/129).
import {
  type SessionEventListener,
  extractTextFromTurn,
  getUserMessageText,
  extractUserMessageText,
  findLastAssistantInMessages,
  mapMessageAndTurnEvents,
  mapAgentStartEndEvents,
  mapToolExecutionEvents,
  mapErrorEvent,
  mapMemoryRetrieveEvent,
} from "./agent-session-helpers.js";

// ============================================================================
// Constants
// ============================================================================

// ============================================================================
// Helper Types
// ============================================================================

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
/** Input config của AgentSession constructor (extracted type — iter 130 slice 2). */
type AgentSessionInitConfig = {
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
};

export class AgentSessionBase extends AgentSessionToolingPart {

  /** Iteration 130f slice 4c: compaction deps bag (gán trong _initFromConfig). */
  private _compactionDeps!: CompactionDeps;

  /**
   * Create a new AgentSession.
   *
   * @param config - Configuration for the session
   */
  constructor(config: AgentSessionInitConfig) {
    // Core deps readonly gán trong AgentSessionStatePart constructor (TS17009).
    super({
      agent: config.agent,
      sessionManager: config.sessionManager,
      settingsManager: config.settingsManager,
      resourceLoader: config.resourceLoader,
      modelRegistry: config.modelRegistry,
    });
    this._initFromConfig(config);
  }

  /**
   * Iteration 130 slice 2: body constructor tách ra để constructor ≤50 dòng
   * (super đã chạy trước khi gọi — thứ tự init giữ nguyên văn).
   */
  private _initFromConfig(config: AgentSessionInitConfig): void {
    this._cwd = config.cwd;
    this._scopedModels = config.scopedModels ?? [];
    this._config = config;
    // NOTE: Không set getSteeringMessages/getFollowUpMessages hooks.
    // AgentLoop sẽ dùng trực tiếp steeringQueue và followUpQueue từ Agent.
    // _steeringMessages và _followUpMessages chỉ để UI hiển thị.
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

    this._compactionDeps = this._buildCompactionDeps();
  }


  /** Iteration 130f slice 4c: compaction body → agent-session-compaction.ts (deps bag). */
  async compact(): Promise<void> {
    return compactSession(this._compactionDeps);
  }

  private async _checkCompaction(assistantMessage: any, skipAbortedCheck = true): Promise<void> {
    return checkCompaction(this._compactionDeps, assistantMessage, skipAbortedCheck);
  }

  /** Iteration 130f slice 4c: body → agent-session-compaction.ts. Delegate giữ
   *  white-box test seam (tests spy/replace session._runAutoCompaction ×16). */
  private async _runAutoCompaction(reason: 'overflow' | 'threshold', willRetry: boolean): Promise<void> {
    return runAutoCompactionModule(this._compactionDeps, reason, willRetry);
  }

  /** Iteration 130f slice 4c: compaction deps bag — getters vì _model/_agentState
   *  mutate sau construction; abort controllers + overflow flag get/set. Tách
   *  method vì _initFromConfig vượt gate 50 dòng khi thêm wiring. */
  private _buildCompactionDeps(): CompactionDeps {
    return {
      sessionManager: this.sessionManager,
      settingsManager: this.settingsManager,
      modelRegistry: this.modelRegistry,
      config: this._config,
      agent: this.agent,
      emit: (event) => this._emit(event),
      getModel: () => this.model,
      getThinkingLevel: () => this.thinkingLevel,
      isCompacting: () => this.isCompacting,
      isStreaming: () => this.isStreaming,
      getAgentState: () => this._agentState,
      getCompactionAbortController: () => this._compactionAbortController,
      setCompactionAbortController: (c) => { this._compactionAbortController = c; },
      getAutoCompactionAbortController: () => this._autoCompactionAbortController,
      setAutoCompactionAbortController: (c) => { this._autoCompactionAbortController = c; },
      getOverflowRecoveryAttempted: () => this._overflowRecoveryAttempted,
      setOverflowRecoveryAttempted: (v) => { this._overflowRecoveryAttempted = v; },
      disconnectFromAgent: () => this._disconnectFromAgent(),
      reconnectToAgent: () => this._reconnectToAgent(),
      abort: () => this.abort(),
      runAutoCompaction: (reason, willRetry) => this._runAutoCompaction(reason, willRetry),
    };
  }


  private _createEmitterAndSubscribeAgent(): void {
    // Subscribe to agent events for internal handling
    this._unsubscribeAgent = this.agent.subscribe(this._handleAgentEvent);
  }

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

  stopPerformanceTracking(): void {
    this._performanceTracker?.stop();
  }

  protected _maybeCreatePerformanceTracker(): void {
    if (this._enablePerformanceTracking) {
      this._performanceTracker = new PerformanceTracker({ autoStart: true });
    }
  }

  // =========================================================================
  // Public Properties
  // =========================================================================

  /** Scoped models for cycling (from --models flag) */
   get scopedModels(): ReadonlyArray<{
    model: Model;
    thinkingLevel?: ThinkingLevel;
  }> {
    return this._scopedModels;
  }

  // =========================================================================
  // Tool Management
  // =========================================================================

  // =========================================================================
  // Model Management
  // =========================================================================

  // =========================================================================
  // Thinking Level Management
  // =========================================================================

  // =========================================================================
  // Extension Flag Support
  // =========================================================================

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

  /**
   * Queue a follow-up message (runs after agent stops).
   */

  /**
   * Send a custom message to the session.
   */

  /**
   * Clear all queued messages and return them.
   */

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

  /**
   * Extract plain text from content blocks.
   */
  protected _extractTextFromTurn(content: any[]): string {
    return extractTextFromTurn(content);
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

  // =========================================================================
  // Bash Execution
  // =========================================================================

  /**
   * Record an in-app bash command result (!cmd / !!cmd) in session history.
   * Distinct from the LLM `bash` tool call (that goes through toolResult).
   * Used by executeBash and by extensions.
   */

  /**
   * Cancel running bash command.
   */

  /**
   * Flush pending bash messages to agent state and session.
   * Called after agent turn completes to maintain proper message ordering.
   */

  // =========================================================================
  // Session Management
  // =========================================================================
  

  /**
   * Execute a bash command (`!cmd` / `!!cmd` in the TUI, extensions).
   *
   * Runs REAL bash through the same structured executor as the bash tool. The
   * previous implementation delegated to agent.executeBash / agent.getTool —
   * neither exists on Agent — so it always returned {output:'', exitCode:1}
   * and `!cmd` was silently broken. abortBash() now cancels the live command.
   */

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
  /** Iteration 130e slice 4b: tree navigation body → agent-session-tree.ts (deps bag). */
  async navigateTree(
    targetId: string,
    options: NavigateTreeOptions = {},
  ): Promise<NavigateTreeResult> {
    return navigateTreeTo({
      sessionManager: this.sessionManager,
      modelRegistry: this.modelRegistry,
      getModel: () => this.model,
      getAgentState: () => this._agentState,
      getExtensionRunner: () => this._extensionRunner,
      emit: (event) => this._emit(event),
    }, targetId, options);
  }

  /** Validate target entry tồn tại + model có sẵn cho summarize; trả targetEntry. */

  /**
   * Extension hook session_before_tree: có thể cancel, trả summary-entry sẵn
   * (kèm branchWithSummary + label), hoặc cập nhật instructions/label.
   * Lỗi extension → bỏ qua, đi tiếp với mặc định (hành vi cũ).
   */

  /** Hook trả summary sẵn: branchWithSummary + label + đọc entry vừa tạo. */

  /**
   * Sinh branch summary qua LLM khi được yêu cầu. Trả {} khi không sinh;
   * { aborted: true } khi bị abort; throw khi thiếu API key / LLM lỗi.
   */

  /** Xác định newLeafId + editorText theo loại target entry (message user / custom_message / khác). */

  /** Apply branch (summary/resetLeaf/branch) + cập nhật agent history + emit session_tree. */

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

  // =========================================================================
  // Extension Binding
  // =========================================================================

  protected _findLastAssistantInMessages(messages: { role: string; content?: string }[]): { role: string; content?: string } | undefined {
    return findLastAssistantInMessages(messages);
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
    return mapMessageAndTurnEvents(event, converted, type);
  }

  private _mapAgentStartEndEvents(event: any, converted: any, type: string): string {
    return mapAgentStartEndEvents(event, converted, type);
  }

  private _mapToolExecutionEvents(event: any, converted: any, type: string): string {
    return mapToolExecutionEvents(event, converted, type);
  }

  private _mapErrorEvent(event: any, converted: any, type: string): string {
    return mapErrorEvent(event, converted, type);
  }

  private _mapMemoryRetrieveEvent(event: any, converted: any, type: string): string {
    return mapMemoryRetrieveEvent(event, converted, type);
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
    return getUserMessageText(message);
  }

  /**
   * Check if error has already been retried at stream level (AgentLoop).
   * Prevents double-retry between Layer 1 (stream) and Layer 2 (turn).
   */

  /**
   * Extract the original error message without the stream retry marker.
   */

  // =========================================================================
  // Agent state accessors (circumvent strict typing)
  // =========================================================================

  // =========================================================================
  // Compaction Logic
  // =========================================================================

  /**
   * Check if auto-compaction should run based on context usage or overflow.
   * Called after agent_end.
   */

  /**
   * Run auto-compaction with given reason.
   * @param reason 'overflow' | 'threshold'
   * @param willRetry If true, calls agent.continue() after compaction
   */

  // =========================================================================
  // Additional Interface Methods (for TUI compatibility)
  // =========================================================================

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
    return extractUserMessageText(content);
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
