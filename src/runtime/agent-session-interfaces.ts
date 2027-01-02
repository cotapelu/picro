// SPDX-License-Identifier: Apache-2.0
/**
 * Shared types for agent session interface.
 *
 * Refactored (EVOLUTION.md Planned): the original monolithic `AgentSessionInterface`
 * (~50 members) was split into focused interfaces per the Interface Segregation
 * Principle. `AgentSessionInterface` is kept as a composition type so existing
 * consumers keep working without changes.
 *
 * Used by both agent runtime and TUI components.
 */

import type { SessionTreeNode, SessionEntry } from "../session/session-manager.js";
import type { SessionStats } from "../session/agent-session-types.js";
import type { MarkdownTransformer } from "../modes/interactive/renderers/markdown-transform.js";
import type { ContextUsage } from "../utils/context-usage.js";
import type { AuthStorage } from "../session/auth-storage.js";
import type { AgentSessionServices } from "../session/agent-session-services.js";
import type { SettingsManager } from "./settings-manager.js";
import type { ToolDefinition, ThinkingLevel } from "../agent/types.js";
import type { Model } from "../llm/types.js";

/* ------------------------------------------------------------------ */
/* Focused interfaces                                                 */
/* ------------------------------------------------------------------ */

/** Session lifecycle: prompt, abort, subscribe, messages, streaming state. */
export interface ISessionLifecycle {
  prompt(text: string, options?: { images?: unknown[] }): Promise<void>;
  subscribe(listener: (event: AgentSessionRuntimeEvent) => void): () => void;
  abort(): void;
  messages: Array<{ role: string; content: unknown[] }>;
  isStreaming: boolean;
}

/** Thinking level control. */
export interface IThinkingLevel {
  get thinkingLevel(): "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  setThinkingLevel(level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh"): void;
}

/** Optional performance metrics. */
export interface IPerformanceStats {
  getPerformanceStats?(): {
    sampleCount: number;
    timeSpanMS: number;
    avgCpuUserMS: number;
    avgCpuSystemMS: number;
    avgRSSMB: number;
    avgHeapUsedMB: number;
    peakRSSMB: number;
    peakHeapUsedMB: number;
  } | null;
}

/** Queue management (steering / follow-up). */
export interface IQueueManager {
  getSteeringMessages(): readonly string[];
  getFollowUpMessages(): readonly string[];
  clearQueue(): { steering: string[]; followUp: string[] };
}

/** Tool definitions and activation. */
export interface IToolManager {
  getToolDefinition(name: string): ToolDefinition | undefined;
  getTools(): Array<{ name: string; description: string; parameters: unknown }>;
  getActiveTools(): string[];
  setActiveTools(names: string[]): void;
}

/** Model handling. */
export interface IModelManager {
  get model(): Model | undefined;
  cycleModel(
    direction?: "forward" | "backward",
  ): Promise<{ model: Model; thinkingLevel: ThinkingLevel; isScoped: boolean } | undefined>;
  setModel(model: Model): Promise<void>;
}

/** Compaction control. */
export interface ICompaction {
  setAutoCompactionEnabled(enabled: boolean): void;
  getContextUsage(): { tokens: number; contextWindow: number; percent: number } | undefined;
  compact(customInstructions?: { customInstructions?: string }): Promise<void>;
  abortCompaction(): void;
}

/** Retry control. */
export interface IRetry {
  abortRetry(): void;
}

/** Bash execution recording / abort. */
export interface IBashExecution {
  recordBashResult(
    command: string,
    output: string,
    exitCode: number,
    cancelled: boolean,
    truncated: boolean,
    fullOutputPath?: string,
    options?: { excludeFromContext?: boolean },
  ): void;
  abortBash(): void;
}

/** Tree navigation and session branching. */
export interface ISessionNav {
  getTree(): SessionTreeNode[];
  getLeafId(): string | null;
  navigateTree(
    branchId: string,
    options?: { summarize?: boolean; customInstructions?: string },
  ): Promise<{ cancelled: boolean; selectedText?: string }>;
  getSessionStats(): SessionStats;
  getUserMessagesForForking(): Array<{ entryId: string; text: string }>;
  getLastAssistantText(): string | undefined;
}

/** Session context (nested managers, extension runner, reload). */
export interface ISessionContext {
  sessionManager: {
    getSessionName(): string | undefined;
    getEntries(): SessionEntry[];
    getCwd(): string;
    setSessionName(name: string): void;
  };
  settingsManager: {
    getMermaidRenderingMode?: () => "off" | "on" | "streaming";
    getTerminalCapabilityOverrides?: () => Record<string, unknown>;
    getTuiMode?: () => string;
    getShowHardwareCursor?: () => boolean;
    getFullscreenCopyOnSelect?: () => boolean;
    getFullscreenWheelScrollLines?: () => number;
    getFullscreenScrollbar?: () => boolean;
    getPromptGuidelines?: () => string[];
  };
  extensionRunner: {
    getMarkdownTransformers?: () => readonly MarkdownTransformer[];
  } | undefined;
  reload?(): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Composition type (backward-compatible)                             */
/* ------------------------------------------------------------------ */

/**
 * Agent session interface - full interface for UI to interact with session.
 *
 * Composition of all focused interfaces. Existing consumers that reference
 * `AgentSessionInterface` continue to work unchanged.
 */
export type AgentSessionInterface = ISessionLifecycle &
  IThinkingLevel &
  IPerformanceStats &
  IQueueManager &
  IToolManager &
  IModelManager &
  ICompaction &
  IRetry &
  IBashExecution &
  ISessionNav &
  ISessionContext;

/* ------------------------------------------------------------------ */
/* Agent session runtime interface for UI                             */
/* ------------------------------------------------------------------ */

/**
 * Agent session runtime interface for UI.
 *
 * `session` is typed as `AgentSessionInterface` (the composition type above),
 * so all focused capabilities remain reachable through `runtime.session`.
 */
export interface AgentSessionRuntimeInterface {
  session: AgentSessionInterface;
  sessionManager: {
    getSessionName(): string | undefined;
    getEntries(): SessionEntry[];
    getCwd(): string;
    setSessionName(name: string): void;
  };
  services: AgentSessionServices;
  cwd: string;
  // Prompting (high-level API)
  prompt(text: string, options?: { images?: unknown[] }): Promise<void>;
  // Session management
  newSession(): Promise<{ cancelled: boolean }>;
  switchSession(path: string): Promise<{ cancelled: boolean }>;
  fork(entryId: string, options?: { position?: "before" | "at" }): Promise<{
    cancelled: boolean;
    selectedText?: string;
  }>;
  listSessions(): Promise<
    Array<{
      id: string;
      path: string;
      cwd: string;
      modified?: Date;
      name?: string;
      firstMessage?: string;
    }>
  >;
  setBeforeSessionInvalidate(handler: () => void): void;
  setRebindSession(handler: (sessionPath?: string) => Promise<void>): void;
  // Settings access
  get settings(): SettingsManager;
  // Thinking level (delegated to session)
  get thinkingLevel(): "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  setThinkingLevel(
    level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh",
  ): void;
  // Current model (may be undefined if not configured)
  get model(): Model | undefined;
  // Auth
  get authStorage(): AuthStorage;
  // Clipboard (optional, may use system)
  copyToClipboard(text: string): Promise<void>;

  /**
   * Context occupancy of the last LLM request: provider-reported usage when
   * available, otherwise the ContextBuilder's truncation-aware estimate.
   * NOT a whole-history estimate.
   */
  getActualContextUsage(): ContextUsage | undefined;
  // Context usage (full session history estimate)
  getContextUsage(): ContextUsage | undefined;

  // Performance tracking (optional; null when tracker not enabled)
  getPerformanceStats?(): {
    sampleCount: number;
    timeSpanMS: number;
    avgCpuUserMS: number;
    avgCpuSystemMS: number;
    avgRSSMB: number;
    avgHeapUsedMB: number;
    peakRSSMB: number;
    peakHeapUsedMB: number;
  } | null;
}

/**
 * Agent session event types (subset for UI handling)
 *
 * Legacy aliases (agent:start, message:start, tool:call:start, etc.) are
 * accepted by `session.subscribe` even though they are not in this union —
 * the sessionEventHandlers map in interactive-controller-base.ts handles both
 * naming conventions.
 */
export type AgentSessionRuntimeEvent =
  // Agent lifecycle
  | { type: "agent_start" }
  | { type: "agent_end" }
  | { type: "agent:start" }
  | { type: "agent:end" }
  | { type: "agent_settled" }
  | { type: "agent:settled" }
  // Messages
  | { type: "message_start"; message: { role: string; id?: string } }
  | { type: "message:start"; message: { role: string; id?: string } }
  | { type: "message_update"; message: { role: string; content?: unknown[] } }
  | { type: "message:update"; message: { role: string; content?: unknown[] } }
  | { type: "message_end"; message: { role: string; stopReason?: string } }
  | { type: "message:end"; message: { role: string; stopReason?: string } }
  // Tool execution
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool:call:start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_execution_update"; toolCallId: string; partialResult?: unknown }
  | { type: "tool:progress"; toolCallId: string; partialResult?: unknown }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      result: unknown;
      isError?: boolean;
    }
  | { type: "tool:call:end"; toolCallId: string; result: unknown; isError?: boolean }
  | { type: "tool:error"; toolCallId: string; errorMessage?: string }
  | { type: "tool:error"; toolCallId: string; partial?: unknown }
  // Queue
  | { type: "queue_update"; steering: readonly string[]; followUp: readonly string[] }
  // Compaction
  | {
      type: "compaction_start";
      reason?: "manual" | "auto" | "overflow";
    }
  | {
      type: "compaction_end";
      reason?: "manual" | "auto" | "overflow";
      aborted?: boolean;
      willRetry?: boolean;
      errorMessage?: string;
      summary?: string;
      tokensBefore?: number;
    }
  // Retry
  | {
      type: "auto_retry_start";
      attempt: number;
      maxAttempts?: number;
      delayMs?: number;
      errorMessage?: string;
      requestId?: string;
      circuitBreakerKey?: string;
    }
  | {
      type: "auto_retry_end";
      success: boolean;
      attempt?: number;
      finalError?: string;
      requestId?: string;
      circuitBreakerKey?: string;
    }
  // Model change
  | { type: "model_change"; model: Model }
  // Session tree update
  | { type: "session_tree" }
  // Session info changed
  | { type: "session_info_changed" }
  // Errors
  | { type: "error"; error: string }
  // Truncation
  | { type: "truncated_continue"; continuation: number; max: number };
