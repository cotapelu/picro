// SPDX-License-Identifier: Apache-2.0
/**
 * Core type definitions for the agent system.
 * Designed independently with a different structure from pi-agent-legacy.
 */

import type { Model, Usage, Message as LlmMessage } from '../llm/index.js';

// ============================================================================
// Basic Types
// ============================================================================

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export type StopReason = 'stop' | 'length' | 'toolUse' | 'aborted' | 'error' | 'max_rounds';

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export type ToolExecutionStrategy = 'sequential' | 'parallel';

export type TransportType = 'sse' | 'websocket' | 'polling';

// ============================================================================
// Message Types
// ============================================================================

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ImageBlock {
  type: 'image';
  data: string; // base64
  mimeType?: string;
}

export interface ThinkingBlock {
  type: 'thinking';
  thinking: string;
  thinkingSignature?: string;
}

export interface ToolCallBlock {
  type: 'toolCall';
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ContentBlock = TextBlock | ImageBlock | ThinkingBlock | ToolCallBlock;

export interface BaseTurn {
  id?: string;
  timestamp: number;
}

export interface SystemTurn extends BaseTurn {
  role: 'system';
  content: TextBlock[];
  /** Complete definitions of tools that become available at this point. */
  toolsAdded?: any[];
  /** Tools that stop being available at this point. */
  toolsRemoved?: any[];
  timestamp: number;
}

export interface UserTurn extends BaseTurn {
  role: 'user';
  content: (TextBlock | { type: 'image'; data: string; mimeType: string })[];
}

export interface AssistantTurn extends BaseTurn {
  role: 'assistant';
  content: ContentBlock[];
  stopReason?: StopReason;
  errorMessage?: string;
  usage?: Usage;
}

export interface ToolTurn extends BaseTurn {
  role: 'tool';
  toolCallId: string;
  toolName: string;
  content: (TextBlock | ImageBlock)[];
  isError: boolean;
  details?: Record<string, unknown>;
}

export type ConversationTurn = SystemTurn | UserTurn | AssistantTurn | ToolTurn;

// Helper to check turn types
export const isSystemTurn = (turn: ConversationTurn): turn is SystemTurn => turn.role === 'system';
export const isUserTurn = (turn: ConversationTurn): turn is UserTurn => turn.role === 'user';
export const isAssistantTurn = (turn: ConversationTurn): turn is AssistantTurn => turn.role === 'assistant';
export const isToolTurn = (turn: ConversationTurn): turn is ToolTurn => turn.role === 'tool';

// ============================================================================
// Tool Types
// ============================================================================

// Tool metadata only – no handler (compatible with llm-context/ai)
// Handler is registered separately in ToolExecutor
// import type { Tool as LlmTool } from '../llm';

export type Tool = {
  name: string;
  description: string;
  parameters?: any;
};

export interface ToolDefinition {
  name: string;
  description: string;
  parameters?: any;
  handler?: ToolHandler; // optional for metadata-only definitions
  prepareArguments?: (args: Record<string, unknown>, context: ToolContext) => Promise<Record<string, unknown>>;
  /** Optional per-tool execution mode override */
  executionMode?: ToolExecutionMode;
  /**
   * True khi tool CHỈ ĐỌC (read/ls/grep/find). Tool cache chỉ an toàn cho tool
   * read-only: tool mutate (write/edit/bash...) phải invalidate cache sau khi
   * chạy, nếu không lần read kế tiếp với cùng args sẽ nhận nội dung CŨ.
   * Mặc định (undefined) = có thể mutate ⇒ cache bị invalidate sau khi execute.
   */
  readOnly?: boolean;
  /** Short description for system prompt (tool usage snippet) */
  promptSnippet?: string;
  /** Detailed usage guidelines for system prompt */
  promptGuides?: string[];
  /** Display label (optional) */
  label?: string;
}

export type AgentTool = Tool & {
  /**
   * Optional per-tool execution mode override.
   * - 'sequential': this tool must execute one at a time with other tool calls.
   * - 'parallel': this tool can execute concurrently with other tool calls.
   * If omitted, the agent's default tool execution strategy applies.
   */
  executionMode?: ToolExecutionMode;
  /** Short description for system prompt */
  promptSnippet?: string;
  /** Usage guidelines for system prompt */
  promptGuides?: string[];
  /** Display label */
  label?: string;
};
export type AgentMessage = LlmMessage;

export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolContext,
  onProgress?: (update: ToolProgressUpdate) => void | Promise<void>
) => string | (TextBlock | ImageBlock)[] | Promise<string | (TextBlock | ImageBlock)[]> | void | Promise<void>;

export type ToolRegistry = Record<string, ToolHandler>;

// ============================================================================
// Hooks and event contexts (compatible with llm-context/agent)
// ============================================================================

export type ToolExecutionMode = "sequential" | "parallel";
export type QueueMode = "all" | "one-at-a-time"; // "drain-all" -> "all", "dequeue-one" -> "one-at-a-time"

export interface BeforeToolCallContext {
  assistantMessage: AssistantTurn;
  toolCall: ToolCallBlock;
  args: Record<string, unknown>;
  context: AgentRuntimeState;
}

export interface BeforeToolCallResult {
  block?: boolean;
  reason?: string;
}

export interface AfterToolCallContext {
  assistantMessage: AssistantTurn;
  toolCall: ToolCallBlock;
  args: Record<string, unknown>;
  result: ToolResult; // SuccessfulToolResult or FailedToolResult
  isError: boolean;
  context: AgentRuntimeState;
}

export interface AfterToolCallResult {
  result?: string;
  errorMessage?: string;
  isError?: boolean;
  details?: unknown;
  terminate?: boolean;
}

export interface ShouldStopAfterTurnContext {
  message: AssistantTurn;
  toolResults: ToolTurn[];
  context: AgentRuntimeState;
  newMessages: ConversationTurn[];
}

/** Context passed to prepareNextTurn hook */
export interface PrepareNextTurnContext {
  lastAssistantMessage: AssistantTurn;
  toolResults: ToolResult[]; // raw tool results (include metadata like terminate)
  newMessages: ConversationTurn[]; // assistant + tool turns added this turn
  round: number; // round number that just completed
  state: AgentRuntimeState; // current agent state snapshot
}

/** Override values returned by prepareNextTurn hook */
export interface PrepareNextTurnOverride {
  reasoningLevel?: ThinkingLevel;
  model?: Model;
  context?: ConversationTurn[];
}

export type GetApiKeyFn = (provider: string) => Promise<string | undefined> | string | undefined;

export type ConvertToLlmFn = (turns: ConversationTurn[], signal?: AbortSignal) => Promise<LlmMessage[]>;

export type ShouldStopAfterTurnFn = (ctx: ShouldStopAfterTurnContext) => boolean | Promise<boolean>;

export type BeforeToolCallHook = (ctx: BeforeToolCallContext) => Promise<BeforeToolCallResult>;

export type AfterToolCallHook = (ctx: AfterToolCallContext) => Promise<AfterToolCallResult>;

export type TurnEndHook = (ctx: { context: AgentRuntimeState; newMessages: AgentMessage[] }) => Promise<void>;

export interface ToolContext {
  round: number;
  runtimeState: AgentRuntimeState;
  signal?: AbortSignal;
  metadata?: Record<string, unknown>;
}

export interface ToolProgressUpdate {
  partialResult?: string;
  details?: Record<string, unknown>;
}

export interface ToolExecutionMetadata {
  toolName: string;
  toolCallId: string;
  arguments: Record<string, unknown>;
}

export interface SuccessfulToolResult {
  toolCallId: string;
  toolName: string;
  content: string | (TextBlock | ImageBlock)[];
  executionTime: number;
  isError: false;
  metadata: ToolExecutionMetadata;
  /**
   * Hint that the agent should stop after the current tool batch.
   * Early termination only happens when every finalized tool result in the batch sets this to true.
   */
  terminate?: boolean;
}

export interface FailedToolResult {
  toolCallId: string;
  toolName: string;
  error: string;
  executionTime: number;
  isError: true;
  metadata: ToolExecutionMetadata;
  /**
   * Hint that the agent should stop after the current tool batch.
   * Rarely used for errors, but included for completeness.
   */
  terminate?: boolean;
}

export type ToolResult = SuccessfulToolResult | FailedToolResult;

// ============================================================================
// Runtime State
// ============================================================================

export interface AgentRuntimeState {
  round: number;
  totalToolCalls: number;
  totalTokens: number;
  promptLength: number;
  lastTokenCount: number; // estimated tokens in last LLM request (chars/4, truncation-aware)
  /**
   * Tokens the provider actually reported for the last request (usage.totalTokens).
   * 0/undefined when the provider did not report usage — consumers must fall
   * back to `lastTokenCount` in that case rather than showing 0%.
   */
  lastActualTokens?: number;
  isRunning: boolean;
  isCancelled: boolean;
  toolResults: ToolResult[];
  history: ConversationTurn[];
  metadata: Record<string, unknown>;
  /** Partial assistant message being streamed, for streaming UI */
  streamingMessage?: AssistantTurn;
  /** Tool call IDs currently being executed */
  pendingToolCalls: Set<string>;
}

/** Context snapshot passed into the low-level agent loop. */
export interface AgentContext {
  /** Transcript visible to the model. */
  messages: any[];
  /** Tools available for execution in this run. */
  tools?: any[];
}

/** Context snapshot passed into the low-level agent loop. */
export interface AgentContext {
  /** Transcript visible to the model. */
  messages: any[];
  /** Tools available for execution in this run. */
  tools?: any[];
}

/** Alias for compatibility */
export type AgentState = AgentRuntimeState;

// ============================================================================
// Result Types
// ============================================================================

export interface AgentRunResult {
  finalAnswer: string;
  totalRounds: number;
  totalToolCalls: number;
  totalTokens: number;
  toolResults: ToolResult[];
  success: boolean;
  stopReason: StopReason;
  error?: string;
  finalState: AgentRuntimeState;
}

// Re-exports keep this module the single import entry point.
export * from './types-events.js';
export * from './types-config.js';
