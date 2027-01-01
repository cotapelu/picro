// Event types for the agent runtime (split out of types.ts; re-exported there).
import type { AgentRunResult, AssistantTurn, ContentBlock, ConversationTurn, ToolResult } from './types.js';

// ============================================================================
// Event Types
// ============================================================================

export interface BaseAgentEvent {
  timestamp: number;
  round: number;
}

export interface AgentStartEvent extends BaseAgentEvent {
  type: 'agent:start';
  initialPrompt: string;
}

export interface AgentEndEvent extends BaseAgentEvent {
  type: 'agent:end';
  result: AgentRunResult;
}

export interface TurnStartEvent extends BaseAgentEvent {
  type: 'turn:start';
  promptLength: number;
}

export interface TurnEndEvent extends BaseAgentEvent {
  type: 'turn:end';
  toolCallsExecuted: number;
  hasAssistantContent: boolean;
}

export interface MessageStartEvent extends BaseAgentEvent {
  type: 'message:start';
  turn: ConversationTurn;
}

export interface MessageUpdateEvent extends BaseAgentEvent {
  type: 'message:update';
  turn: AssistantTurn;
  delta?: ContentBlock;
}

export interface MessageEndEvent extends BaseAgentEvent {
  type: 'message:end';
  turn: ConversationTurn;
}

export interface ToolCallStartEvent extends BaseAgentEvent {
  type: 'tool:call:start';
  toolName: string;
  toolCallId: string;
  arguments: Record<string, unknown>;
}

export interface ToolCallEndEvent extends BaseAgentEvent {
  type: 'tool:call:end';
  toolName: string;
  toolCallId: string;
  result: ToolResult;
}

export interface ToolProgressEvent extends BaseAgentEvent {
  type: 'tool:progress';
  toolName: string;
  toolCallId: string;
  partialResult?: string;
  details?: Record<string, unknown>;
}

export interface ToolErrorEvent extends BaseAgentEvent {
  type: 'tool:error';
  toolName: string;
  toolCallId: string;
  errorMessage: string;
}

export interface LLMRequestEvent extends BaseAgentEvent {
  type: 'llm:request';
  promptLength: number;
  toolsAvailable: number;
}

export interface LLMResponseEvent extends BaseAgentEvent {
  type: 'llm:response';
  tokensUsed: number;
  toolCallsCount: number;
}

export interface MemoryRetrievalEvent extends BaseAgentEvent {
  type: 'memory:retrieve';
  query: string;
  memoriesRetrieved: number;
  memories?: Array<{ content: string; relevance?: number; index: number }>;
  scores?: number[];
}

export interface ErrorEvent extends BaseAgentEvent {
   type: 'error';
   message: string;
   stack?: string;
}

export interface DebugRoundTimingEvent extends BaseAgentEvent {
   type: 'debug:round:timing';
   round: number;
   contextBuildingTime: number;
   memoryRetrievalTime: number;
   llmRequestTime: number;
   toolExecutionTime: number;
   totalRoundTime: number;
}

export interface DebugRunTimingEvent extends BaseAgentEvent {
   type: 'debug:run:timing';
   totalRunTime: number;
   totalContextBuildingTime: number;
   totalMemoryRetrievalTime: number;
   totalLLMRequestTime: number;
   totalToolExecutionTime: number;
}

export type AgentEvent =
  | AgentStartEvent
  | AgentEndEvent
  | TurnStartEvent
  | TurnEndEvent
  | MessageStartEvent
  | MessageUpdateEvent
  | MessageEndEvent
  | ToolCallStartEvent
  | ToolCallEndEvent
  | ToolProgressEvent
  | ToolErrorEvent
  | LLMRequestEvent
  | LLMResponseEvent
  | MemoryRetrievalEvent
  | ErrorEvent;

/** Callback type for agent event listeners with abort signal support */
export type AgentEventSink = (event: AgentEvent, signal: AbortSignal) => Promise<void> | void;
