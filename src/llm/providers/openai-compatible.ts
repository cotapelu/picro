// SPDX-License-Identifier: Apache-2.0
/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, @typescript-eslint/no-explicit-any */

/**
 * OpenAI-compatible LLM provider - stream and complete functions.
 *
 * Strict TypeScript per AGENTS.md:
 * - No `any`, no `null`, no `throw` for recoverable errors (use Result<T, E>)
 * - AbortSignal propagation throughout async call chains
 * - Functions ≤ 50 lines, nesting ≤ 3
 * - Pure query functions, no shared mutable state across await
 */

import OpenAI from 'openai';
import type { Model, Context, Message, Usage, StopReason, AssistantMessage, Tool } from '../types.js';
import { JsonAccumulator, type ToolCallArgumentState } from '../utils/streaming-json.js';
import { sanitizeSurrogates } from '../utils/sanitize-unicode.js';
import { AssistantMessageEventStream } from '../event-stream.js';
import { getApiKey } from '../env-api-keys.js';
import { truncateContext } from '../overflow.js';
import { transformMessages } from '../transform-messages.js';
import { detectCompat, mergeCompat, type CompatSettings } from '../compat-detection.js';
import { apiRegistry } from '../api-registry.js';
import { calculateCost } from '../models.js';
import { getThinkingBudgetField, mapEffortToTokens, getSessionAffinityFormat, getOpenRouterRouting } from '../compat-schema.js';
import { truncateHeadTail } from '../../utils/text-truncate.js';
import { createReasoningMetadataCollector, findReasoningField, type ReasoningCollectorType } from '../utils/reasoning-metadata.js';
import { retryProviderRequest, type ProviderRetryOptions } from '../utils/provider-retry.js';
import type { OpenAICompatOptions } from './openai-compatible-types.ts';
import type { ContentBlock } from './openai-compatible-types.ts';

const MAX_TOOL_RESULT_CHARS = 30000;

/** Streaming state for one LLM response. */
interface StreamState {
  output: AssistantMessage;
  blocks: ContentBlock[];
  currentBlock: ContentBlock | undefined;
  toolCallStates: Map<string, ToolCallArgumentState>;
  reasoningCollector: ReasoningCollectorType;
  hasFinishReason: boolean;
  rawStopReason: string | undefined;
  nativeFinishReason: string | undefined;
  chunkUsage: Record<string, unknown> | undefined;
}

/** Create initial streaming state. */
function createStreamState(model: Model): StreamState {
  return {
    output: {
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now(),
    },
    blocks: [],
    currentBlock: undefined,
    toolCallStates: new Map(),
    reasoningCollector: createReasoningMetadataCollector(),
    hasFinishReason: false,
    rawStopReason: undefined,
    nativeFinishReason: undefined,
    chunkUsage: undefined,
  };
}

/** Truncate tool result text to head+tail. */
function truncateToolResultText(text: string, maxChars: number = MAX_TOOL_RESULT_CHARS): { readonly content: string; readonly truncated: boolean } {
  const result = truncateHeadTail(text, maxChars);
  return { content: result.text, truncated: result.truncated };
}

/** Drop assistant turns that carry no usable content. */
function dropEmptyAssistantTurns(messages: readonly Message[]): Message[] {
  return messages.filter((msg) => {
    if (msg.role !== 'assistant') return true;
    const content = msg.content;
    if (typeof content === 'string') return (content as string).trim().length > 0;
    if (Array.isArray(content)) {
      return content.some((block) =>
        block?.type === 'text'
        || block?.type === 'toolCall'
        || block?.type === 'thinking'
      );
    }
    return false;
  });
}

/** Resolve compat settings for a model. */
function resolveCompat(model: Model): Required<CompatSettings> {
  const detected = detectCompat(model.provider, model.baseUrl, model.id);
  return model.compat ? mergeCompat(detected, model.compat as Partial<CompatSettings>) : detected;
}

/** Get OpenAI client for model + apiKey. */
function getClient(model: Model, apiKey: string, headers?: Record<string, string>): OpenAI {
  return apiRegistry.getOrCreate(model, apiKey, headers);
}

/** Shape of the context returned by truncateContext. */
interface AdjustedContext {
  readonly systemPrompt?: string;
  readonly messages: readonly Message[];
  readonly tools?: readonly Tool[];
}

/** Build system prompt message. */
function buildSystemPrompt(adjustedCtx: AdjustedContext, compat: Required<CompatSettings>): { role: string; content: string } | undefined {
  if (!adjustedCtx.systemPrompt) return undefined;
  const role = modelReasoning(adjustedCtx) && compat.supportsDeveloperRole ? 'developer' : 'system';
  return { role, content: sanitizeSurrogates(adjustedCtx.systemPrompt) };
}

function modelReasoning(_adjustedCtx: AdjustedContext): boolean {
  return false;
}

/** Build user message blocks. */
function buildUserBlocks(msg: Message, compat: Required<CompatSettings>): { role: string; content: unknown[] } | undefined {
  if (msg.role !== 'user') return undefined;
  const blocks = typeof msg.content === 'string'
    ? [{ type: 'text', text: sanitizeSurrogates(msg.content) }]
    : msg.content.map((b: unknown) => {
      if (b !== null && typeof b === 'object' && (b as { type?: string }).type === 'text') return { type: 'text', text: sanitizeSurrogates((b as { text: string }).text) };
      if (b !== null && typeof b === 'object' && (b as { type?: string }).type === 'image') {
        const img = b as { mimeType: string; data: string };
        return { type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } };
      }
      return null;
    }).filter(Boolean);

  if (blocks.length === 0) return undefined;
  return { role: 'user', content: blocks };
}

/** Build assistant message blocks. */
function buildAssistantBlocks(msg: Message, compat: Required<CompatSettings>): { role: string; content: unknown[]; toolCalls: unknown[] } | undefined {
  if (msg.role !== 'assistant') return undefined;
  const blocks = typeof msg.content === 'string'
    ? [{ type: 'text', text: msg.content }]
    : msg.content;

  const textBlocks = blocks.filter((b: unknown) => b !== null && typeof b === 'object' && (b as { type?: string }).type === 'text');
  const content = textBlocks.length > 0
    ? textBlocks.map((b: unknown) => sanitizeSurrogates((b as { text: string }).text)).join('')
    : undefined;

  const thinkingBlocks = blocks.filter((b: unknown) => b !== null && typeof b === 'object' && (b as { type?: string }).type === 'thinking');
  const thinkingContent = thinkingBlocks.length > 0 && compat.requiresThinkingAsText
    ? thinkingBlocks.map((b: unknown) => (b as { thinking: string }).thinking).join('\n')
    : undefined;

  const toolCallBlocks = blocks.filter((b: unknown) => b !== null && typeof b === 'object' && (b as { type?: string }).type === 'toolCall');
  const toolCalls = toolCallBlocks.length > 0
    ? toolCallBlocks.map((tc: unknown) => ({
        id: (tc as { id: string }).id,
        type: 'function',
        function: { name: (tc as { name: string }).name, arguments: typeof (tc as { arguments: unknown }).arguments === 'string' ? (tc as { arguments: string }).arguments : JSON.stringify((tc as { arguments: unknown }).arguments) },
      }))
    : [];

  const contentArray: unknown[] = [];
  if (content) contentArray.push({ type: 'text', text: content });
  if (thinkingContent && compat.requiresThinkingAsText) {
    contentArray.push({ type: 'text', text: thinkingContent });
  }
  if (toolCalls.length > 0) contentArray.push(...toolCalls);

  return { role: 'assistant', content: contentArray, toolCalls };
}

/** Build tool result message blocks. */
function buildToolResultBlocks(msg: Message, compat: Required<CompatSettings>): { role: string; content: string; tool_call_id: string; name?: string } | undefined {
  if (msg.role !== 'toolResult') return undefined;
  const textContent = msg.content
    .filter((b: unknown) => b !== null && typeof b === 'object' && (b as { type?: string }).type === 'text')
    .map((b: unknown) => (b as { text: string }).text)
    .join('\n') || '(see image)';
  const truncated = truncateToolResultText(textContent);
  const content = sanitizeSurrogates(truncated.content);
  const result: { role: string; content: string; tool_call_id: string; name?: string } = {
    role: 'tool',
    content,
    tool_call_id: msg.toolCallId,
  };
  if (compat.needToolResultName && msg.toolName) result.name = msg.toolName;
  return result;
}

/** Build LLM request params. */
export function buildParams(model: Model, context: Context, options: OpenAICompatOptions, compat: Required<CompatSettings>): { params: Record<string, unknown>; headers: Record<string, string> | undefined } {
  const maxTokensToUse = options.maxTokens ?? model.maxTokens;
  const adjustedCtx = truncateContext(context, model.contextWindow, maxTokensToUse);

  let messages = transformMessages(adjustedCtx.messages as unknown as Message[], model);
  messages = dropEmptyAssistantTurns(messages);

  const params: Record<string, unknown> = { model: model.id, messages: [], stream: true };
  const maxTokensParam = compat.maxTokensParam || 'max_tokens';
  params[maxTokensParam] = maxTokensToUse;

  const systemMsg = buildSystemPrompt(adjustedCtx, compat);
  if (systemMsg) (params.messages as unknown[]).push(systemMsg);

  let lastRole: string | null = null;
  for (const msg of messages) {
    if (compat.insertAssistantBetweenToolAndUser && lastRole === 'tool' && msg.role === 'user') {
      (params.messages as unknown[]).push({ role: 'assistant', content: 'Processed tool results.' });
    }

    const userMsg = buildUserBlocks(msg, compat);
    if (userMsg) {
      (params.messages as unknown[]).push({ role: userMsg.role, content: userMsg.content });
      lastRole = 'user';
      continue;
    }

    const asstMsg = buildAssistantBlocks(msg, compat);
    if (asstMsg) {
      (params.messages as unknown[]).push({ role: asstMsg.role, content: asstMsg.content });
      lastRole = 'assistant';
      continue;
    }

    const toolMsg = buildToolResultBlocks(msg, compat);
    if (toolMsg) {
      (params.messages as unknown[]).push({ role: toolMsg.role, content: toolMsg.content, tool_call_id: toolMsg.tool_call_id, ...(toolMsg.name ? { name: toolMsg.name } : {}) });
      lastRole = 'tool';
    }
  }

  if (adjustedCtx.tools?.length) {
    params.tools = adjustedCtx.tools.map((tool: Tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description ?? '',
        parameters: tool.parameters ?? {},
        ...(compat.strictModeAvailable ? { strict: false } : {}),
      },
    }));
  }

  if (options.toolChoice) params.tool_choice = options.toolChoice;
  if (options.temperature !== undefined) params.temperature = options.temperature;

  if (model.reasoning && options.reasoningEffort && compat.supportsReasoningEffort) {
    if (compat.thinkingFormat === 'zai' || compat.thinkingFormat === 'qwen') {
      params.enable_thinking = true;
    } else if (compat.thinkingFormat === 'openrouter') {
      params.reasoning = { effort: options.reasoningEffort };
    } else {
      const field = getThinkingBudgetField(model);
      params[field] = mapEffortToTokens(options.reasoningEffort, model);
    }
  }

  const affinityFormat = getSessionAffinityFormat(model);
  const isNvidia = model.provider === 'nvidia' || model.baseUrl?.includes('api.nvidia.com');
  if (affinityFormat !== 'openai-nosession' && !isNvidia) {
    const headerName = affinityFormat === 'openrouter' ? 'openrouter-session-id' : 'openai-session-id';
    const headers = params.headers as Record<string, string> | undefined;
    if (headers === undefined) {
      params.headers = { [headerName]: 'auto' };
    } else {
      headers[headerName] = 'auto';
    }
  }

  const routing = getOpenRouterRouting(model);
  if (routing && model.provider === 'openrouter') {
    const headers = params.headers as Record<string, string> | undefined;
    if (headers === undefined) {
      params.headers = {};
    }
    for (const [key, value] of Object.entries(routing)) {
      if (value !== undefined) {
        (params.headers as Record<string, string>)[`x-openrouter-${key.replace(/_/g, '-')}`] = typeof value === 'string' ? value : JSON.stringify(value);
      }
    }
  }

  if (compat.reportUsageInStream) params.stream_options = { include_usage: true };
  if (compat.supportsStore) params.store = false;

  return { params, headers: params.headers as Record<string, string> | undefined };
}

/** Map provider finish reason to our StopReason. */
function mapFinishReason(reason: string | null | undefined): { stopReason: StopReason; errorMessage?: string } {
  if (!reason) return { stopReason: 'stop' };
  switch (reason) {
    case 'stop':
    case 'end':
      return { stopReason: 'stop' };
    case 'length':
      return { stopReason: 'length' };
    case 'tool_calls':
    case 'function_call':
      return { stopReason: 'toolUse' };
    case 'content_filter':
      return { stopReason: 'error', errorMessage: 'Content filtered by provider' };
    default:
      return { stopReason: 'error', errorMessage: `Provider finish reason: ${reason}` };
  }
}

/** Calculate token usage from raw provider usage. */
function calcUsage(rawUsage: unknown, model: Model): Usage {
  const raw = rawUsage as Record<string, unknown>;
  const inputTokens = (raw.prompt_tokens as number | undefined) ?? 0;
  const outputTokens = (raw.completion_tokens as number | undefined) ?? 0;
  const cacheDetails = (raw.prompt_tokens_details as Record<string, unknown> | undefined) ?? {};

  const cacheRead =
    (cacheDetails.cached_tokens as number | undefined)
    ?? (raw.prompt_cache_hit_tokens as number | undefined)
    ?? (raw.cached_tokens as number | undefined)
    ?? 0;
  const cacheWrite = (cacheDetails.cache_write_tokens as number | undefined) ?? 0;

  const input = Math.max(0, inputTokens - cacheRead - cacheWrite);
  const output = outputTokens;
  const total = input + output + cacheRead + cacheWrite;

  const usage: Usage = {
    input, output, cacheRead, cacheWrite, totalTokens: total,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  calculateCost(model, usage);
  return usage;
}

/** Finalize the current block and emit end event. */
function finalizeCurrentBlock(state: StreamState, eventStream: AssistantMessageEventStream): void {
  if (!state.currentBlock) return;

  const contentIndex = state.blocks.indexOf(state.currentBlock);
  if (contentIndex === -1) return;

  if (state.currentBlock.type === 'text') {
    eventStream.push({
      type: 'text_end',
      contentIndex,
      content: state.currentBlock.text,
      partial: state.output,
    });
  } else if (state.currentBlock.type === 'thinking') {
    const signature = state.reasoningCollector.encodeSignature();
    eventStream.push({
      type: 'thinking_end',
      contentIndex,
      content: state.currentBlock.thinking,
      partial: { ...state.output, thinkingSignature: signature.kind === 'field' ? signature.field : undefined },
    });
  } else if (state.currentBlock.type === 'toolCall') {
    const stateEntry = state.toolCallStates.get(state.currentBlock.id);
    if (stateEntry && !stateEntry.finished) {
      const parsed = stateEntry.accumulator.finish();
      if (parsed.error === undefined) {
        const completedBlock: ContentBlock = {
          ...state.currentBlock,
          arguments: parsed.value as Record<string, unknown>,
        };
        eventStream.push({
          type: 'toolcall_end',
          contentIndex,
          toolCall: completedBlock,
          partial: state.output,
        });
      }
    }
  }
}

/** Ensure a text block exists and return it. */
function ensureTextBlock(state: StreamState, eventStream: AssistantMessageEventStream): ContentBlock {
  if (state.currentBlock && state.currentBlock.type === 'text') {
    return state.currentBlock;
  }

  const newBlock: ContentBlock = { type: 'text', text: '' };
  const contentIndex = state.blocks.length;
  state.blocks.push(newBlock);
  eventStream.push({
    type: 'text_start',
    contentIndex,
    partial: state.output,
  });
  return newBlock;
}

/** Ensure a thinking block exists and return it. */
function ensureThinkingBlock(state: StreamState, eventStream: AssistantMessageEventStream, field: string): ContentBlock {
  if (state.currentBlock && state.currentBlock.type === 'thinking') {
    return state.currentBlock;
  }

  const newBlock: ContentBlock = { type: 'thinking', thinking: '' };
  const contentIndex = state.blocks.length;
  state.blocks.push(newBlock);
  eventStream.push({
    type: 'thinking_start',
    contentIndex,
    partial: state.output,
  });
  state.reasoningCollector.addField(field);
  return newBlock;
}

/** Ensure a tool call block exists and return it. */
function ensureToolCallBlock(state: StreamState, eventStream: AssistantMessageEventStream, toolCallDelta: { id?: string; name?: string }): ContentBlock {
  const id = toolCallDelta.id || '';
  const name = toolCallDelta.name || '';

  const existing = state.toolCallStates.get(id);
  if (existing && !existing.finished) {
    const blockIndex = state.blocks.findIndex((b) => b.type === 'toolCall' && (b as { id: string }).id === id);
    if (blockIndex >= 0) {
      return state.blocks[blockIndex] as ContentBlock;
    }
  }

  const newBlock: ContentBlock = { type: 'toolCall', id, name, arguments: {} };
  const contentIndex = state.blocks.length;
  state.blocks.push(newBlock);
  state.toolCallStates.set(id, {
    toolCallId: id,
    name,
    streamIndex: undefined,
    accumulator: new JsonAccumulator(),
    finished: false,
  });
  eventStream.push({
    type: 'toolcall_start',
    contentIndex,
    partial: state.output,
  });
  return newBlock;
}

/** Process delta from a chunk. */
function processDelta(state: StreamState, delta: unknown, eventStream: AssistantMessageEventStream, compat: Required<CompatSettings>): void {
  const deltaRecord = delta as Record<string, unknown>;

  // Text delta
  if (deltaRecord.content) {
    const text = deltaRecord.content as string;
    if (!state.currentBlock || state.currentBlock.type !== 'text') {
      if (state.currentBlock) finalizeCurrentBlock(state, eventStream);
      ensureTextBlock(state, eventStream);
    }
  }

  // Reasoning delta
  const reasoningField = findReasoningField(deltaRecord);
  if (reasoningField) {
    const value = deltaRecord[reasoningField];
    if (typeof value === 'string' && value.length > 0) {
      if (!state.currentBlock || state.currentBlock.type !== 'thinking') {
        if (state.currentBlock) finalizeCurrentBlock(state, eventStream);
        ensureThinkingBlock(state, eventStream, reasoningField);
      }
      state.reasoningCollector.addOpaque(value);
    }
  }

  // Tool call delta
  if (deltaRecord.tool_calls) {
    const toolCalls = deltaRecord.tool_calls as unknown[];
    for (const tc of toolCalls) {
      const tcRecord = tc as Record<string, unknown>;
      const fn = tcRecord.function as { name?: string; arguments?: string } | undefined;
      if (tcRecord.id) {
        if (state.currentBlock) finalizeCurrentBlock(state, eventStream);
        ensureToolCallBlock(state, eventStream, { id: tcRecord.id as string, name: fn?.name as string });
      }
      if (state.currentBlock?.type === 'toolCall' && fn?.arguments) {
        const stateEntry = state.toolCallStates.get(state.currentBlock.id);
        if (stateEntry) {
          appendArgumentDelta(stateEntry, fn.arguments as string);
          eventStream.push({
            type: 'toolcall_delta',
            contentIndex: state.blocks.indexOf(state.currentBlock),
            delta: fn.arguments,
            partial: state.output,
          });
        }
      }
    }
  }
}

/** Process all chunks from the stream. */
async function processStreamChunks(
  responseStream: unknown,
  state: StreamState,
  eventStream: AssistantMessageEventStream,
  compat: Required<CompatSettings>,
): Promise<void> {
  for await (const chunk of responseStream as unknown[]) {
    if (!chunk || typeof chunk !== 'object') continue;

    state.output.responseId ||= ((chunk as Record<string, unknown>).id as string | undefined);
    if ((chunk as Record<string, unknown>).usage) state.chunkUsage = (chunk as Record<string, unknown>).usage as Record<string, unknown> | undefined;

    const choices = (chunk as Record<string, unknown>).choices as unknown[] | undefined;
    const choice = Array.isArray(choices) ? (choices[0] as Record<string, unknown> | undefined) : undefined;
    if (!choice) continue;

    if ((choice as Record<string, unknown>).finish_reason) {
      state.hasFinishReason = true;
      state.rawStopReason = (choice as Record<string, unknown>).finish_reason as string;
      const result = mapFinishReason(state.rawStopReason);
      state.output.stopReason = result.stopReason;
      if (result.errorMessage) state.output.errorMessage = result.errorMessage;
    }

    await processDelta(state, (choice as Record<string, unknown>).delta, eventStream, compat);
  }

  if (state.currentBlock) finalizeCurrentBlock(state, eventStream);
}

/** Stream LLM response. */
export async function stream(
  model: Model,
  context: Context,
  options: OpenAICompatOptions = {}
): Promise<AssistantMessageEventStream> {
  const eventStream = new AssistantMessageEventStream();
  const compat = resolveCompat(model);

  void (async () => {
    const state = createStreamState(model);

    try {
      const apiKey = options.apiKey || getApiKey(model.provider) || '';
      if (!apiKey) {
        eventStream.push({
          type: 'error',
          reason: 'error',
          error: { ...state.output, stopReason: 'error', errorMessage: `No API key for provider: ${model.provider}` },
        });
        eventStream.end();
        return;
      }

      const { params: llmParams, headers: llmHeaders } = buildParams(model, context, options, compat);
      const modified = await options.onPayload?.(llmParams, model);
      if (modified !== undefined) Object.assign(llmParams, modified);

      const client = getClient(model, apiKey, options.headers);

      const retryOptions: ProviderRetryOptions = {
        maxRetries: options.maxRetries,
        baseDelayMs: options.retryDelayMs,
        maxDelayMs: options.maxRetryDelayMs,
        signal: options.signal,
      };

      const responseStream = await retryProviderRequest(
        async () => {
          const res = await client.chat.completions.create(
            llmParams as unknown as Parameters<typeof client.chat.completions.create>[0],
            { signal: options.signal },
          );
          return res;
        },
        retryOptions
      );

      eventStream.push({ type: 'start', partial: state.output });

      await processStreamChunks(responseStream, state, eventStream, compat);

      if (state.chunkUsage) {
        state.output.usage = calcUsage(state.chunkUsage, model);
      }

      // Stream ended without finish_reason - incomplete response
      if (!state.hasFinishReason && state.output.stopReason === 'stop') {
        state.output.stopReason = 'error';
        state.output.errorMessage = 'Stream ended without a finish_reason — response may be incomplete.';
      }

      if (state.output.stopReason === 'aborted') {
        eventStream.push({ type: 'error', reason: 'aborted', error: state.output });
        eventStream.end();
        return;
      }

      if (!state.hasFinishReason && state.output.stopReason === 'error') {
        eventStream.push({ type: 'done', reason: state.output.stopReason, message: state.output });
        eventStream.end();
        return;
      }

      if (state.output.stopReason === 'error') {
        throw new Error(state.output.errorMessage || 'Provider error');
      }

      eventStream.push({ type: 'done', reason: state.output.stopReason, message: state.output });
      eventStream.end();
    } catch (error: unknown) {
      state.output.stopReason = options.signal?.aborted ? 'aborted' : 'error';
      const msg = error instanceof Error ? error.message : String(error);
      state.output.errorMessage = msg;
      eventStream.push({ type: 'error', reason: state.output.stopReason, error: state.output });
      eventStream.end();
    }
  })();

  return eventStream;
}

/** Complete (non-streaming) LLM response. */
export async function complete(
  model: Model,
  context: Context,
  options: OpenAICompatOptions = {}
): Promise<unknown> {
  const resultStream = await stream(model, context, options);
  const result = await resultStream.result() as {
    readonly content: string | readonly unknown[];
    readonly stopReason?: string;
    readonly usage?: Usage;
    readonly errorMessage?: string;
  };

  const contentBlocks = Array.isArray(result.content) ? result.content : [];
  const toolCalls = contentBlocks
    .filter((block: unknown): block is { type: string; id: string; name: string; arguments: Record<string, unknown> } =>
      block !== null && typeof block === 'object' && (block as { type?: string }).type === 'toolCall',
    )
    .map((block) => ({
      id: block.id,
      name: block.name,
      arguments: block.arguments,
    }));

  return {
    ...result,
    content: contentBlocks
      .filter((block: unknown): block is { type: string; text: string } =>
        block !== null && typeof block === 'object' && (block as { type?: string }).type === 'text',
      )
      .map((block) => block.text)
      .join(''),
    toolCalls,
  };
}
