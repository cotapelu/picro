// SPDX-License-Identifier: Apache-2.0

/**
 * Pure helpers + constants extracted from agent-session-base.ts
 * (iteration 130 — God Object split, pattern iter 128/129).
 *
 * Behavior-preserving moves: verbatim functions keep their bodies; the few
 * instance-touching wrappers became parameterized functions (explicit deps).
 * AgentSessionBase delegates to these; white-box tests unaffected (delegates
 * stay on the instance). File-level no-explicit-any mirrors agent-session-base
 * (verbatim `any`-typed event shapes are pre-existing debt).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { Model } from "../llm/index.js";
import type { ThinkingLevel } from "../agent/types.js";
import {
  isStreamRetryExhaustedMessage,
  stripStreamRetryMarker as stripMarkerFromRetryPolicy,
} from "../agent/retry-policy.js";
import { buildSystemPrompt } from "../runtime/system-prompt.js";
import type { SettingsManager } from "../runtime/settings-manager.js";
import type { ResourceLoader } from "../runtime/resource-loader.js";

/** Session event listener type (shared: state part + base). */
export type SessionEventListener = (event: any) => void;

export const DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";

export const THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
];

export const THINKING_LEVELS_WITH_XHIGH: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

export function extractTextFromTurn(content: any[]): string {
  return content
    .filter((c: any) => c.type === 'text')
    .map((c: any) => c.text)
    .join(' ');
}

export function getUserMessageText(message: any): string {
  if (message.role !== "user") return "";

  const content = message.content;
  if (typeof content === "string") return content;

  const textBlocks = (content as any[]).filter((c) => c.type === "text");
  return textBlocks.map((c) => c.text).join("");
}

export function extractUserMessageText(content: string | Array<{ type: string; text?: string }>): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((c): c is { type: "text"; text: string } => c.type === "text")
      .map((c) => c.text)
      .join("");
  }
  return "";
}

export function modelsEqual(a: Model, b: Model | undefined): boolean {
  if (!b) return false;
  return a.provider === b.provider && a.id === b.id;
}

export function findLastAssistantInMessages(messages: { role: string; content?: string }[]): { role: string; content?: string } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg !== undefined && msg.role === "assistant") {
      return msg;
    }
  }
  return undefined;
}

export function clampThinkingLevel(
  level: ThinkingLevel,
  available: ThinkingLevel[]
): ThinkingLevel {
  if (available.includes(level)) {
    return level;
  }

  const idx = THINKING_LEVELS.indexOf(level);
  if (idx === -1) {
    return "off";
  }

  for (let i = idx - 1; i >= 0; i--) {
    const level = THINKING_LEVELS[i];
    if (level !== undefined && available.includes(level)) {
      return level;
    }
  }

  return available[0] ?? "off";
}

export function isStreamRetryExhausted(errorMessage: string): boolean {
  return isStreamRetryExhaustedMessage(errorMessage);
}

export function stripStreamRetryMarker(errorMessage: string): string {
  return stripMarkerFromRetryPolicy(errorMessage);
}

export function mapMessageAndTurnEvents(event: any, converted: any, type: string): string {
  switch (event.type) {
    case 'message:start':
    case 'message:end':
    case 'message:update':
      converted.turn = event.message || event.turn;
      converted.message = converted.turn;
      break;
    case 'turn:start':
    case 'turn:end':
      converted.round = event.round;
      if (event.type === 'turn:end') converted.toolCallsExecuted = event.toolCallsExecuted;
      if (event.type === 'turn:start') converted.promptLength = event.promptLength;
      break;
  }
  return type;
}

export function mapAgentStartEndEvents(event: any, converted: any, type: string): string {
  if (event.type === 'agent:start') {
    type = 'agent_start';
    converted.prompt = event.initialPrompt;
  } else if (event.type === 'agent:end') {
    type = 'agent_end';
    converted.result = event.result;
  }
  return type;
}

export function mapToolExecutionEvents(event: any, converted: any, type: string): string {
  switch (event.type) {
    case 'tool:call:start':
      type = 'tool_execution_start';
      converted.toolCallId = event.toolCallId;
      converted.toolName = event.toolName;
      converted.args = event.arguments;
      break;
    case 'tool:call:end':
      type = 'tool_execution_end';
      converted.toolCallId = event.result?.toolCallId;
      converted.toolName = event.result?.toolName;
      converted.result = event.result?.result || event.result?.error;
      converted.isError = event.result?.isError;
      break;
    case 'tool:progress':
      type = 'tool_execution_update';
      converted.toolCallId = event.toolCallId;
      converted.partialResult = event.partialResult;
      if (event.details) converted.details = event.details;
      break;
    case 'tool:error':
      type = 'tool_execution_end';
      converted.toolCallId = event.toolCallId;
      converted.toolName = event.toolName;
      converted.result = event.errorMessage;
      converted.isError = true;
      break;
  }
  return type;
}

export function mapErrorEvent(event: any, converted: any, type: string): string {
  if (event.type === 'error') {
    const rawErr = event.message || event.errorMessage || event.error;
    // Sanitize generic 'error' messages to provide more context
    converted.error = typeof rawErr === 'string' && rawErr.toLowerCase() === 'error'
      ? 'Unknown error (see logs for details)'
      : rawErr;
    // Consumers read both field names: interactive-mode reads event.message,
    // the controller reads event.error. Emitting only one of them made the
    // message unreachable, and the UI fell back to a generic 'Lỗi'.
    converted.message = converted.error;
  }
  return type;
}

export function mapMemoryRetrieveEvent(event: any, converted: any, type: string): string {
  if (event.type === 'memory:retrieve') {
    type = 'memory_retrieve';
    converted.query = event.query;
    converted.memoriesRetrieved = event.memoriesRetrieved;
  }
  return type;
}


export interface SystemPromptDeps {
  selectedTools: string[];
  toolPromptSnippets: Map<string, string>;
  toolPromptGuidelines: Map<string, string[]>;
  toolPromptGuides: Map<string, string[]>;
  cwd: string;
  settingsManager: SettingsManager;
  resourceLoader: ResourceLoader;
}

/** Body của AgentSessionBase._buildSystemPrompt (gathering từ settings/resource/maps). */
export function buildSessionSystemPrompt(deps: SystemPromptDeps): string {
  const toolGuidelines = Array.from(deps.toolPromptGuidelines.values()).flat();
  const toolGuides = Array.from(deps.toolPromptGuides.values()).flat();
  const settingsGuidelines = typeof deps.settingsManager.getPromptGuidelines === 'function'
    ? deps.settingsManager.getPromptGuidelines()
    : [];
  const allGuidelines = [...toolGuides, ...toolGuidelines, ...settingsGuidelines];

  const getAgentsFiles = typeof deps.resourceLoader.getAgentsFiles === 'function' ? deps.resourceLoader.getAgentsFiles() : undefined;
  const getSkills = typeof deps.resourceLoader.getSkills === 'function' ? deps.resourceLoader.getSkills() : undefined;
  const getAppendSystemPrompt = typeof deps.resourceLoader.getAppendSystemPrompt === 'function' ? deps.resourceLoader.getAppendSystemPrompt() : undefined;

  return buildSystemPrompt({
    selectedTools: deps.selectedTools,
    toolSnippets: Object.fromEntries(deps.toolPromptSnippets),
    promptGuidelines: allGuidelines,
    cwd: deps.cwd,
    contextFiles: getAgentsFiles?.agentsFiles,
    skills: getSkills?.skills,
    appendSystemPrompt: getAppendSystemPrompt?.join("\n\n"),
  });
}

/** Body của AgentSessionBase._getThinkingLevelForModelSwitch. */
export function resolveThinkingLevelForModelSwitch(deps: {
  currentThinkingLevel: ThinkingLevel;
  availableLevels: ThinkingLevel[];
  override?: ThinkingLevel;
}): ThinkingLevel {
  const level = deps.override ?? deps.currentThinkingLevel;

  if (deps.availableLevels.includes(level)) {
    return level;
  }

  return clampThinkingLevel(level, deps.availableLevels);
}

/** Trích payload text từ tool result (case 'tool:call:end'). */
function extensionToolResultPayload(result: any): string | undefined {
  if (result.isError) {
    return result.error;
  }
  // Prefer 'result' field for backward compatibility, else use 'content'
  if (result.result !== undefined) {
    return result.result;
  }
  if (Array.isArray(result.content)) {
    return result.content
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('\n');
  }
  return result.content;
}

/** Body của AgentSessionBase._emitQueueUpdate. */
export function emitQueueUpdateTo(deps: {
  eventListeners: Array<(event: any) => void>;
  steeringMessages: string[];
  followUpMessages: string[];
}): void {
  const event = {
    type: "queue_update",
    steering: [...deps.steeringMessages],
    followUp: [...deps.followUpMessages],
  };

  for (const l of deps.eventListeners) {
    l(event);
  }
}

export function convertAgentEventToExtensionEvent(
  event: any,
  deps: { model: Model | undefined; agentHistory: any[] },
): any {
    // Map event types
    switch (event.type) {
      case 'agent:start':
        return { type: 'agent_start', prompt: event.initialPrompt, model: deps.model };
      case 'agent:end':
        return { type: 'agent_end', messages: deps.agentHistory, success: event.result?.success };
      case 'turn:start':
        return { type: 'turn_start', round: event.round, promptLength: event.promptLength };
      case 'turn:end':
        return { type: 'turn_end', round: event.round, toolCallsExecuted: event.toolCallsExecuted };
      case 'message:start':
        return { type: 'message_start', turn: event.turn };
      case 'message:end':
        return { type: 'message_end', turn: event.turn };
      case 'tool:call:start':
        return { type: 'tool_call', toolName: event.toolName, toolCallId: event.toolCallId, input: event.arguments };
      case 'tool:call:end': {
        const result = event.result;
        return {
          type: 'tool_result',
          toolName: result.toolName,
          toolCallId: result.toolCallId,
          result: extensionToolResultPayload(result),
          isError: result.isError,
        };
      }
      case 'memory:retrieve':
        return { type: 'memory_retrieve', query: event.query, memoriesRetrieved: event.memoriesRetrieved };
      default:
        return undefined;
    }
  }

// ---------------------------------------------------------------------------
// Session stats / fork / last-assistant (iteration 130g slice 4d-2 — moved
// verbatim from AgentSessionBase; instance reads became explicit parameters).
// ---------------------------------------------------------------------------

import { estimateContextUsage } from "./compaction.js";
import type { SessionStats } from "./agent-session-types.js";
import type { SessionManager } from "./session-manager.js";

/** Body của AgentSessionBase.getContextUsage. */
export function computeContextUsage(
  model: Model | undefined,
  agentHistory: any[],
): { tokens: number; contextWindow: number; percent: number } | undefined {
  if (!model) return undefined;
  const contextWindow = model.contextWindow ?? 0;
  if (contextWindow <= 0) return undefined;
  const estimate = estimateContextUsage(agentHistory);
  const percent = (estimate.tokens / contextWindow) * 100;
  return { tokens: estimate.tokens, contextWindow, percent };
}

/** Accumulate tool-call/usage totals across assistant messages (extracted
 *  từ getSessionStats để mỗi function ≤50 dòng — iter 130g). */
function sumAssistantUsage(msgs: any[]): {
  toolCalls: number; totalInput: number; totalOutput: number;
  totalCacheRead: number; totalCacheWrite: number; totalCost: number;
} {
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

  return { toolCalls, totalInput, totalOutput, totalCacheRead, totalCacheWrite, totalCost };
}

/** Body của AgentSessionBase.getSessionStats. */
export function computeSessionStats(deps: {
  messages: any[];
  sessionManager: SessionManager;
  model: Model | undefined;
  agentHistory: any[];
}): SessionStats {
  const msgs = deps.messages;
  const userMessages = msgs.filter(m => m.role === "user").length;
  const assistantMessages = msgs.filter(m => m.role === "assistant").length;
  // The live loop records tool turns with role 'tool' (ConversationTurn
  // shape), while a session restored from disk goes through
  // convertSessionMessagesToLlm and carries role 'toolResult'. Counting only
  // one of them reported 0 tool results for any session that had not been
  // resumed.
  const toolResults = msgs.filter(m => m.role === "tool" || m.role === "toolResult").length;

  const usage = sumAssistantUsage(msgs);

  return {
    sessionFile: deps.sessionManager.getSessionFile(),
    sessionId: deps.sessionManager.getSessionId(),
    userMessages,
    assistantMessages,
    toolCalls: usage.toolCalls,
    toolResults,
    totalMessages: msgs.length,
    tokens: {
      input: usage.totalInput,
      output: usage.totalOutput,
      cacheRead: usage.totalCacheRead,
      cacheWrite: usage.totalCacheWrite,
      total: usage.totalInput + usage.totalOutput + usage.totalCacheRead + usage.totalCacheWrite,
    },
    cost: usage.totalCost,
    contextUsage: computeContextUsage(deps.model, deps.agentHistory),
  };
}

/** Body của AgentSessionBase.getUserMessagesForForking. */
export function collectUserMessagesForForking(
  sessionManager: SessionManager,
): Array<{ entryId: string; text: string }> {
  const entries = sessionManager.getEntries();
  const result: Array<{ entryId: string; text: string }> = [];

  for (const entry of entries) {
    if (entry.type !== "message") continue;
    if (entry.message.role !== "user") continue;
    const text = extractUserMessageText(entry.message.content);
    if (text) {
      result.push({ entryId: entry.id, text });
    }
  }

  return result;
}

/** Body của AgentSessionBase.getLastAssistantText. */
export function computeLastAssistantText(messages: any[]): string | undefined {
  const msgs = messages.slice().reverse();
  for (const msg of msgs) {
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

/** Parse a skill block from message text (moved từ agent-session-base — iter 130g 4e). */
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
