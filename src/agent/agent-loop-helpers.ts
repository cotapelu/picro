// SPDX-License-Identifier: Apache-2.0

/**
 * Pure helpers + shared types extracted from agent-loop-base.ts
 * (iteration 129 — God Object split, pattern iter 128).
 *
 * Every function here is a BEHAVIOR-PRESERVING copy of the original body that
 * lived in AgentLoopBase (state/instance reads became explicit parameters);
 * the class hierarchy delegates to these. The file-level no-explicit-any
 * disable mirrors agent-loop-base.ts's (verbatim move — `any`-typed legacy
 * message shapes are pre-existing debt).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type {
  ConversationTurn,
  AgentRuntimeState,
  AgentRunResult,
  AgentTool,
  AgentContext,
  SystemTurn,
  ToolCallData,
  ToolResult,
  StopReason,
  LLMResponse,
} from "./types.js";
import {
  truncatedToolCallFailureText,
  type RunTimings,
} from "./agent-loop-stream-support.js";
import {
  getCurrentTools,
  getToolStateChanges,
  toToolDeclaration,
} from "../llm/index.js";



/** Chuyển một content block sang format LLM. */
export function contentBlockToLLM(c: any): any {
  if (c.type === "text") return { type: "text", text: c.text };
  if (c.type === "image")
    return {
      type: "image_url",
      image_url: { url: `data:${c.mimeType};base64,${c.data}` },
    };
  if (c.type === "thinking") return { type: "thinking", thinking: c.thinking };
  if (c.type === "toolCall")
    return {
      type: "toolCall",
      id: c.id,
      name: c.name,
      arguments: c.arguments,
    };
  return null;
}

/** Chuyển một ConversationTurn thành message format cho LLM. */
export function turnToMessage(turn: ConversationTurn): any {
  if (turn.role === "user") {
    return {
      role: "user",
      content: turn.content.map((c) => contentBlockToLLM(c)).filter(Boolean),
    };
  } else if (turn.role === "assistant") {
    return {
      role: "assistant",
      content: turn.content.map((c) => contentBlockToLLM(c)).filter(Boolean),
      stopReason: turn.stopReason,
      usage: turn.usage,
    };
  } else if (turn.role === "tool") {
    const textContent = turn.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("");
    return {
      role: "toolResult",
      content: [{ type: "text", text: textContent }],
      toolCallId: turn.toolCallId,
      toolName: turn.toolName,
      isError: turn.isError,
      timestamp: turn.timestamp,
    };
  }
  return null;
}

// Convert ConversationTurn[] to any[] (compatible with llm Message)
export function convertTurnsToMessages(turns: ConversationTurn[]): any[] {
  return turns
    .filter((turn) => turn.role !== "system")
    .map((turn) => turnToMessage(turn))
    .filter(Boolean);
}

/** Extract system prompt from a turn array */
export function extractSystemPromptFromTurns(turns: ConversationTurn[]): string {
  const systemTurn = turns.find((t) => t.role === "system");
  if (!systemTurn) return "";
  return systemTurn.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("");
}

export function allToolsTerminate(toolResults: ToolResult[]): boolean {
  return toolResults.length > 0 && toolResults.every((r: any) => r.terminate === true);
}

/**
 * Copy a system message with its tool fields replaced by `changes`.
 * List rỗng = field bị bỏ (strip). Trước đây tham số `changes` bị bỏ qua và
 * field lấy lại từ `message` ⇒ `declareToolChanges()` tính ra toolsAdded/
 * toolsRemoved nhưng KHÔNG bao giờ apply được (tool thêm lúc runtime không
 * tới model).
 */
export function withToolChanges(message: SystemTurn, changes: { toolsAdded?: any[]; toolsRemoved?: any[] }): SystemTurn {
  const { toolsAdded: _prevAdded, toolsRemoved: _prevRemoved, ...rest } = message;
  return {
    ...rest,
    ...((changes.toolsAdded?.length ?? 0) > 0 ? { toolsAdded: changes.toolsAdded } : {}),
    ...((changes.toolsRemoved?.length ?? 0) > 0 ? { toolsRemoved: changes.toolsRemoved } : {}),
  };
}

/**
 * Declare tool loadout changes to the model.
 * Compares context.tools (runtime executable tools) vs system messages (what model sees)
 * Injects/updates system message with toolsAdded/toolsRemoved before each LLM request
 * (`tools` = runtime executable tools, thay cho this.tools của class gốc).
 */
export function declareToolChanges(
  context: AgentContext,
  pendingMessages: ConversationTurn[],
  tools: AgentTool[],
): ConversationTurn[] {
  let systemIndex = -1;
  for (let i = pendingMessages.length - 1; i >= 0; i--) {
    const msg = pendingMessages[i];
    if (msg === undefined) continue;
    if (msg.role === "system") {
      systemIndex = i;
      break;
    }
  }

  const pending = pendingMessages[systemIndex] as SystemTurn | undefined;

  // Get current tools from transcript
  const baseline = pending
    ? pendingMessages.map((message, index) =>
        index === systemIndex ? withToolChanges(pending, { toolsAdded: [], toolsRemoved: [] }) : message
      )
    : pendingMessages;

  // Compute tool changes between runtime tools and transcript
  const currentTools = getCurrentTools([...context.messages, ...baseline]);
  const runtimeTools = Array.isArray(tools) ? tools.map((tool) => toToolDeclaration(tool as any)) : []
  const changes = getToolStateChanges(currentTools, runtimeTools);
  const unchanged = changes.toolsAdded.length === 0 && changes.toolsRemoved.length === 0;

  if (pending) {
    // Keep the caller's message object when it already declares no tool changes
    if (unchanged && !pending.toolsAdded?.length && !pending.toolsRemoved?.length) {
      return pendingMessages;
    }
    return baseline.map((message, index) =>
      index === systemIndex ? withToolChanges(pending, changes) : message
    );
  }
  if (unchanged) return pendingMessages;

  // Create new system message with tool changes
  const update = withToolChanges(
    { role: "system", content: [], timestamp: Date.now() },
    changes
  );
  const insertIndex = pendingMessages.findIndex((m) => m.role !== "system");
  const index = insertIndex === -1 ? pendingMessages.length : insertIndex;
  return [...pendingMessages.slice(0, index), update, ...pendingMessages.slice(index)];
}

/** Trích tool calls từ final message (stream) hoặc LLMResponse (non-stream). */
export function extractToolCalls(
  isStreaming: boolean,
  finalMessage: any,
  response: LLMResponse | null,
): ToolCallData[] {
  if (isStreaming) {
    // finalMessage is guaranteed to be set at this point (errors handled above)
    return (finalMessage.content || []).filter(
      (c: any) => c.type === "toolCall",
    ) as ToolCallData[];
  }
  // Non-streaming: toolCalls are extracted by _llmComplete
  return response?.toolCalls || [];
}

/** Trích final answer + stopReason + errorMessage theo shape stream/non-stream. */
export function extractTurnOutcome(
  isStreaming: boolean,
  finalMessage: any,
  response: LLMResponse | null,
): { finalAnswer: string; stopReason: StopReason | undefined; errorMessage: string | undefined } {
  let finalAnswer: string;
  let stopReason: StopReason | undefined;
  let errorMessage: string | undefined;

  if (isStreaming) {
    const contentBlocks = finalMessage.content || [];
    finalAnswer = Array.isArray(contentBlocks)
      ? contentBlocks.filter((c: any) => c.type === "text").map((c: any) => c.text).join("")
      : String(contentBlocks);
    stopReason = finalMessage.stopReason;
    errorMessage = finalMessage.errorMessage;
  } else {
    const rawContent = (response?.content as any) ?? '';
    if (typeof rawContent === 'string') {
      finalAnswer = rawContent;
    } else if (Array.isArray(rawContent)) {
      finalAnswer = rawContent
        .filter((c: any) => c.type === 'text')
        .map((c: any) => c.text)
        .join('');
    } else {
      finalAnswer = String(rawContent);
    }
    stopReason = response?.stopReason;
    errorMessage = response?.errorMessage;
  }

  return { finalAnswer, stopReason, errorMessage };
}

export function createRunTimings(): RunTimings {
  return {
    runStartTime: Date.now(),
    totalContextBuildingTime: 0,
    totalLLMRequestTime: 0,
    totalToolExecutionTime: 0,
  };
}

export interface RunResultOverrides {
  finalAnswer: string;
  success: boolean;
  stopReason: AgentRunResult["stopReason"];
  error?: string;
}

/**
 * Body chung của _createRunErrorResult/_createMaxRoundsResult/
 * createAbortedResult/_createTerminatedResult — 4 builder trước đây nhân bản
 * cùng snapshot state fields, chỉ khác finalAnswer/success/stopReason/error.
 */
export function buildRunResultFromState(
  state: AgentRuntimeState,
  overrides: RunResultOverrides,
): AgentRunResult {
  return {
    finalAnswer: overrides.finalAnswer,
    totalRounds: state.round,
    totalToolCalls: state.totalToolCalls,
    totalTokens: state.totalTokens,
    toolResults: state.toolResults,
    success: overrides.success,
    stopReason: overrides.stopReason,
    error: overrides.error,
    finalState: { ...state },
  };
}

/**
 * Body của _enforceHistoryLimits (phần array): giữ tối đa `max` tool turn,
 * bỏ những tool turn cũ nhất. Trả về history mới + số lượng đã bỏ (caller
 * cập nhật state + metrics + log).
 */
export function enforceHistoryToolTurns(
  history: ConversationTurn[],
  max: number,
): { history: ConversationTurn[]; removed: number } {
  const toolTurns = history.filter(t => t.role === 'tool');
  if (toolTurns.length <= max) {
    return { history, removed: 0 };
  }
  const excess = toolTurns.length - max;
  // Remove oldest tool turns
  const toRemove = new Set<number>();
  let removed = 0;
  for (let i = 0; i < history.length && removed < excess; i++) {
    const turn = history[i];
    if (turn === undefined) continue;
    if (turn.role === 'tool') {
      toRemove.add(i);
      removed++;
    }
  }
  return { history: history.filter((_, idx) => !toRemove.has(idx)), removed };
}

/** Body của _enforceToolResultsLimit (phần array): giữ tối đa `max` results, bỏ cũ nhất. */
export function enforceToolResultsCap(
  toolResults: ToolResult[],
  max: number,
): { toolResults: ToolResult[]; removed: number } {
  if (toolResults.length <= max) {
    return { toolResults, removed: 0 };
  }
  const excess = toolResults.length - max;
  return { toolResults: toolResults.slice(excess), removed: excess };
}

/**
 * Fail all tool calls from an assistant message that was truncated by the
 * output token limit. Streamed tool-call arguments are finalized with a
 * best-effort JSON salvage parser, so a truncated message can yield tool calls
 * whose arguments parse and validate but are silently incomplete. None of them
 * are safe to execute; report each as an error so the model can re-issue them.
 */
export async function failToolCallsFromTruncatedMessage(
  toolCalls: any[],
  emit: (event: any) => Promise<void>,
  stopReason: "length" | "error" | "aborted" = "length",
  streamCutEarly = false,
): Promise<{ messages: any[]; terminate: boolean }> {
  const messages: any[] = [];
  // Surface the failure reason itself as well as the per-tool failure, so a run
  // that only does this never ends without an explanation on screen.
  const { summary, detail } = truncatedToolCallFailureText(stopReason, streamCutEarly);
  await emit({
    type: "error",
    timestamp: Date.now(),
    message: summary,
  });
  for (const toolCall of toolCalls) {
    await emit({
      type: "tool_execution_start",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments,
    });
    const finalized = {
      toolCall,
      result: {
        content: [{ type: "text", text: `Tool call "${toolCall.name}" was not executed: ${detail}. Re-issue the tool call with complete arguments.` }],
        isError: true,
      },
      isError: true,
    };
    await emitToolExecutionEnd(finalized, emit);
    const toolResultMessage = createToolResultMessage(finalized);
    await emitToolResultMessage(toolResultMessage, emit);
    messages.push(toolResultMessage);
  }
  return { messages, terminate: false };
}

export async function emitToolExecutionEnd(
  finalized: any,
  emit: (event: any) => Promise<void>
): Promise<void> {
  await emit({
    type: "tool_execution_end",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    result: finalized.result,
    isError: finalized.isError,
    durationMs: finalized.durationMs,
  });
}

export function createToolResultMessage(finalized: any): any {
  return {
    role: "toolResult",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    content: finalized.result.content ?? [],
    details: finalized.result.details,
    usage: finalized.result.usage,
    isError: finalized.isError,
    durationMs: finalized.durationMs,
    timestamp: Date.now(),
  };
}

export async function emitToolResultMessage(
  toolResultMessage: any,
  emit: (event: any) => Promise<void>
): Promise<void> {
  await emit({ type: "message_start", message: toolResultMessage });
  await emit({ type: "message_end", message: toolResultMessage });
}

