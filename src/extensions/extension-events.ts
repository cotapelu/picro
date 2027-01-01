// extension-events - event types cho extension system (tách từ types.ts —
// Iteration 107, file-level max-lines). Re-export qua types.ts giữ contract.

export interface ExtensionEvent {
  type: string;
  [key: string]: any;
}

/**
 * Agent start event
 */
export interface AgentStartEvent extends ExtensionEvent {
  type: "agent_start";
  prompt: string;
  model: any;
}

/**
 * Agent end event
 */
export interface AgentEndEvent extends ExtensionEvent {
  type: "agent_end";
  messages: any[];
  success: boolean;
}

/**
 * Tool call event
 */
export interface ToolCallEvent extends ExtensionEvent {
  type: "tool_call";
  toolName: string;
  toolCallId: string;
  input: Record<string, unknown>;
}

/**
 * Tool result event
 */
export interface ToolResultEvent extends ExtensionEvent {
  type: "tool_result";
  toolName: string;
  toolCallId: string;
  result: string;
  isError: boolean;
}

/**
 * Before agent start event
 */
export interface BeforeAgentStartEvent extends ExtensionEvent {
  type: "before_agent_start";
  prompt: string;
  images?: any[];
}

/**
 * Result from before_agent_start handler
 */
export interface BeforeAgentStartEventResult {
  /** Modified prompt */
  prompt?: string;
  
  /** Additional messages to include */
  messages?: any[];
  
  /** Modified system prompt */
  systemPrompt?: string;
  
  /** Cancel the run */
  cancel?: boolean;
}

/**
 * Session events
 */
export interface SessionStartEvent extends ExtensionEvent {
  type: "session_start";
  reason: "startup" | "new" | "resume" | "fork";
  previousSessionFile?: string;
}

export interface SessionShutdownEvent extends ExtensionEvent {
  type: "session_shutdown";
  reason: "quit" | "new" | "resume" | "fork";
  targetSessionFile?: string;
}

export interface SessionBeforeSwitchEvent extends ExtensionEvent {
  type: "session_before_switch";
  reason: "new" | "resume";
  targetSessionFile?: string;
}

export interface SessionBeforeForkEvent extends ExtensionEvent {
  type: "session_before_fork";
  entryId: string;
  position: "before" | "at";
}

export interface SessionCompactEvent extends ExtensionEvent {
  type: "session_compact";
  reason: "manual" | "threshold" | "overflow";
  result: any;
}

/**
 * Input event
 */
export interface InputEvent extends ExtensionEvent {
  type: "input";
  text: string;
  images?: any[];
  source: "interactive" | "cli" | "extension" | "rpc";
}

/**
 * Input event result
 */
export interface InputEventResult {
  action: "pass" | "handled" | "transform";
  text?: string;
  images?: any[];
}

/**
 * Model select event
 */
export interface ModelSelectEvent extends ExtensionEvent {
  type: "model_select";
  model: any;
  previousModel?: any;
  source: "set" | "cycle" | "restore";
}

// ============================================================================
// UI Types
// ============================================================================

/**
 * Extension UI dialog options
 */

export function isToolCallEventType(event: ExtensionEvent): boolean {
  return [
    "tool_call",
    "tool_result",
    "tool_execution_start",
    "tool_execution_end",
  ].includes(event.type);
}