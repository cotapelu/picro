import OpenAI from 'openai';
import type { Model, Context, Usage } from '../types.js';
import { parseStreamingJson } from '../utils/json-parse.js';
import { AssistantMessageEventStream } from '../event-stream.js';
import { getApiKey, getRequiredEnvVars } from '../env-api-keys.js';
import { detectCompat, mergeCompat, CompatSettings } from '../compat-detection.js';
import { apiRegistry } from '../api-registry.js';
import { calculateCost } from '../models.js';
import { buildParams, type OpenAICompatOptions } from './openai-compatible-params.js';

// Re-export: public API cũ (consumers import từ openai-compatible.js).
export { buildParams };
export type { OpenAICompatOptions };

/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

function resolveCompat(model: Model): Required<CompatSettings> {
  const detected = detectCompat(model.provider, model.baseUrl, model.id);
  return model.compat ? mergeCompat(detected, model.compat as Partial<CompatSettings>) : detected;
}

function getClient(model: Model, apiKey: string, headers?: Record<string, string>): OpenAI {
  return apiRegistry.getOrCreate(model, apiKey, headers);
}

function mapFinishReason(reason: string | null | undefined): { reason: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted'; message?: string } {
  if (!reason) return { reason: 'stop' };
  switch (reason) {
    case 'stop': case 'end': return { reason: 'stop' };
    case 'length': return { reason: 'length' };
    case 'tool_calls': case 'function_call': return { reason: 'toolUse' };
    case 'content_filter': return { reason: 'error', message: 'Content filtered by provider' };
    default: return { reason: 'error', message: `Provider finish reason: ${reason}` };
  }
}

function calcUsage(rawUsage: any, model: Model): Usage {
  const inputTokens = rawUsage.prompt_tokens || 0;
  const outputTokens = rawUsage.completion_tokens || 0;
  const cacheDetails = rawUsage.prompt_tokens_details || {};

  // Provider placement differs (OpenAI/OpenRouter: prompt_tokens_details.cached_tokens,
  // DeepSeek: prompt_cache_hit_tokens, Kimi: top-level cached_tokens). cached_tokens is a
  // cache-READ count; cache_write_tokens is a separate write count and must NOT be
  // subtracted from it, otherwise spec-compliant providers are under-reported.
  const cacheRead = cacheDetails.cached_tokens ?? rawUsage.prompt_cache_hit_tokens ?? rawUsage.cached_tokens ?? 0;
  const cacheWrite = cacheDetails.cache_write_tokens || 0;

  // completion_tokens already includes reasoning_tokens (documented OpenAI behavior):
  // adding them again double-counted output tokens and inflated totalTokens, which
  // feeds cost calculation and the compaction threshold.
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

/** State tích luỹ của một stream: output + blocks + block đang mở + usage + finish flag. */
interface ChunkAccumulator {
  output: any;
  blocks: any[];
  currentBlock: any;
  chunkUsage: any;
  sawFinishReason: boolean;
  /** F-23: block toolCall tra cứu theo `tc.index` (OpenAI streaming spec) —
   *  delta của nhiều tool call xen kẽ không bị trộn vào chung một block. */
  toolCallBlocks: Map<number, StreamToolCallBlock>;
}

/** F-23: toolCall block trong accumulator. Mang metadata checkpoint để parse
 *  arguments incremental (ngưỡng tăng dần theo luỹ thừa 2) thay vì re-parse
 *  toàn bộ partialArgs mỗi delta — O(n²) với arguments dài (write-tool lớn).
 *  Parse chính xác cuối cùng được thực hiện tại finalizeToolCallBlocks. */
interface StreamToolCallBlock {
  type: 'toolCall';
  id: string;
  name: string;
  arguments: unknown;
  partialArgs: string;
  index: number | undefined;
  contentIndex: number;
  argsParsedLen: number;
  argsParseEvery: number;
}

function createStreamOutput(model: Model): any {
  return {
    role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop' as const, timestamp: Date.now(),
  };
}

/** F-03 fix: báo lỗi kèm chỉ dẫn cụ thể thay vì thông báo mù. */
function resolveApiKeyOrThrow(model: Model, options: OpenAICompatOptions): string {
  const apiKey = options.apiKey || getApiKey(model.provider) || '';
  if (apiKey) return apiKey;
  const envVars = getRequiredEnvVars(model.provider);
  const hint = envVars.length > 0
    ? `set ${envVars.join(' or ')}`
    : `set ${model.provider.toUpperCase()}_API_KEY`;
  throw new Error(
    `No API key for provider "${model.provider}" — ${hint}, ` +
    `or save the key to ~/.picro/agent/auth.json, or pass --api-key`,
  );
}

/** Xử lý một chunk: usage/finish_reason + các loại delta (text/reasoning/tool_calls). */
function processChunk(eventStream: AssistantMessageEventStream, acc: ChunkAccumulator, chunk: any): void {
  if (!chunk) return;

  acc.output.responseId ||= chunk.id;
  if (chunk.usage) acc.chunkUsage = chunk.usage;
  const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
  if (choice?.usage) acc.chunkUsage = choice.usage;
  if (!choice) return;

  if (choice.finish_reason) {
    acc.sawFinishReason = true;
    const res = mapFinishReason(choice.finish_reason);
    acc.output.stopReason = res.reason;
    if (res.message) acc.output.errorMessage = res.message;
  }

  const delta = choice.delta;
  if (!delta) return;

  applyTextDelta(eventStream, acc, delta.content);
  applyReasoningDelta(eventStream, acc, delta);
  applyToolCallDeltas(eventStream, acc, delta.tool_calls);
}

/** Loại event đóng block. */
type BlockEndType = 'text_end' | 'thinking_end' | 'toolcall_end';

/** F-23: contentIndex của block — toolCall block mang sẵn chỉ số; block
 *  text/thinking luôn là block được push gần nhất khi là currentBlock. */
function blockContentIndex(acc: ChunkAccumulator, block: any): number {
  return typeof block?.contentIndex === 'number' ? block.contentIndex : acc.blocks.length - 1;
}

/** Phát event đóng block hiện tại (nội dung = text || thinking). */
function pushBlockEnd(eventStream: AssistantMessageEventStream, acc: ChunkAccumulator, endType: BlockEndType): void {
  eventStream.push({
    type: endType,
    contentIndex: blockContentIndex(acc, acc.currentBlock),
    content: acc.currentBlock.text || acc.currentBlock.thinking,
    partial: acc.output,
  });
}

function applyTextDelta(eventStream: AssistantMessageEventStream, acc: ChunkAccumulator, deltaContent: string): void {
  if (!deltaContent) return;
  if (!acc.currentBlock || acc.currentBlock.type !== 'text') {
    if (acc.currentBlock) {
      const endType = acc.currentBlock.type === 'text' ? 'text_end' : 'thinking_end';
      pushBlockEnd(eventStream, acc, endType);
    }
    acc.currentBlock = { type: 'text', text: '' };
    acc.blocks.push(acc.currentBlock);
    eventStream.push({ type: 'text_start', contentIndex: acc.blocks.length - 1, partial: acc.output });
  }
  acc.currentBlock.text += deltaContent;
  eventStream.push({ type: 'text_delta', contentIndex: acc.blocks.length - 1, delta: deltaContent, partial: acc.output });
}

function applyReasoningDelta(eventStream: AssistantMessageEventStream, acc: ChunkAccumulator, delta: any): void {
  const reasoningKey = ['reasoning_content', 'reasoning', 'reasoning_text'].find(k => (delta)[k]);
  if (!reasoningKey) return;
  if (!acc.currentBlock || acc.currentBlock.type !== 'thinking') {
    if (acc.currentBlock) {
      const endType = acc.currentBlock.type === 'text' ? 'text_end' : 'thinking_end';
      pushBlockEnd(eventStream, acc, endType);
    }
    acc.currentBlock = { type: 'thinking', thinking: '', source: reasoningKey };
    acc.blocks.push(acc.currentBlock);
    eventStream.push({ type: 'thinking_start', contentIndex: acc.blocks.length - 1, partial: acc.output });
  }
  acc.currentBlock.thinking += (delta)[reasoningKey];
  eventStream.push({ type: 'thinking_delta', contentIndex: acc.blocks.length - 1, delta: (delta)[reasoningKey], partial: acc.output });
}

function applyToolCallDeltas(eventStream: AssistantMessageEventStream, acc: ChunkAccumulator, toolCalls: any): void {
  if (!toolCalls) return;
  for (const tc of toolCalls) {
    // F-23: provider tuân thủ spec gửi `index` trên mỗi delta → định tuyến
    // theo block; provider cũ không gửi → hành vi legacy (id mở block mới).
    if (typeof tc.index === 'number') {
      applyIndexedToolCallDelta(eventStream, acc, tc);
    } else {
      applyLegacyToolCallDelta(eventStream, acc, tc);
    }
  }
}

/** F-23: mở block toolCall mới — push vào blocks, set currentBlock, phát toolcall_start. */
function openToolCallBlock(
  eventStream: AssistantMessageEventStream,
  acc: ChunkAccumulator,
  tc: { id?: string; function?: { name?: string } },
  index: number | undefined,
): StreamToolCallBlock {
  const block: StreamToolCallBlock = {
    type: 'toolCall',
    id: tc.id || '',
    name: tc.function?.name || '',
    arguments: {},
    partialArgs: '',
    index,
    contentIndex: acc.blocks.length,
    argsParsedLen: 0,
    argsParseEvery: 1,
  };
  acc.blocks.push(block);
  acc.currentBlock = block;
  eventStream.push({ type: 'toolcall_start', contentIndex: block.contentIndex, partial: acc.output });
  return block;
}

/** F-23: cộng dồn arguments + parse theo checkpoint tăng dần theo luỹ thừa 2
 *  (1, 2, 4, … ký tự) — tổng chi phí parse O(n) thay vì O(n²) khi re-parse
 *  toàn bộ mỗi delta. Parse chính xác cuối cùng tại finalizeToolCallBlocks. */
function appendToolCallArgs(
  eventStream: AssistantMessageEventStream,
  acc: ChunkAccumulator,
  block: StreamToolCallBlock,
  deltaArgs: string,
): void {
  block.partialArgs += deltaArgs;
  if (block.partialArgs.length >= block.argsParsedLen + block.argsParseEvery) {
    block.arguments = parseStreamingJson(block.partialArgs);
    block.argsParsedLen = block.partialArgs.length;
    block.argsParseEvery *= 2;
  }
  eventStream.push({ type: 'toolcall_delta', contentIndex: block.contentIndex, delta: deltaArgs, partial: acc.output });
}

/** F-23: delta có `index` — định tuyến theo block trong toolCallBlocks.
 *  Block toolCall khác đang mở KHÔNG bị đóng: delta xen kẽ có thể quay lại
 *  ghi tiếp vào block đó (finalize mới đóng block current). */
function applyIndexedToolCallDelta(
  eventStream: AssistantMessageEventStream,
  acc: ChunkAccumulator,
  tc: { index: number; id?: string; function?: { name?: string; arguments?: string } },
): void {
  let block = acc.toolCallBlocks.get(tc.index);
  if (!block) {
    if (acc.currentBlock && acc.currentBlock.type !== 'toolCall') {
      const endType = acc.currentBlock.type === 'text' ? 'text_end' : 'thinking_end';
      pushBlockEnd(eventStream, acc, endType);
    }
    block = openToolCallBlock(eventStream, acc, tc, tc.index);
    acc.toolCallBlocks.set(tc.index, block);
  }
  if (tc.id) block.id = tc.id;
  if (tc.function?.name) block.name = tc.function?.name;
  if (tc.function?.arguments) {
    acc.currentBlock = block;
    appendToolCallArgs(eventStream, acc, block, tc.function.arguments);
  }
}

/** Hành vi legacy (provider không gửi `index`): `tc.id` đóng block hiện tại
 *  và mở block mới; delta không id nối tiếp block toolCall đang mở. */
function applyLegacyToolCallDelta(
  eventStream: AssistantMessageEventStream,
  acc: ChunkAccumulator,
  tc: { id?: string; function?: { name?: string; arguments?: string } },
): void {
  if (tc.id) {
    if (acc.currentBlock) {
      const endType = acc.currentBlock.type === 'text' ? 'text_end' : 'thinking_end';
      pushBlockEnd(eventStream, acc, endType);
    }
    openToolCallBlock(eventStream, acc, tc, undefined);
  }
  if (acc.currentBlock?.type === 'toolCall' && tc.function?.arguments) {
    appendToolCallArgs(eventStream, acc, acc.currentBlock, tc.function.arguments);
  }
}

/** F-23: parse chính xác lần cuối mọi block toolCall còn nợ checkpoint
 *  (block nhận delta cuối rồi không nhận thêm nữa khi stream kết thúc). */
function finalizeToolCallBlocks(acc: ChunkAccumulator): void {
  for (const block of acc.blocks) {
    if (block?.type === 'toolCall' && block.argsParsedLen < block.partialArgs.length) {
      block.arguments = parseStreamingJson(block.partialArgs);
      block.argsParsedLen = block.partialArgs.length;
    }
  }
}

/**
 * Finalize: đóng block cuối + usage + streamCutEarly check + terminal handling.
 * Throw khi stopReason error (agent-loop có retry/circuit-breaker) — giữ nguyên
 * hành vi cũ: lỗi thực throw, stream-cut-sớm (không finish_reason) thì done.
 */
/** Đóng block cuối cùng của stream (endType theo loại block đang mở). */
function closeFinalBlock(eventStream: AssistantMessageEventStream, acc: ChunkAccumulator): void {
  if (!acc.currentBlock) return;
  const endType = acc.currentBlock.type === 'text' ? 'text_end' : acc.currentBlock.type === 'thinking' ? 'thinking_end' : 'toolcall_end';
  const content = acc.currentBlock.text || acc.currentBlock.thinking;
  eventStream.push({ type: endType, contentIndex: blockContentIndex(acc, acc.currentBlock), content, toolCall: acc.currentBlock.type === 'toolCall' ? acc.currentBlock : undefined, partial: acc.output });
}

function finalizeStream(eventStream: AssistantMessageEventStream, acc: ChunkAccumulator, model: Model): void {
  const output = acc.output;

  // F-23: parse chính xác args của mọi toolCall block trước khi đóng/publish.
  finalizeToolCallBlocks(acc);
  closeFinalBlock(eventStream, acc);

  if (acc.chunkUsage) output.usage = calcUsage(acc.chunkUsage, model);

  // Nếu provider đóng stream mà KHÔNG bao giờ gửi finish_reason, phản hồi
  // chưa hoàn tất — KHÔNG được coi là 'stop' (dẫn đến agent về ready sớm
  // với văn bản bị cắt giữa chừng). Đánh dấu lỗi để agent-loop có thể
  // xử lý retry/tiếp tục thay vì im lặng trả về câu trả lời chưa xong.
  if (!acc.sawFinishReason && output.stopReason === 'stop') {
    output.stopReason = 'error';
    output.errorMessage = 'Stream ended without a finish_reason — response may be incomplete.';
    // Đánh dấu stream bị cắt sớm để agent-loop biết đây không phải lỗi thực
    // sự, mà là provider đóng kết nối trước khi xong phản hồi. Agent sẽ
    // inject system notice và tiếp tục vòng vòng thay vì về ready sớm.
    output._streamCutEarly = true;
  }

  if (output.stopReason === 'aborted') {
    eventStream.push({ type: 'error', reason: 'aborted', error: output });
    eventStream.end();
    return;
  }

  // Nếu provider đóng stream mà KHÔNG bao giờ gửi finish_reason, phản hồi
  // chưa hoàn tất — KHÔNG được coi là 'stop'. Không throw: để agent-loop xử lý
  // (streamCutEarly trong _processTurnWithoutTools) thay vì kết thúc ngay
  // lập tức → agent không bị "khựng" khi provider đóng stream sớm mà không
  // gửi finish_reason. Các lỗi thực sự (content_filter, reason lạ…) vẫn
  // throw như trước để agent-loop có cơ chế retry/circuit-breaker.
  if (!acc.sawFinishReason && output.stopReason === 'error') {
    eventStream.push({ type: 'done', reason: output.stopReason, message: output });
    eventStream.end();
    return;
  }

  if (output.stopReason === 'aborted') throw new Error('Request aborted');
  if (output.stopReason === 'error') throw new Error(output.errorMessage || 'Provider error');

  eventStream.push({ type: 'done', reason: output.stopReason, message: output });
  eventStream.end();
}

function pushStreamError(
  eventStream: AssistantMessageEventStream,
  output: any,
  options: OpenAICompatOptions,
  error: any,
): void {
  output.stopReason = options.signal?.aborted ? 'aborted' : 'error';
  const msg = error instanceof Error ? error.message : String(error);
  const raw = (error)?.error?.metadata?.raw;
  output.errorMessage = raw ? `${msg}\n${raw}` : msg;
  eventStream.push({ type: 'error', reason: output.stopReason, error: output });
  eventStream.end();
}

export async function stream(
  model: Model,
  context: Context,
  options: OpenAICompatOptions = {}
): Promise<AssistantMessageEventStream> {
  const eventStream = new AssistantMessageEventStream();
  const compat = resolveCompat(model);

  void (async () => {
    const output = createStreamOutput(model);

    try {
      const apiKey = resolveApiKeyOrThrow(model, options);
      let params = buildParams(model, context, options, compat);
      const modified = await options.onPayload?.(params, model);
      if (modified !== undefined) params = modified;

      const client = getClient(model, apiKey, options.headers);
      const responseStream = await client.chat.completions.create(params, { signal: options.signal }) as any;

      eventStream.push({ type: 'start', partial: output });

      const acc: ChunkAccumulator = {
        output,
        blocks: output.content,
        currentBlock: null,
        chunkUsage: null,
        sawFinishReason: false,
        toolCallBlocks: new Map(),
      };

      for await (const chunk of responseStream) {
        processChunk(eventStream, acc, chunk);
      }

      finalizeStream(eventStream, acc, model);
    } catch (error: any) {
      pushStreamError(eventStream, output, options, error);
    }
  })();

  return eventStream;
}

export async function complete(
  model: Model,
  context: Context,
  options: OpenAICompatOptions = {}
): Promise<any> {
  const resultStream = await stream(model, context, options);
  const result = await resultStream.result();
  const toolCalls = (result.content || [])
    .filter((block: any) => block?.type === 'toolCall')
    .map((block: any) => ({
      id: block.id,
      name: block.name,
      arguments: block.arguments ?? {},
    }));
  return {
    ...result,
    content: (result.content || [])
      .filter((block: any) => block?.type === 'text')
      .map((block: any) => block.text)
      .join(''),
    toolCalls,
  };
}