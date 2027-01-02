// SPDX-License-Identifier: Apache-2.0
/**
 * OpenAI-compatible request params builder (tách từ openai-compatible.ts —
 * Iteration 98, file-level max-lines). buildParams + các helper chuyển đổi
 * messages/tools/reasoning/routing.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type { Model, Context, StreamOptions, Message } from '../types.js';
import { sanitizeSurrogates } from '../utils/sanitize-unicode.js';
import { truncateContext, estimateContextTokens } from '../overflow.js';
import { transformMessages } from '../transform-messages.js';
import { CompatSettings } from '../compat-detection.js';
import { getThinkingBudgetField, mapEffortToTokens, getSessionAffinityFormat, getOpenRouterRouting } from '../compat-schema.js';
import { truncateHeadTail } from '../../utils/text-truncate.js';

const CLEAN_ID_MAX_LEN = 64;

export interface OpenAICompatOptions extends StreamOptions {
  toolChoice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
}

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

/**
 * Headroom giữ lại giữa ước lượng input và context window khi model entry
 * "sẹo" suýt làm số không ngân sách truncation. 1024 đủ nhỏ để không ảnh
 * hưởng các cửa sổ tổng hợp nhỏ trong test, đủ lớn để đảm bảo hội thoại sống sót.
 */
const TRUNCATION_HEADROOM_TOKENS = 1024;

/**
 * Bad-data guard: model entry khai max output >= cả context window
 * (nvidia/qwen4-35b-a3b ghi cả hai là 1048576) khiến truncateContext() tính
 * availableTokens = 0, ném sạch hội thoại và gửi messages: [] — provider
 * thật trả HTTP 400 "The 'messages' field cannot be empty" (đã probe trực
 * tiếp integrate.api.nvidia.com; max_tokens lớn thì được chấp nhận, rỗng
 * messages mới là nguyên nhân 400).
 *
 * Chỉ khi reservation ăn trọn cửa sổ, clamp nó về phần còn lại sau
 * ước lượng input + headroom (mirrors clampMaxTokensToContext của pi-ai).
 * Entry bình thường (reservation < window) trả về nguyên trạng.
 */
function clampReservationToWindow(model: Model, context: Context, requestedMaxTokens: number): number {
  if (requestedMaxTokens < model.contextWindow) return requestedMaxTokens;
  const inputTokens = estimateContextTokens(context);
  const room = model.contextWindow - inputTokens - TRUNCATION_HEADROOM_TOKENS;
  return Math.max(1, Math.min(requestedMaxTokens, room));
}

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

type TruncatedContext = ReturnType<typeof truncateContext>;

export function buildParams(
  model: Model,
  context: Context,
  options: OpenAICompatOptions,
  compat: Required<CompatSettings>
): any {
  const requestedMaxTokens = options.maxTokens ?? model.maxTokens;
  const maxTokensToUse = clampReservationToWindow(model, context, requestedMaxTokens);
  // Context window comes straight from the model. truncateContext() subtracts
  // reservedOutputTokens (= maxTokensToUse) so the response always fits.
  const adjustedCtx = truncateContext(context, model.contextWindow, maxTokensToUse);

  const messages = buildNormalizedMessages(adjustedCtx, model, compat);

  const params: any = { model: model.id, messages: [], stream: true };
  // Add max tokens param based on compat setting
  const maxTokensParam = compat.maxTokensParam || 'max_tokens';
  params[maxTokensParam] = maxTokensToUse;

  if (adjustedCtx.systemPrompt) {
    const role = model.reasoning && compat.supportsDeveloperRole ? 'developer' : 'system';
    params.messages.push({ role, content: sanitizeSurrogates(adjustedCtx.systemPrompt) });
  }

  appendConversationMessages(params, messages, model, compat);
  applyOpenRouterCacheControl(params, model);
  applyToolsParam(params, adjustedCtx, messages, compat);

  if (options.toolChoice) params.tool_choice = options.toolChoice;
  // typeof thay cho !== undefined: rule no-undefined của repo chặn identifier
  // `undefined` (xem precedent src/memory/retrieval.ts). Hành vi tương đương
  // với number | undefined.
  if (typeof options.temperature !== 'undefined') params.temperature = options.temperature;

  applyReasoningParam(params, model, options, compat);
  applySessionAffinity(params, model);
  applyOpenRouterRouting(params, model);

  if (compat.reportUsageInStream) params.stream_options = { include_usage: true };
  if (compat.supportsStore) params.store = false;

  return params;
}

/** Chuẩn hoá messages: transform → drop assistant rỗng → normalize content blocks. */
function buildNormalizedMessages(
  adjustedCtx: TruncatedContext,
  model: Model,
  compat: Required<CompatSettings>,
): Message[] {
  let messages = transformMessages(adjustedCtx.messages, model);
  messages = dropEmptyAssistantTurns(messages);
  return messages.map(msg => {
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
        const cleanId = block.id.split('|')[0].replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, CLEAN_ID_MAX_LEN);
        return { ...block, id: cleanId };
      }
      return block;
    });
    return { ...asst, content: newContent };
  });
}

/** Duyệt messages → push vào params.messages (user/assistant/toolResult + insert assistant giữa tool và user). */
function appendConversationMessages(
  params: any,
  messages: Message[],
  model: Model,
  compat: Required<CompatSettings>,
): void {
  let lastRole: string | null = null;
  for (const msg of messages) {
    if (compat.insertAssistantBetweenToolAndUser && lastRole === 'tool' && msg.role === 'user') {
      params.messages.push({ role: 'assistant', content: 'Processed tool results.' });
    }

    if (msg.role === 'user') {
      const blocks = buildUserContentBlocks(msg, model);
      if (blocks.length > 0) {
        params.messages.push({ role: 'user', content: blocks });
        lastRole = 'user';
      }
    } else if (msg.role === 'assistant') {
      const asstMsg = buildAssistantMessage(msg, compat);
      if (asstMsg) {
        params.messages.push(asstMsg);
        lastRole = 'assistant';
      }
    } else if (msg.role === 'toolResult') {
      params.messages.push(buildToolResultMessage(msg, compat));
      lastRole = 'tool';
    }
  }
}

function buildUserContentBlocks(msg: any, model: Model): any[] {
  return typeof msg.content === 'string'
    ? [{ type: 'text', text: sanitizeSurrogates(msg.content) }]
    : msg.content.map((b: any) => {
        if (b.type === 'text') return { type: 'text', text: sanitizeSurrogates(b.text) };
        if (b.type === 'image' && model.input.includes('image')) {
          return { type: 'image_url', image_url: { url: `data:${b.mimeType};base64,${b.data}` } };
        }
        return null;
      }).filter(Boolean);
}

function buildAssistantMessage(msg: any, compat: Required<CompatSettings>): any | null {
  const asst = msg as any;
  const asstMsg: any = { role: 'assistant' };

  // Chuẩn hoá content string → block text (xem chú thích ở buildNormalizedMessages).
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

  return asstMsg.content || asstMsg.tool_calls ? asstMsg : null;
}

function buildToolResultMessage(msg: any, compat: Required<CompatSettings>): any {
  const toolMsg: any = {
    role: 'tool',
    content: sanitizeSurrogates(truncateToolResultText(
      msg.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n') || '(see image)'
    )),
    tool_call_id: msg.toolCallId,
  };
  if (compat.needToolResultName && msg.toolName) toolMsg.name = msg.toolName;
  return toolMsg;
}

/** OpenRouter cache control: đánh dấu ephemeral lên message user/assistant cuối. */
function applyOpenRouterCacheControl(params: any, model: Model): void {
  if ((model.provider as any) !== 'openrouter' || !model.id.startsWith('anthropic/')) return;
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

function applyToolsParam(
  params: any,
  adjustedCtx: TruncatedContext,
  messages: Message[],
  compat: Required<CompatSettings>,
): void {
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
}

function applyReasoningParam(
  params: any,
  model: Model,
  options: OpenAICompatOptions,
  compat: Required<CompatSettings>,
): void {
  if (!model.reasoning || !options.reasoningEffort || !compat.supportsReasoningEffort) return;
  if (compat.thinkingFormat === 'zai' || compat.thinkingFormat === 'qwen') {
    params.enable_thinking = true;
  } else if (compat.thinkingFormat === 'openrouter') {
    params.reasoning = { effort: options.reasoningEffort };
  } else {
    const field = getThinkingBudgetField(model);
    params[field] = mapEffortToTokens(options.reasoningEffort, model);
  }
}

function applySessionAffinity(params: any, model: Model): void {
  // Session affinity header
  const affinityFormat = getSessionAffinityFormat(model);
  const isNvidia = model.provider === 'nvidia' || model.baseUrl?.includes('api.nvidia.com');
  if (affinityFormat === 'openai-nosession' || isNvidia) return;
  const headerName = affinityFormat === 'openrouter' ? 'openrouter-session-id' : 'openai-session-id';
  params.headers = params.headers || {};
  params.headers[headerName] = 'auto';
}

function applyOpenRouterRouting(params: any, model: Model): void {
  // OpenRouter routing
  const routing = getOpenRouterRouting(model);
  if (!routing || model.provider !== 'openrouter') return;
  params.headers = params.headers || {};
  for (const [key, value] of Object.entries(routing)) {
    if (typeof value !== 'undefined') {
      params.headers[`x-openrouter-${key.replace(/_/g, '-')}`] = typeof value === 'string' ? value : JSON.stringify(value);
    }
  }
}

