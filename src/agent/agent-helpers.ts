// SPDX-License-Identifier: Apache-2.0

/**
 * Pure helpers extracted from agent-base.ts (iteration 128 — God Object split).
 *
 * Every function here is a BEHAVIOR-PRESERVING copy of the original body that
 * lived in AgentBase; the class now delegates to these. The file-level
 * no-explicit-any disable mirrors agent-base.ts's (verbatim move — the
 * `any`-typed legacy boundaries are pre-existing debt, tracked separately;
 * re-typing them here would be a behavior-adjacent change outside this split).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type {
  ConversationTurn,
  AgentConfig,
  AgentTool,
  LoopStrategy,
  ToolHandler,
  ToolDefinition,
  ToolRegistry,
} from "./types.js";
import type { Model } from "../llm/index.js";
import { EventEmitter } from "../events/event-emitter.js";
import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  isRetryableLLMError,
  retryDelayFor,
  abortableSleep,
} from "./retry-policy.js";
import { ToolExecutor } from "./tool-executor.js";
import { DEFAULT_TOOL_CACHE_SIZE } from "./tool-executor-helpers.js";
import { ContextBuilder } from "./context-manager.js";
import { LoopStrategyFactory } from "./loop-strategy.js";
import { MessageQueue } from "./message-queue.js";
import { getLogger } from "../observability/logger.js";

export const DEFAULT_TOOL_TIMEOUT_MS = 30000;
const logger = getLogger("picro");

/**
 * The provider's complete() returns content already joined into a string
 * plus a separate toolCalls array. Tolerate the raw block-array shape too
 * (some providers/tests return content as blocks): concatenate text +
 * thinking and extract toolCall blocks.
 */
export function normalizeLLMResult(result: any) {
  let textContent: string;
  let toolCalls: any[];
  if (typeof result.content === 'string') {
    textContent = result.content;
    toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
  } else if (Array.isArray(result.content)) {
    textContent = result.content
      .filter((c: any) => c.type === 'text' || c.type === 'thinking')
      .map((c: any) => c.text ?? c.thinking)
      .join('');
    // Prefer the explicit array, but only when it actually carries calls:
    // `toolCalls: []` is an ambiguous "no separate array supplied" signal
    // (legacy setLLMProvider providers return blocks + an empty array), so it
    // must not shadow the inline toolCall blocks — that would silently stop
    // the agent from calling tools without any error.
    const inlineToolCalls = result.content
      .filter((c: any) => c.type === 'toolCall')
      .map((c: any) => ({ id: c.id, name: c.name, arguments: c.arguments }));
    const explicitToolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
    toolCalls = explicitToolCalls.length > 0 ? explicitToolCalls : inlineToolCalls;
  } else {
    textContent = String(result.content ?? '');
    toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
  }
  return {
    content: textContent,
    stopReason: result.stopReason ?? "stop",
    usage: result.usage,
    toolCalls,
    errorMessage: result.errorMessage,
  };
}

/** Body của AgentBase._resolveConfig (defaults production). */
export function resolveAgentConfig(input: Partial<AgentConfig>): AgentConfig {
  return {
    maxRounds: input.maxRounds ?? 10,
    toolTimeout: input.toolTimeout ?? DEFAULT_TOOL_TIMEOUT_MS,
    cacheResults: input.cacheResults ?? true,
    enableLogging: input.enableLogging ?? false,
    verbose: input.verbose ?? false,
    toolExecutionMode:
      input.toolExecutionMode ?? input.toolExecutionStrategy ?? "sequential",
    queueMode:
      input.queueMode ??
      (input.steeringMode === "all"
        ? "all"
        : input.steeringMode === "one-at-a-time"
          ? "one-at-a-time"
          : "all"),
    followUpMode: input.followUpMode ?? input.queueMode ?? "all",
    convertToLlm: input.convertToLlm,
    getApiKey: input.getApiKey,
    shouldStopAfterTurn: input.shouldStopAfterTurn,
    onBeforeToolCall: input.onBeforeToolCall,
    onAfterToolCall: input.onAfterToolCall,
    onTurnEnd: input.onTurnEnd,
    reasoningLevel: input.reasoningLevel,
    thinkingBudgets: input.thinkingBudgets,
    transformContext: input.transformContext,
    compaction: input.compaction,
    contextBuilder: input.contextBuilder,
    executor: input.executor,
    loopStrategy: input.loopStrategy,
    debug: input.debug,
    sessionId: input.sessionId,
    maxRetries: input.maxRetries,
    retryDelayMs: input.retryDelayMs,
  };
}

/**
 * Body của AgentBase.resolveConfig — DORMANT: bản sao cũ với defaults khác
 * biệt (production dùng resolveAgentConfig). Giữ behavior nguyên văn vì test
 * white-box khóa hành vi này; chưa xác định được bộ defaults nào là chuẩn
 * nên không xóa/gộp (xem ghi chú iter 124 trên agent-base).
 *
 * complexity 49: bảng defaults với ~40 toán tử `??` — mỗi `??` là một branch
 * theo đếm complexity. Move nguyên văn (trước đây nằm dưới file-level
 * eslint-disable complexity của agent-base.ts); viết lại bảng defaults sẽ
 * đổi hành vi dormant được test khóa.
 */
// eslint-disable-next-line complexity
export function resolveLegacyAgentConfig(config?: Partial<AgentConfig>): AgentConfig {
  return {
    maxRounds: config?.maxRounds ?? 10,
    verbose: config?.verbose ?? false,
    toolTimeout: config?.toolTimeout ?? DEFAULT_TOOL_TIMEOUT_MS,
    cacheResults: config?.cacheResults ?? false,
    toolExecutionStrategy: config?.toolExecutionStrategy ?? "parallel",
    loopStrategy: config?.loopStrategy,
    contextBuilder: {
      maxTokens: config?.contextBuilder?.maxTokens,
      reservedTokens: config?.contextBuilder?.reservedTokens,
      minMessages: config?.contextBuilder?.minMessages ?? 5,
    },
    executor: {
      timeout: config?.executor?.timeout ?? DEFAULT_TOOL_TIMEOUT_MS,
      cacheEnabled: config?.executor?.cacheEnabled ?? false,
      cacheSize: config?.executor?.cacheSize ?? DEFAULT_TOOL_CACHE_SIZE,
      toolExecutionStrategy:
        config?.executor?.toolExecutionStrategy ?? "parallel",
      beforeToolCall: config?.executor?.beforeToolCall,
      afterToolCall: config?.executor?.afterToolCall,
    },
    enableLogging: config?.enableLogging ?? true,
    sessionId: config?.sessionId,
    thinkingBudgets: config?.thinkingBudgets,
    reasoningLevel: config?.reasoningLevel,
    transformContext: config?.transformContext,
    steeringMode: config?.steeringMode ?? "one-at-a-time",
    followUpMode: config?.followUpMode ?? "one-at-a-time",
    debug: config?.debug ?? false,
    compaction: config?.compaction ?? { enabled: true, autoCompact: true },
  };
}

/** Body của AgentBase._prepareModel. */
export function prepareAgentModel(model: Model): Model {
  return {
    id: model.id || model.name,
    name: model.name || model.id,
    api: "openai-completions",
    provider: (model as any).provider || "openai",
    baseUrl: (model as any).baseUrl || "",
    reasoning: (model as any).reasoning || false,
    input: (model as any).input || ["text"],
    cost: (model as any).cost || {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    contextWindow: (model as any).contextWindow,
    maxTokens: (model as any).maxTokens,
  };
}

/** Body của AgentBase.createLogger. */
export function createAgentEventLogger(verbose: boolean): EventEmitter {
  const emitter = new EventEmitter();

  if (verbose) {
    emitter.onAny((event) => {
      const time = new Date(event.timestamp).toISOString();
      const round = `[R${event.round}]`;
      switch (event.type) {
        case "agent:start":
          logger.info(`${time} ${round} 🚀 Agent started`);
          break;
        case "agent:end":
          logger.info(`${time} ${round} ✅ Agent finished`);
          break;
        case "turn:end": {
          const tc = (event as any).toolCallsExecuted;
          logger.info(`${time} ${round} ⏹️ Turn (${tc} tools)`);
          break;
        }
        case "tool:error":
          logger.error(
            `${time} ${round} 💥 Tool error: ${(event as any).toolName}`,
          );
          break;
        case "error":
          logger.error(
            `${time} ${round} 💥 Error: ${(event as any).message}`,
          );
          break;
      }
    });
  }

  return emitter;
}

/** prompt string | turns → ConversationTurn[] (run/runStream dùng chung). */
export function toConversationTurns(arg: string | ConversationTurn[]): ConversationTurn[] {
  return typeof arg === "string"
    ? [
        {
          role: "user",
          content: [{ type: "text", text: arg }],
          timestamp: Date.now(),
        },
      ]
    : arg;
}

/**
 * Initial turns cho resume: assistant cuối ⇒ drain steering rồi follow-up;
 * không có gì trong hàng đợi ⇒ throw. resume() và resumeStream() dùng chung
 * (trước đây resumeStream nhân bản logic inline).
 */
export function resolveResumeInitialTurns(
  lastTurn: ConversationTurn,
  steeringQueue: MessageQueue,
  followUpQueue: MessageQueue,
): ConversationTurn[] {
  if (lastTurn.role !== "assistant") {
    // Continue with empty initial turns (uses existing history)
    return [];
  }
  // Check steering queue first, then follow-up queue.
  if (steeringQueue.hasPending) {
    return steeringQueue.drainAll();
  }
  if (followUpQueue.hasPending) {
    return followUpQueue.drainAll();
  }
  throw new Error(
    "Cannot resume: last message is assistant and no queued messages",
  );
}

/** Phần tạo ToolExecutor của AgentBase._initToolExecutor. */
export function buildToolExecutor(config: AgentConfig, emitter: EventEmitter): ToolExecutor {
  return new ToolExecutor({
    timeout: config.toolTimeout ?? DEFAULT_TOOL_TIMEOUT_MS,
    cacheEnabled: config.cacheResults ?? false,
    cacheSize: 1000,
    toolExecutionStrategy: config.toolExecutionStrategy ?? 'parallel',
    toolMaxRetries: config.toolMaxRetries,
    toolRetryDelayMs: config.toolRetryDelayMs,
    emitter, // Pass emitter for tool execution events
  });
}

/** Đăng ký handler legacy từ config.executor.handlers (vòng lặp nguyên văn). */
export function registerLegacyExecutorHandlers(
  executor: ToolExecutor,
  registry: ToolRegistry,
  handlers: ToolRegistry,
): void {
  for (const [name, handler] of Object.entries(handlers)) {
    (registry as any)[name] = handler;
    executor.register({
      name,
      description: "",
      parameters: {},
      handler: handler,
    });
  }
}

/** Body của AgentBase._registerProvidedTools (chỉ register nếu có handler). */
export function registerProvidedToolHandlers(
  executor: ToolExecutor,
  registry: ToolRegistry,
  tools: AgentTool[],
): void {
  for (const tool of tools) {
    // Only register if a handler is present
    const anyTool = tool as any;
    if (anyTool.handler) {
      // Also add to toolRegistry for legacy checks if needed
      (registry as any)[tool.name] = anyTool.handler as ToolHandler;
      const toolDef: ToolDefinition = {
        name: tool.name,
        description: tool.description || "",
        parameters: tool.parameters || {},
        handler: anyTool.handler as ToolHandler,
        executionMode: tool.executionMode,
        prepareArguments: anyTool.prepareArguments,
      };
      // Preserve readOnly so the executor knows whether this tool's results
      // are cache-safe (read-only) or must invalidate the cache (mutating).
      if (anyTool.readOnly !== undefined) {
        (toolDef as any).readOnly = anyTool.readOnly;
      }
      executor.register(toolDef);
    }
  }
}

/** Body của AgentBase._initStrategy (chọn loop strategy theo config). */
export function createLoopStrategyForConfig(config: AgentConfig): LoopStrategy {
  let strategyName:
    | "react"
    | "plan-solve"
    | "reflection"
    | "simple"
    | "self-refine";
  if (config.loopStrategy) {
    strategyName = config.loopStrategy;
  } else {
    strategyName =
      config.toolExecutionMode === "sequential" ? "simple" : "react";
  }
  return LoopStrategyFactory.create(strategyName);
}

/**
 * Body của AgentBase._createContextBuilder: limits lấy từ model
 * (contextWindow / maxTokens); null khi có custom convertToLlm.
 */
export function buildAgentContextBuilder(
  config: AgentConfig,
  model?: Model,
): ContextBuilder | null {
  if (config.convertToLlm) return null;
  // No model yet: build anyway so the object exists, but WITHOUT limits —
  // setModel() rebuilds it with the model's real contextWindow / maxTokens.
  const prepared = model ? prepareAgentModel(model) : undefined;
  return new ContextBuilder({
    maxTokens: prepared?.contextWindow,
    reservedTokens: prepared?.maxTokens,
    minMessages: config.contextBuilder?.minMessages ?? 5,
  });
}

export interface LlmRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  isRetryable?: (err: any) => boolean;
}

/**
 * Body của AgentBase._callWithRetry — retry LLM call với abortable backoff.
 * - Kiểm tra signal.aborted trước mỗi attempt (DOMException AbortError ở lần đầu)
 * - AbortError ⇒ Error('Aborted', {cause}) — không retry
 * - Hết lượt / không retryable ⇒ throw lỗi cuối
 *
 * complexity 16 > 15: vòng retry có 4 điểm quyết định (aborted trước/sau attempt,
 * AbortError, hết lượt, non-retryable) — move nguyên văn từ AgentBase._callWithRetry
 * (trước đây nằm dưới file-level eslint-disable complexity của agent-base.ts).
 * Tách nhỏ hơn sẽ đổi cấu trúc điều khiển của retry — không làm trong split này.
 */
// eslint-disable-next-line complexity
export async function callWithLlmRetry<T>(
  fn: () => Promise<T>,
  signal: AbortSignal | undefined,
  options: LlmRetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const isRetryable = options.isRetryable ?? ((err: any) => isRetryableLLMError(err));
  let lastError: any;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      // Convert AbortError to a standard abort signal
      if (err?.name === 'AbortError') throw new Error('Aborted', { cause: err });
      if (attempt === maxRetries) break;
      if (!isRetryable(err)) break;
      if (signal?.aborted) throw new Error('Aborted', { cause: err });
      // attempt is 0-based for the retry that just failed; attempt+1 is the retry number (1-based).
      const delay = retryDelayFor(attempt + 1, err, { baseDelayMs, maxDelayMs });
      await abortableSleep(delay, signal);
    }
  }
  throw lastError;
}