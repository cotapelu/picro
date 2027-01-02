// SPDX-License-Identifier: Apache-2.0

/**
 * AgentSessionToolingPart — tool registry/definitions/prompt-snippets, model
 * & thinking-level management, and extension binding, extracted from
 * agent-session-base.ts (iteration 130c slice 3 — God Object split, pattern
 * iter 128/129: AgentSessionBase extends AgentLoopToolingPart... i.e.
 * AgentSessionBase extends AgentSessionToolingPart extends AgentSessionStatePart).
 *
 * Refs-analysis BEFORE the move: every method touches only StatePart members
 * (fields/getters), same-cluster methods, or pure helpers — zero Base-only
 * references, so the child->parent call direction holds. Bodies verbatim
 * (private -> protected where cross-part). Instance members stay on the
 * instance — white-box tests unaffected.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { Model } from "../llm/index.js";
import type { ThinkingLevel, ToolDefinition } from "../agent/types.js";
import type { AgentTool } from "./agent-types.js";
import { executeBash as executeBashCommand } from "../tools/bash-tool.js";
import { AgentSessionStatePart } from "./agent-session-state-part.js";
import {
  buildSessionSystemPrompt,
  clampThinkingLevel,
  modelsEqual,
  findLastAssistantInMessages,
  resolveThinkingLevelForModelSwitch,
  convertAgentEventToExtensionEvent,
  THINKING_LEVELS,
  THINKING_LEVELS_WITH_XHIGH,
} from "./agent-session-helpers.js";

export class AgentSessionToolingPart extends AgentSessionStatePart {
  protected _populateToolDefinitionsFromAgent(): void {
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
  protected _buildSystemPrompt(): string {
    return buildSessionSystemPrompt({
      selectedTools: this.getActiveToolNames(),
      toolPromptSnippets: this._toolPromptSnippets,
      toolPromptGuidelines: this._toolPromptGuidelines,
      toolPromptGuides: this._toolPromptGuides,
      cwd: this._cwd,
      settingsManager: this.settingsManager,
      resourceLoader: this.resourceLoader,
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

  /**
   * Update scoped models for cycling.
   */
  setScopedModels(
    scopedModels: Array<{ model: Model; thinkingLevel?: ThinkingLevel }>
  ): void {
    this._scopedModels = scopedModels;
  }

  protected _registerTools(config: any): void {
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

  protected _applyExtensionBindings(runner: any): void {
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

  protected _getThinkingLevelForModelSwitch(override?: ThinkingLevel): ThinkingLevel {
    return resolveThinkingLevelForModelSwitch({
      currentThinkingLevel: this._thinkingLevel,
      availableLevels: this.getAvailableThinkingLevels(),
      override,
    });
  }

  protected _clampThinkingLevel(
    level: ThinkingLevel,
    available: ThinkingLevel[]
  ): ThinkingLevel {
    return clampThinkingLevel(level, available);
  }

  protected async _cycleScopedModel(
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

  protected async _cycleAvailableModel(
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

  protected _modelsEqual(a: Model, b: Model | undefined): boolean {
    return modelsEqual(a, b);
  }

  protected _findLastAssistantMessage(): any | undefined {
    return findLastAssistantInMessages(this._agentState.history);
  }

  /**
   * Convert AgentEvent to ExtensionEvent for extension consumption.
   * Returns undefined if event should not be forwarded.
   */
  protected _convertAgentEventToExtensionEvent(event: any): any {
    return convertAgentEventToExtensionEvent(event, { model: this._model, agentHistory: this._agentState.history });
  }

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

  abortBash(): void {
    this._bashAbortController?.abort();
  }

  protected _flushPendingBashMessages(): void {
    if (this._pendingBashMessages.length === 0) return;

    for (const bashMessage of this._pendingBashMessages) {
      this._agentState.history.push(bashMessage);
      this.sessionManager?.appendMessage(bashMessage);
    }

    this._pendingBashMessages = [];
  }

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
}
