// Configuration types for the agent runtime (split out of types.ts; re-exported there).
import type { EventEmitter } from '../events/event-emitter.js';
import type { Model, Usage } from '../llm/index.js';
import type {
  AfterToolCallHook,
  AfterToolCallResult,
  AgentRuntimeState,
  AssistantTurn,
  BeforeToolCallHook,
  ConversationTurn,
  ConvertToLlmFn,
  GetApiKeyFn,
  PrepareNextTurnContext,
  PrepareNextTurnOverride,
  QueueMode,
  ShouldStopAfterTurnFn,
  StopReason,
  ThinkingLevel,
  ToolDefinition,
  ToolExecutionMode,
  ToolExecutionStrategy,
  ToolRegistry,
  ToolResult,
  TransportType,
  TurnEndHook,
} from './types.js';

// ============================================================================
// Configuration Types
// ============================================================================

export interface ToolExecutorConfig {
   timeout: number;
   cacheEnabled: boolean;
   cacheSize?: number; // Max cache entries (0 = unlimited, default 1000)
   cacheTtlMs?: number; // TTL in ms for cache entries (undefined = no expiry)
   toolExecutionStrategy: ToolExecutionStrategy;
   emitter?: EventEmitter;
   beforeToolCall?: BeforeToolHook;
   afterToolCall?: AfterToolHook;
   /** Whether to emit progress updates during tool execution */
   emitProgressUpdates?: boolean;
   handlers?: ToolRegistry;
   // Retry configuration for tool execution
   toolMaxRetries?: number; // default 1
   toolRetryDelayMs?: number; // default 500
 }

export interface BeforeToolHook {
  (context: {
    toolCall: ToolCallData;
    args: Record<string, unknown>;
    round: number;
  }, signal?: AbortSignal): Promise<HookResult | undefined>;
}

export interface AfterToolHook {
  (context: {
    toolCall: ToolCallData;
    args: Record<string, unknown>;
    result: ToolResult;
    isError: boolean;
    round: number;
  }, signal?: AbortSignal): Promise<AfterToolCallResult | undefined>;
}

export interface HookResult {
  block?: boolean;
  reason?: string;
  content?: string;
  isError?: boolean;
  errorMessage?: string;
  details?: Record<string, unknown>;
}

export interface ContextBuilderConfig {
  /** Context window of the active model. Undefined = no limit configured. */
  maxTokens?: number;
  /** Tokens reserved for the model's response. Undefined = no limit configured. */
  reservedTokens?: number;
  /** Minimum messages before compaction */
  minMessages: number;
  /** Enable memory injection (default: false) */
  enableMemoryInjection?: boolean;
}

/**
 * Compaction configuration
 */
export interface CompactionConfig {
  /** Whether compaction is enabled (default: true) */
  enabled?: boolean;
  /** Token threshold to trigger auto-compaction (default: 100000) */
  tokenThreshold?: number;
  /** Minimum tokens to consider compaction (default: 50000) */
  minTokens?: number;
  /** Maximum tokens after compaction (default: 50000) */
  maxTokens?: number;
  /** Reserve tokens for future context (default: 16384) */
  reserveTokens?: number;
  /** Auto-compaction after agent:end (default: true) */
  autoCompact?: boolean;
  /** Enable LLM summarization for compacted branches (default: false) */
  summarize?: boolean;
  /** Optional model ID to use for summarization (defaults to current model) */
  summaryModelId?: string;
}

/**
 * Strategy interface for agent loop control.
 */
export interface LoopStrategy {
  shouldContinue(response: LLMResponse, state: AgentRuntimeState): boolean;
  formatResults(results: ToolResult[]): string;
  transformPrompt?(prompt: string, state: AgentRuntimeState): string;
}

export interface AgentConfig {
  // Core
  maxRounds: number;
  /** Optional system prompt injected into every LLM request */
  systemPrompt?: string;
  // Optional booleans
  verbose?: boolean;
  enableLogging?: boolean;
  cacheResults?: boolean;
  autoSaveMemories?: boolean;
  debug?: boolean;
  sessionId?: string;
  // Tool execution
  toolTimeout?: number;
  // Compatibility: both old and new names
  toolExecutionStrategy?: ToolExecutionStrategy; // old: 'sequential'|'parallel'
  toolExecutionMode?: ToolExecutionMode; // new
  // Queue modes (steering = user interjections; followUp = post-turn)
  steeringMode?: QueueMode; // old: 'drain-all'|'dequeue-one'
  followUpMode?: QueueMode; // old
  queueMode?: QueueMode; // new unified: 'all'|'one-at-a-time' (maps steeringMode)
  // Thinking / reasoning
  reasoningLevel?: ThinkingLevel;
  thinkingBudgets?: Record<ThinkingLevel, number>;
  // Context & compaction
  transformContext?: (turns: ConversationTurn[], signal?: AbortSignal) => Promise<ConversationTurn[]>;
  compaction?: CompactionConfig;
  contextBuilder?: ContextBuilderConfig; // legacy – still supported
  // Loop strategy
  loopStrategy?: 'react' | 'plan-solve' | 'reflection' | 'simple' | 'self-refine';
  // LLM integration hooks (llm-context/agent compatibility)
  convertToLlm?: ConvertToLlmFn;
  getApiKey?: GetApiKeyFn;
  shouldStopAfterTurn?: ShouldStopAfterTurnFn;
  onBeforeToolCall?: BeforeToolCallHook;
  onAfterToolCall?: AfterToolCallHook;
  onTurnEnd?: TurnEndHook;
  // Follow-up & steering hooks (llm-context/agent compatibility)
  getFollowUpMessages?: () => Promise<ConversationTurn[]>;
  getSteeringMessages?: () => Promise<ConversationTurn[]>;
  /**
   * Called after a turn completes (assistant message and any tool results have been appended to history)
   * and before the next LLM request is built. Allows dynamic adjustments to model/reasoning for the next turn.
   * Return an object with optional overrides (e.g., reasoningLevel) to modify the agent config for subsequent turns.
   */
  prepareNextTurn?: (ctx: PrepareNextTurnContext) => Promise<PrepareNextTurnOverride | undefined>;
  // Tool executor options (legacy)
  executor?: ToolExecutorConfig;
  // LLM retry configuration
  maxRetries?: number; // default 5 (auto-retries with backoff)
  retryDelayMs?: number; // base delay in ms, default 2000 (delays: 2s,4s,8s,16s,30s)
  maxRetryDelayMs?: number; // cap for retry backoff, default 30000
  // Tool execution retry configuration
  toolMaxRetries?: number; // default 1
  toolRetryDelayMs?: number; // base delay in ms, default 500
  // Smart memory retention
  memoryBoosting?: boolean; // default false – boost scores for read_file, edit_file, tool_result with code

  // Callback for dynamic model changes from prepareNextTurn
  setModel?: (model: Model) => void;
}

export interface StreamOptions {
  temperature?: number;
  maxTokens?: number;
  reasoning?: ThinkingLevel;
  signal?: AbortSignal;
  apiKey?: string;
  sessionId?: string;
  thinkingBudget?: number;
  transport?: TransportType;
  onPayload?: (payload: unknown) => void;
}

export interface LLMMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image'; data: string }>;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
}

export interface LLMResponse {
  content: string;
  toolCalls?: ToolCallData[];
  stopReason: StopReason;
  usage?: Usage;
  errorMessage?: string;
}

export interface ToolCallData {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Idempotency key for deduplication on retry. Generated by caller if not provided. */
  idempotencyKey?: string;
}

/** Session-level metrics for profiling */
export interface SessionMetrics {
  llmCalls: number;
  llmTokensInput: number;
  llmTokensOutput: number;
  llmTotalLatencyMs: number;
  toolCalls: number;
  toolSuccesses: number;
  toolFailures: number;
  toolTotalLatencyMs: number;
  memoryRetrievals: number;
  memoryCacheHits: number;
  memoryCacheMisses: number;
  memoryAvgLatencyMs: number;
  compactions: number;
  compactionTokensSaved: number;
  // New: history and tool results limits
  historyEvictions: number;
  toolResultsEvictions: number;
}

export const createSessionMetrics = (): SessionMetrics => ({
  llmCalls: 0,
  llmTokensInput: 0,
  llmTokensOutput: 0,
  llmTotalLatencyMs: 0,
  toolCalls: 0,
  toolSuccesses: 0,
  toolFailures: 0,
  toolTotalLatencyMs: 0,
  memoryRetrievals: 0,
  memoryCacheHits: 0,
  memoryCacheMisses: 0,
  memoryAvgLatencyMs: 0,
  compactions: 0,
  compactionTokensSaved: 0,
  historyEvictions: 0,
  toolResultsEvictions: 0,
});

export type LLMStreamEvent =
  | { type: 'start'; partial: AssistantTurn }
  | { type: 'text_start'; contentIndex: number; partial: AssistantTurn }
  | { type: 'text_delta'; contentIndex: number; delta: string; partial: AssistantTurn }
  | { type: 'text_end'; contentIndex: number; content: string; partial: AssistantTurn }
  | { type: 'thinking_start'; contentIndex: number; partial: AssistantTurn }
  | { type: 'thinking_delta'; contentIndex: number; delta: string; partial: AssistantTurn }
  | { type: 'thinking_end'; contentIndex: number; content: string; partial: AssistantTurn }
  | { type: 'toolcall_start'; contentIndex: number; toolCall: ToolCallData; partial: AssistantTurn }
  | { type: 'toolcall_delta'; contentIndex: number; delta: string; partial: AssistantTurn }
  | { type: 'toolcall_end'; contentIndex: number; toolCall: ToolCallData; partial: AssistantTurn }
  | { type: 'done'; reason: StopReason; usage: Usage; message: AssistantTurn }
  | { type: 'error'; reason: StopReason; error: AssistantTurn };

export type StreamFunction = (
  model: Model,
  context: { systemPrompt: string; messages: LLMMessage[]; tools: ToolDefinition[] },
  options: StreamOptions
) => AsyncIterable<LLMStreamEvent>;
