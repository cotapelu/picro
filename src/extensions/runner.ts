// SPDX-License-Identifier: Apache-2.0

/**
 * Extensions Runner - Run extensions and emit events
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { Extension, ExtensionRuntime, ExtensionCommand, LoadExtensionsResult, BeforeAgentStartEventResult, InputEventResult } from "./types.js";
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

/**
 * Create extension runtime
 */
export function createExtensionRuntime(): ExtensionRuntime {
  return {
    flagValues: new Map(),
    pendingProviderRegistrations: [],
  };
}

/**
 * ExtensionRunner - manages extension execution
 */
/** Handler extension nhận event payload (emit(event: any) nen payload giữ any). */
type ExtensionEventHandler = (event: any) => unknown;

export class ExtensionRunner {
  private extensions: Extension[] = [];
  private runtime: ExtensionRuntime;
  private handlers: Map<string, Set<ExtensionEventHandler>> = new Map();
  private _uiContext?: any;

  constructor(runtime?: ExtensionRuntime) {
    this.runtime = runtime ?? createExtensionRuntime();
  }

  /**
   * Load extensions
   */
  loadExtensions(result: LoadExtensionsResult): void {
    this.extensions = result.extensions;
    this.runtime = result.runtime;
  }

  /**
   * Check if there are handlers for an event type
   */
  hasHandlers(eventType: string): boolean {
    const handlers = this.handlers.get(eventType);
    return handlers !== undefined && handlers.size > 0;
  }

  /**
   * Register a handler for an event
   */
  on(eventType: string, handler: ExtensionEventHandler): () => void {
    if (!this.handlers.has(eventType)) {
      this.handlers.set(eventType, new Set());
    }
    const handlers = this.handlers.get(eventType);
    if (handlers === undefined) {
      throw new Error(`Handlers not initialized for ${eventType}`);
    }
    handlers.add(handler);

    return () => {
      this.handlers.get(eventType)?.delete(handler);
    };
  }

  /**
   * Emit an event to all handlers
   */
  async emit(event: any): Promise<any> {
    const handlers = this.handlers.get(event.type);
    if (!handlers || handlers.size === 0) {
      return undefined;
    }

    let result: any;
    for (const handler of handlers) {
      try {
        result = await handler(event);
      } catch (error) {
        logger.error(`Error in handler for ${event.type}:`, { error: error });
      }
    }

    return result;
  }

  /**
   * Emit before_agent_start event
   */
  async emitBeforeAgentStart(
    prompt: string,
    images: any[],
    systemPrompt: string,
    options: any
  ): Promise<BeforeAgentStartEventResult | undefined> {
    return this.emit({
      type: "before_agent_start",
      prompt,
      images,
      systemPrompt,
      ...options,
    });
  }

  /**
   * Emit input event
   */
  async emitInput(
    text: string,
    images: any[],
    source: string
  ): Promise<InputEventResult> {
    const result = await this.emit({
      type: "input",
      text,
      images,
      source,
    });

    return result ?? { action: "pass" };
  }

  /**
   * Get a command by name
   */
  getCommand(name: string): ExtensionCommand | undefined {
    for (const ext of this.extensions) {
      const command = ext.commands.get(name);
      if (command) {
        return command;
      }
    }
    return undefined;
  }

  /**
   * Get all commands
   */
  getCommands(): ExtensionCommand[] {
    const commands: ExtensionCommand[] = [];
    for (const ext of this.extensions) {
      for (const cmd of ext.commands.values()) {
        commands.push(cmd);
      }
    }
    return commands;
  }

  /**
   * Get all tools from extensions
   */
  getTools(): any[] {
    const tools: any[] = [];
    for (const ext of this.extensions) {
      for (const tool of ext.tools.values()) {
        tools.push(tool);
      }
    }
    return tools;
  }

  /**
   * Get flag value
   */
  getFlag(name: string): string | boolean | undefined {
    return this.runtime.flagValues.get(name);
  }

  /**
   * Set flag value
   */
  setFlag(name: string, value: string | boolean): void {
    this.runtime.flagValues.set(name, value);
  }

  /**
   * Emit resources_discover event to gather additional resource paths from extensions.
   */
  async emitResourcesDiscover(cwd: string, reason: string): Promise<{
    skillPaths: Array<{ path: string; extensionPath: string }>;
    promptPaths: Array<{ path: string; extensionPath: string }>;
    themePaths: Array<{ path: string; extensionPath: string }>;
  }> {
    const result = await this.emit({
      type: 'resources_discover',
      cwd,
      reason,
    });
    return result ?? { skillPaths: [], promptPaths: [], themePaths: [] };
  }

  /**
   * Invalidate the runner
   */
  invalidate(_message: string): void {
    // Clear all handlers
    this.handlers.clear();
    this.extensions = [];
  }

  // =========================================================================
  // UI Binding Support
  // =========================================================================

  setUIContext(uiContext: any): void {
    this._uiContext = uiContext;
  }

  bindCommandContext(_actions: any): void {
    // Command context actions không được lưu trữ bởi runner (xem ghi chú trong class).
    // Giữ method để tương thích caller; không có hành vi phụ.
  }

  bindCore(actions: any): void {
    Object.assign(this.runtime, actions);
  }

  onError(_handler: (error: any) => void): () => void {
    // Runner không phát error listener (emit chỉ log lỗi handler).
    // Giữ API tương thích; không có hành vi phụ.
    return () => { /* no-op unsubscribe: runner không phát error listener */ };
  }

  createContext(): any {
    return {
      ui: this._uiContext,
      hasUI: !!this._uiContext,
      cwd: '',
      sessionManager: null,
      modelRegistry: null,
      model: undefined,
      isIdle: () => false,
      signal: undefined,
      abort: () => { /* fallback context: không có run đang chạy để abort */ },
      hasPendingMessages: () => false,
      shutdown: () => { /* fallback context: không có gì để shutdown */ },
      getContextUsage: () => undefined,
      compact: () => { /* fallback context: không có session để compact */ },
      getSystemPrompt: () => '',
    };
  }

  /**
   * Create command context
   */
  createCommandContext(): any {
    // Will be populated with actual implementation
    return {};
  }

  // =========================================================================
  // UI Provider Methods (stubs for extension UI integration)
  // =========================================================================

  /**
   * Provide autocomplete suggestions
   */
  async provideAutocomplete(_context: any): Promise<any[]> {
    return [];
  }

  /**
   * Render a message (for extended message rendering)
   */
  async renderMessage(_message: any, _options?: any): Promise<any | null> {
    return null;
  }

  /**
   * Render tool execution result
   */
  async renderToolExecution(_toolName: string, _input: any, _output: any, _options?: any): Promise<any> {
    return {};
  }

  /**
   * Create a widget
   */
  async createWidget(_options: any): Promise<void> {
    // no-op
  }

  /**
   * Select string (e.g., file picker)
   */
  async selectString(_options: any): Promise<string | undefined> {
    return undefined;
  }

  getRegisteredCommands(): any[] {
    const commands: any[] = [];
    for (const ext of this.extensions) {
      for (const [name, cmd] of ext.commands) {
        commands.push({
          invocationName: name,
          name: name,
          description: cmd.description,
          getArgumentCompletions: (cmd as any).getArgumentCompletions ?? (() => []),
        });
      }
    }
    return commands;
  }

  getShortcuts(_resolvedKeybindings: any): Map<any, any> {
    // Return empty map; extensions can provide shortcuts
    return new Map();
  }

  getShortcutDiagnostics(): any[] { return []; }
  getCommandDiagnostics(): any[] { return []; }
  getMessageRenderer(_customType: string): any { return undefined; }
  getAllRegisteredTools(): any[] {
    const tools: any[] = [];
    for (const ext of this.extensions) {
      for (const tool of ext.tools.values()) tools.push(tool);
    }
    return tools;
  }
  getToolDefinition(toolName: string): any {
    for (const ext of this.extensions) {
      const tool = ext.tools.get(toolName);
      if (tool) return tool;
    }
    return undefined;
  }
  getExtensionPaths(): string[] {
    return this.extensions.map(ext => ext.path);
  }
  getUIContext(): any { return this._uiContext; }
  getFlags(): Map<string, any> {
    const flags = new Map<string, any>();
    for (const ext of this.extensions) {
      for (const [name, flag] of ext.flags) flags.set(name, flag);
    }
    return flags;
  }
  getFlagValues(): Map<string, boolean | string> { return this.runtime.flagValues; }
  setFlagValue(name: string, value: boolean | string): void { this.runtime.flagValues.set(name, value); }
}

/**
 * Emit session shutdown event
 */
export async function emitSessionShutdownEvent(
  runner: ExtensionRunner,
  event: any
): Promise<void> {
  await runner.emit(event);
}