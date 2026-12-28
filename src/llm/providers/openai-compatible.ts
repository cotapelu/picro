import OpenAI from 'openai';
import type { Model, Context, StreamOptions, Message, Usage } from '../types.js';
import { parseStreamingJson } from '../utils/json-parse.js';
import { sanitizeSurrogates } from '../utils/sanitize-unicode.js';
import { AssistantMessageEventStream } from '../event-stream.js';
import { getApiKey, getRequiredEnvVars } from '../env-api-keys.js';
import { truncateContext } from '../overflow.js';
import { transformMessages } from '../transform-messages.js';
import { detectCompat, mergeCompat, CompatSettings } from '../compat-detection.js';
import { apiRegistry } from '../api-registry.js';
import { calculateCost } from '../models.js';
import { getThinkingBudgetField, mapEffortToTokens, getSessionAffinityFormat, getOpenRouterRouting } from '../compat-schema.js';
import { truncateHeadTail } from '../../utils/text-truncate.js';

interface OpenAICompatOptions extends StreamOptions {
  toolChoice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
}

/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, @typescript-eslint/no-explicit-any */

/**
 * Hard cap on a single tool result's text before it goes into the LLM request.
 * A recursive `ls` (or a `cat` of a huge file) can emit megabytes of text in one
 * tool result; sent verbatim it inflates the request past the provider's limit
 * and the whole call fails with HTTP 400 ("no body"). Keep the head + tail so the
 * model still sees the beginning (usually the answer) and knows it was cut.
 *
 * Why 30k: this value is the contract shared by the two estimators that decide
 * when to compact — ContextBuilder.serializeTurn (context-manager.ts) and
 * compaction.estimateTokens (compaction.ts) both cap a single tool turn at the
 * same 30k chars. Provider-side truncation, last-request estimate and compaction
 * threshold must agree, otherwise the context-usage footer reads one number and
 * the compaction trigger fires on another. Changing this constant requires
 * changing all three (plus their tests).
 */
const MAX_TOOL_RESULT_CHARS = 30000;

function truncateToolResultText(text: string, maxChars: number = MAX_TOOL_RESULT_CHARS): string {
  return truncateHeadTail(text, maxChars).text;
}

/**
 * Drop assistant turns that carry no usable content (no text, no thinking, no
 * toolCall). Providers such as nvidia/nemotron reject the whole request with
 * HTTP 400 when it contains one, and it reaches here whenever a streaming
 * round errored out before any block arrived.
 */
function dropEmptyAssistantTurns(messages: Message[]): Message[] {
  return messages.filter((msg: any) => {
    if (msg.role !== 'assistant') return true;
    const content = msg.content;
    if (typeof content === 'string') return content.trim().length > 0;
    if (Array.isArray(content)) {
      return content.some((block: any) =>
        block?.type === 'text'
        || block?.type === 'toolCall'
        || block?.type === 'thinking'
      );
    }
    return false;
  });
}

function resolveCompat(model: Model): Required<CompatSettings> {
  const detected = detectCompat(model.provider, model.baseUrl, model.id);
  return model.compat ? mergeCompat(detected, model.compat as Partial<CompatSettings>) : detected;
}

function getClient(model: Model, apiKey: string, headers?: Record<string, string>): OpenAI {
  return apiRegistry.getOrCreate(model, apiKey, headers);
}

export function buildParams(
  model: Model,
  context: Context,
  options: OpenAICompatOptions,
  compat: Required<CompatSettings>
): any {
  const maxTokensToUse = options.maxTokens ?? model.maxTokens;
  // Context window comes straight from the model. truncateContext() subtracts
  // reservedOutputTokens (= maxTokensToUse) so the response always fits.
  const adjustedCtx = truncateContext(context, model.contextWindow, maxTokensToUse);

  let messages = transformMessages(adjustedCtx.messages, model);
  messages = dropEmptyAssistantTurns(messages);
  messages = messages.map(msg => {
    if (msg.role !== 'assistant') return msg;
    const asst = msg as any;
    // Content dạng string (round stream lỗi để lại, hoặc provider trả string)
    // phải chuẩn hoá thành block text — nếu không .map() throw TypeError.
    const blocks = typeof asst.content === 'string'
      ? [{ type: 'text', text: asst.content }]
      : (asst.content ?? []);
    const newContent = blocks.map((block: any) => {
      if (block.type === 'thinking' && compat.requiresThinkingAsText) {
        return { type: 'text', text: block.thinking };
      }
      if (block.type === 'toolCall' && block.id.includes('|')) {
        const cleanId = block.id.split('|')[0].replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64); // eslint-disable-line no-magic-numbers
        return { ...block, id: cleanId };
      }
      return block;
    });
    return { ...asst, content: newContent };
  });

  const params: any = { model: model.id, messages: [], stream: true };
  // Add max tokens param based on compat setting
  const maxTokensParam = compat.maxTokensParam || 'max_tokens';
  params[maxTokensParam] = maxTokensToUse;

  if (adjustedCtx.systemPrompt) {
    const role = model.reasoning && compat.supportsDeveloperRole ? 'developer' : 'system';
    params.messages.push({ role, content: sanitizeSurrogates(adjustedCtx.systemPrompt) });
  }

  let lastRole: string | null = null;
  for (const msg of messages) {
    if (compat.insertAssistantBetweenToolAndUser && lastRole === 'tool' && msg.role === 'user') {
      params.messages.push({ role: 'assistant', content: 'Processed tool results.' });
    }

    if (msg.role === 'user') {
      const blocks = typeof msg.content === 'string'
        ? [{ type: 'text', text: sanitizeSurrogates(msg.content) }]
        : msg.content.map((b: any) => {
            if (b.type === 'text') return { type: 'text', text: sanitizeSurrogates(b.text) };
            if (b.type === 'image' && model.input.includes('image')) {
              return { type: 'image_url', image_url: { url: `data:${b.mimeType};base64,${b.data}` } };
            }
            return null;
          }).filter(Boolean);

      if (blocks.length > 0) {
        params.messages.push({ role: 'user', content: blocks });
        lastRole = 'user';
      }
    } else if (msg.role === 'assistant') {
      const asst = msg as any;
      const asstMsg: any = { role: 'assistant' };

      // Chuẩn hoá content string → block text (xem chú thích ở messages.map).
      const asstBlocks = typeof asst.content === 'string'
        ? [{ type: 'text', text: asst.content }]
        : (asst.content ?? []);

      const textBlocks = asstBlocks.filter((b: any) => b.type === 'text');
      if (textBlocks.length > 0) asstMsg.content = textBlocks.map((b: any) => sanitizeSurrogates(b.text)).join('');

      const thinkingBlocks = asstBlocks.filter((b: any) => b.type === 'thinking');
      if (thinkingBlocks.length > 0 && compat.requiresThinkingAsText) {
        const text = thinkingBlocks.map((b: any) => b.thinking).join('\n');
        asstMsg.content = asstMsg.content
          ? [{ type: 'text', text }, { type: 'text', text: asstMsg.content }]
          : [{ type: 'text', text }];
      }

      const toolCalls = asstBlocks.filter((b: any) => b.type === 'toolCall');
      if (toolCalls.length > 0) {
        asstMsg.tool_calls = toolCalls.map((tc: any) => {
          const args =
            typeof tc.arguments === 'string'
              ? tc.arguments
              : JSON.stringify(tc.arguments);
          return {
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: args },
          };
        });
      }

      if (asstMsg.content || asstMsg.tool_calls) {
        params.messages.push(asstMsg);
        lastRole = 'assistant';
      }
    } else if (msg.role === 'toolResult') {
      const toolMsg: any = {
        role: 'tool',
        content: sanitizeSurrogates(truncateToolResultText(
          msg.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n') || '(see image)'
        )),
        tool_call_id: msg.toolCallId,
      };
      if (compat.needToolResultName && msg.toolName) toolMsg.name = msg.toolName;
      params.messages.push(toolMsg);
      lastRole = 'tool';
    }
  }

  // OpenRouter cache control
  if ((model.provider as any) === 'openrouter' && model.id.startsWith('anthropic/')) {
    for (let i = params.messages.length - 1; i >= 0; i--) {
      const msg = params.messages[i];
      if (msg.role === 'user' || msg.role === 'assistant') {
        if (typeof msg.content === 'string') {
          msg.content = [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }];
        } else if (Array.isArray(msg.content)) {
          const textPart = msg.content.find((p: any) => p.type === 'text');
          if (textPart) textPart.cache_control = { type: 'ephemeral' };
        }
        break;
      }
    }
  }

  if (adjustedCtx.tools?.length) {
    params.tools = adjustedCtx.tools.map((tool: any) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description || '',
        parameters: tool.parameters ?? {},
        ...(compat.strictModeAvailable ? { strict: false } : {}),
      },
    }));
  } else if (messages.some((msg: any) =>
    msg.role === 'toolResult' ||
    (msg.role === 'assistant' && msg.content.some((b: any) => b.type === 'toolCall'))
  )) {
    params.tools = [];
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

  // Session affinity header
  const affinityFormat = getSessionAffinityFormat(model);
  const isNvidia = model.provider === 'nvidia' || model.baseUrl?.includes('api.nvidia.com');
  if (affinityFormat !== 'openai-nosession' && !isNvidia) {
    const headerName = affinityFormat === 'openrouter' ? 'openrouter-session-id' : 'openai-session-id';
    params.headers = params.headers || {};
    params.headers[headerName] = 'auto';
  }

  // OpenRouter routing
  const routing = getOpenRouterRouting(model);
  if (routing && model.provider === 'openrouter') {
    params.headers = params.headers || {};
    for (const [key, value] of Object.entries(routing)) {
      if (value !== undefined) {
        params.headers[`x-openrouter-${key.replace(/_/g, '-')}`] = typeof value === 'string' ? value : JSON.stringify(value);
      }
    }
  }

  if (compat.reportUsageInStream) params.stream_options = { include_usage: true };
  if (compat.supportsStore) params.store = false;

  return params;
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

export async function stream(
  model: Model,
  context: Context,
  options: OpenAICompatOptions = {}
): Promise<AssistantMessageEventStream> {
  const eventStream = new AssistantMessageEventStream();
  const compat = resolveCompat(model);

  void (async () => {
    const output: any = {
      role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop' as const, timestamp: Date.now(),
    };

    try {
      const apiKey = options.apiKey || getApiKey(model.provider) || '';
      if (!apiKey) {
        // F-03 fix: báo lỗi kèm chỉ dẫn cụ thể thay vì thông báo mù.
        const envVars = getRequiredEnvVars(model.provider);
        const hint = envVars.length > 0
          ? `set ${envVars.join(' or ')}`
          : `set ${model.provider.toUpperCase()}_API_KEY`;
        throw new Error(
          `No API key for provider "${model.provider}" — ${hint}, ` +
          `or save the key to ~/.picro/agent/auth.json, or pass --api-key`,
        );
      }

      let params = buildParams(model, context, options, compat);
      const modified = await options.onPayload?.(params, model);
      if (modified !== undefined) params = modified;

      const client = getClient(model, apiKey, options.headers);
      const responseStream = await client.chat.completions.create(params, { signal: options.signal }) as any;

      eventStream.push({ type: 'start', partial: output });

      let currentBlock: any = null;
      const blocks = output.content;
      let chunkUsage: any = null;
      let sawFinishReason = false;

      for await (const chunk of responseStream) {
        if (!chunk) continue;

        output.responseId ||= chunk.id;
        if (chunk.usage) chunkUsage = chunk.usage;
        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
        if (choice?.usage) chunkUsage = choice.usage;
        if (!choice) continue;

        if (choice.finish_reason) {
          sawFinishReason = true;
          const res = mapFinishReason(choice.finish_reason);
          output.stopReason = res.reason;
          if (res.message) output.errorMessage = res.message;
        }

        const delta = choice.delta;
        if (!delta) continue;

        // Text delta
        if (delta.content) {
          if (!currentBlock || currentBlock.type !== 'text') {
            if (currentBlock) {
              const endType = currentBlock.type === 'text' ? 'text_end' : 'thinking_end';
              eventStream.push({ type: endType, contentIndex: blocks.length - 1, content: currentBlock.text || currentBlock.thinking, partial: output });
            }
            currentBlock = { type: 'text', text: '' };
            blocks.push(currentBlock);
            eventStream.push({ type: 'text_start', contentIndex: blocks.length - 1, partial: output });
          }
          currentBlock.text += delta.content;
          eventStream.push({ type: 'text_delta', contentIndex: blocks.length - 1, delta: delta.content, partial: output });
        }

        // Reasoning delta
        const reasoningKey = ['reasoning_content', 'reasoning', 'reasoning_text'].find(k => (delta)[k]);
        if (reasoningKey) {
          if (!currentBlock || currentBlock.type !== 'thinking') {
            if (currentBlock) {
              const endType = currentBlock.type === 'text' ? 'text_end' : 'thinking_end';
              eventStream.push({ type: endType, contentIndex: blocks.length - 1, content: currentBlock.text || currentBlock.thinking, partial: output });
            }
            currentBlock = { type: 'thinking', thinking: '', source: reasoningKey };
            blocks.push(currentBlock);
            eventStream.push({ type: 'thinking_start', contentIndex: blocks.length - 1, partial: output });
          }
          currentBlock.thinking += (delta)[reasoningKey];
          eventStream.push({ type: 'thinking_delta', contentIndex: blocks.length - 1, delta: (delta)[reasoningKey], partial: output });
        }

        // Tool call delta
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            if (tc.id) {
              if (currentBlock) {
                const endType = currentBlock.type === 'text' ? 'text_end' : 'thinking_end';
                eventStream.push({ type: endType, contentIndex: blocks.length - 1, content: currentBlock.text || currentBlock.thinking, partial: output });
              }
              currentBlock = { type: 'toolCall', id: tc.id, name: tc.function?.name || '', arguments: {}, partialArgs: '' };
              blocks.push(currentBlock);
              eventStream.push({ type: 'toolcall_start', contentIndex: blocks.length - 1, partial: output });
            }
            if (currentBlock?.type === 'toolCall' && tc.function?.arguments) {
              currentBlock.partialArgs += tc.function.arguments;
              currentBlock.arguments = parseStreamingJson(currentBlock.partialArgs);
              eventStream.push({ type: 'toolcall_delta', contentIndex: blocks.length - 1, delta: tc.function.arguments, partial: output });
            }
          }
        }
      }

      // Finalize block
      if (currentBlock) {
        const endType = currentBlock.type === 'text' ? 'text_end' : currentBlock.type === 'thinking' ? 'thinking_end' : 'toolcall_end';
        const content = currentBlock.text || currentBlock.thinking;
        eventStream.push({ type: endType, contentIndex: blocks.length - 1, content, toolCall: currentBlock.type === 'toolCall' ? currentBlock : undefined, partial: output });
      }

      if (chunkUsage) output.usage = calcUsage(chunkUsage, model);

      // Nếu provider đóng stream mà KHÔNG bao giờ gửi finish_reason, phản hồi
      // chưa hoàn tất — KHÔNG được coi là 'stop' (dẫn đến agent về ready sớm
      // với văn bản bị cắt giữa chừng). Đánh dấu lỗi để agent-loop có thể
      // xử lý retry/tiếp tục thay vì im lặng trả về câu trả lời chưa xong.
      if (!sawFinishReason && output.stopReason === 'stop') {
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
      // chưa hoàn tất — KHÔNG được coi là 'stop' (dẫn đến agent về ready sớm
      // với văn bản bị cắt giữa chừng). Không throw: để agent-loop xử lý
      // (streamCutEarly trong _processTurnWithoutTools) thay vì kết thúc ngay
      // lập tức → agent không bị "khựng" khi provider đóng stream sớm mà không
      // gửi finish_reason. Các lỗi thực sự (content_filter, reason lạ…) vẫn
      // throw như trước để agent-loop có cơ chế retry/circuit-breaker.
      if (!sawFinishReason && output.stopReason === 'error') {
        eventStream.push({ type: 'done', reason: output.stopReason, message: output });
        eventStream.end();
        return;
      }

      if (output.stopReason === 'aborted') throw new Error('Request aborted');
      if (output.stopReason === 'error') throw new Error(output.errorMessage || 'Provider error');

      eventStream.push({ type: 'done', reason: output.stopReason, message: output });
      eventStream.end();
    } catch (error: any) {
      output.stopReason = options.signal?.aborted ? 'aborted' : 'error';
      const msg = error instanceof Error ? error.message : String(error);
      const raw = (error)?.error?.metadata?.raw;
      output.errorMessage = raw ? `${msg}\n${raw}` : msg;
      eventStream.push({ type: 'error', reason: output.stopReason, error: output });
      eventStream.end();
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