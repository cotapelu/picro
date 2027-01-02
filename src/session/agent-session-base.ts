// SPDX-License-Identifier: Apache-2.0
//
// Iteration 130g (slices 4a-4e): file đã <500 dòng sau khi tách toàn bộ logic
// sang 8 modules (agent-session-{helpers,state-part,tooling-part,tree,compaction,
// events,prompt} + các part trong chain). max-lines disable đã bỏ — rule bật
// nguyên. Phần còn lại: facade public API + constructor + deps-bag wiring.
/* eslint-disable complexity, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */

import type { ThinkingLevel } from "../agent/types.js";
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
// Iteration 130g slice 4d-1: agent event handling → agent-session-events.ts (deps-bag).
import { handleAgentEvent, processAgentEvent, type AgentEventDeps } from "./agent-session-events.js";
// Iteration 130g slice 4d-2: prompt execution → agent-session-prompt.ts; stats/fork/last-assistant → helpers.
import { runPrompt, type PromptDeps } from "./agent-session-prompt.js";
import type { Model } from "../llm/index.js";
import { PerformanceTracker } from "../runtime/performance-tracker.js";

// Backward compatible alias
import type { SessionTreeNode } from "../session/session-manager.js";

import type {
  AgentSessionInitConfig,
  PerformanceStats,
  SessionStats,
} from "./agent-session-types.js";

// Re-export parseSkillBlock (body → agent-session-helpers.ts, iter 130g 4e).
export { parseSkillBlock } from "./agent-session-helpers.js";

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
// Iteration 130: pure helpers + constants moved to agent-session-helpers.ts
// (behavior-preserving; class delegates — pattern iter 128/129).
import {
  type SessionEventListener,
  extractTextFromTurn,
  getUserMessageText,
  extractUserMessageText,
  findLastAssistantInMessages,
  computeContextUsage,
  computeSessionStats,
  collectUserMessagesForForking,
  computeLastAssistantText,
} from "./agent-session-helpers.js";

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
export class AgentSessionBase extends AgentSessionToolingPart {

  /** Iteration 130f slice 4c: compaction deps bag (gán trong _initFromConfig). */
  private _compactionDeps!: CompactionDeps;

  /** Iteration 130g slice 4d-1: agent event deps bag (gán TRƯỚC _createEmitterAndSubscribeAgent). */
  private _eventsDeps!: AgentEventDeps;

  /** Iteration 130g slice 4d-2: prompt deps bag. */
  private _promptDeps!: PromptDeps;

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

    // Event deps PHẢI sẵn trước khi subscribe agent (event có thể tới ngay).
    this._eventsDeps = this._buildEventsDeps();
    this._promptDeps = this._buildPromptDeps();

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

  /** Iteration 130g slice 4d-2: prompt deps bag — seams trỏ về instance. */
  private _buildPromptDeps(): PromptDeps {
    return {
      isStreaming: () => this.isStreaming,
      flushPendingBashMessages: () => this._flushPendingBashMessages(),
      setPromptRunning: (v) => { this._isPromptRunning = v; },
      waitForRetry: () => this.waitForRetry(),
      queueSteer: (text, images) => this._queueSteer(text, images),
      queueFollowUp: (text, images) => this._queueFollowUp(text, images),
      getModel: () => this.model,
      modelRegistry: this.modelRegistry,
      drainPendingNextTurnMessages: () => {
        const msgs = this._pendingNextTurnMessages;
        this._pendingNextTurnMessages = [];
        return msgs;
      },
      getAgentState: () => this._agentState,
      agent: this.agent,
    };
  }

  /** Iteration 130g slice 4d-1: event deps bag — mọi seam trỏ về instance. */
  private _buildEventsDeps(): AgentEventDeps {
    return {
      emit: (event) => this._emit(event),
      sessionManager: this.sessionManager,
      syncAgentState: () => { this._agentState = this.agent.getState(); },
      getExtensionRunner: () => this._extensionRunner,
      convertAgentEventToExtensionEvent: (event) => this._convertAgentEventToExtensionEvent(event),
      createRetryPromiseForAgentEnd: (event) => this._createRetryPromiseForAgentEnd(event),
      emitQueueUpdate: () => this._emitQueueUpdate(),
      getSteeringMessages: () => this._steeringMessages,
      getFollowUpMessages: () => this._followUpMessages,
      getOverflowRecoveryAttempted: () => this._overflowRecoveryAttempted,
      setOverflowRecoveryAttempted: (v) => { this._overflowRecoveryAttempted = v; },
      getLastAssistant: () => this._lastAssistantMessage,
      setLastAssistant: (m) => { this._lastAssistantMessage = m; },
      getRetryAttempt: () => this._retryAttempt,
      setRetryAttempt: (v) => { this._retryAttempt = v; },
      getCurrentRetryRequestId: () => this._currentRetryRequestId,
      setCurrentRetryRequestId: (v) => { this._currentRetryRequestId = v; },
      getCurrentRetryCircuitBreakerKey: () => this._currentRetryCircuitBreakerKey,
      setCurrentRetryCircuitBreakerKey: (v) => { this._currentRetryCircuitBreakerKey = v; },
      getRetryAborted: () => this._retryAborted,
      setRetryAborted: (v) => { this._retryAborted = v; },
      isRetryableError: (message) => this._isRetryableError(message),
      handleRetryableError: (message) => this._handleRetryableError(message),
      resolveRetry: () => this._resolveRetry(),
      flushPendingBashMessages: () => this._flushPendingBashMessages(),
      getPerformanceTrackingEnabled: () => this._enablePerformanceTracking,
      getPerformanceTracker: () => this._performanceTracker,
      getCompactionConfig: () => this._config.compaction,
      checkCompaction: (message, skipAbortedCheck) => this._checkCompaction(message, skipAbortedCheck),
    };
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

  getPerformanceStats(): PerformanceStats | null {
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

  /** Scoped models for cycling (from --models flag) */
   get scopedModels(): ReadonlyArray<{
    model: Model;
    thinkingLevel?: ThinkingLevel;
  }> {
    return this._scopedModels;
  }

  /**
   * Send a prompt to the agent.
   */
  async prompt(text: string, options?: {
    expandPromptTemplates?: boolean;
    images?: any[];
    streamingBehavior?: "steer" | "followUp";
  }): Promise<void> {
    return runPrompt(this._promptDeps, text, options);
  }

  /** Handle prompt when already streaming – queue appropriately */

  /** Validate model and auth before running prompt */

  /** Build user conversation turn from text and optional images */

  /** Prepare initial turns including any pending next-turn messages */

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

  protected _extractTextFromTurn(content: any[]): string {
    return extractTextFromTurn(content);
  }

  /**
   * Abort current operation.
   */
  abort(): void {
    this.abortRetry();
    this.agent.abort();
  }

  abortCompaction(): void {
    this._compactionAbortController?.abort();
    this._autoCompactionAbortController?.abort();
  }

  

  async exportToHtml(): Promise<string> {
    return (this.sessionManager as any).exportToHtml?.() ?? '';
  }

  async exportToJsonl(): Promise<string> {
    return (this.sessionManager as any).exportToJsonl?.() ?? '';
  }

  setSessionName(name: string): void {
    (this.sessionManager as any).setSessionName?.(name);
  }

  get followUpMode(): "all" | "one-at-a-time" {
    return this.settingsManager.getFollowUpMode();
  }

  setFollowUpMode(mode: "all" | "one-at-a-time"): void {
    this.settingsManager.setFollowUpMode(mode);
  }

  get steeringMode(): "all" | "one-at-a-time" {
    return this.settingsManager.getSteeringMode();
  }

  setSteeringMode(mode: "all" | "one-at-a-time"): void {
    this.settingsManager.setSteeringMode(mode);
  }

  async reload(): Promise<void> {
    (this.sessionManager as any).reload?.();
  }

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

  /** Hook trả summary sẵn: branchWithSummary + label + đọc entry vừa tạo. */

  /** Xác định newLeafId + editorText theo loại target entry (message user / custom_message / khác). */

  /** Apply branch (summary/resetLeaf/branch) + cập nhật agent history + emit session_tree. */

  protected _findLastAssistantInMessages(messages: { role: string; content?: string }[]): { role: string; content?: string } | undefined {
    return findLastAssistantInMessages(messages);
  }

  private _handleAgentEvent = (event: any): void => {
    // Iteration 130g slice 4d-1: body → agent-session-events.ts (deps bag,
    // seam-preserving: syncAgentState/callbacks trỏ về instance).
    handleAgentEvent(this._eventsDeps, event);
  };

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

  // protected (không private): class không còn gọi internally sau khi tách
  // module, nhưng test white-box gọi trực tiếp (×45) — precedent iter 124.
  protected async _processAgentEvent(event: any): Promise<void> {
    return processAgentEvent(this._eventsDeps, event);
  }

  // protected: test white-box gọi trực tiếp (×8) — precedent iter 124.
  protected _getUserMessageText(message: any): string {
    return getUserMessageText(message);
  }

  /**
   * Run auto-compaction with given reason.
   * @param reason 'overflow' | 'threshold'
   * @param willRetry If true, calls agent.continue() after compaction
   */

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
    return collectUserMessagesForForking(this.sessionManager);
  }

  // protected: test white-box gọi trực tiếp (×7) — class không còn gọi internally.
  protected _extractUserMessageText(content: string | Array<{ type: string; text?: string }>): string {
    return extractUserMessageText(content);
  }

  getLastAssistantText(): string | undefined {
    return computeLastAssistantText(this.messages);
  }

  getSessionStats(): SessionStats {
    return computeSessionStats({
      messages: this.messages,
      sessionManager: this.sessionManager,
      model: this.model,
      agentHistory: this._agentState.history,
    });
  }

  getContextUsage(): { tokens: number; contextWindow: number; percent: number } | undefined {
    return computeContextUsage(this.model, this._agentState.history);
  }

}