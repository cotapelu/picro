// SPDX-License-Identifier: Apache-2.0
/**
 * Branch coverage tests for OpenAI-compatible provider buildParams function.
 * Covers system message role selection, system prompt omission, max tokens param variation,
 * thinking-to-text transformation when requiresThinkingAsText, toolCall ID cleaning,
 * and tools/tool_choice passthrough.
 *
 * Extended with the still-uncovered branches of the module: empty/odd assistant-turn
 * filtering, toolCall argument shapes, toolResult placeholders, OpenRouter cache-control
 * edge cases, tool-definition defaults, session-affinity/OpenRouter routing headers,
 * finish-reason mapping and the whole streaming event machine (reasoning blocks,
 * tool-call delta continuation, usage accounting, error/abort handling, compat merge).
 */

import { vi, describe, it, expect } from 'vitest';

// Mock dependencies before importing buildParams
vi.mock('../overflow.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../overflow.js')>();
  return {
    ...actual,
    truncateContext: vi.fn().mockImplementation(ctx => ctx),
  };
});
vi.mock('../transform-messages.js', () => ({
  transformMessages: vi.fn().mockImplementation((msgs, _model) => msgs),
}));
vi.mock('../utils/sanitize-unicode.js', () => ({
  sanitizeSurrogates: vi.fn().mockImplementation(s => s),
}));
// stream()/complete() collaborators: compat detection, API key lookup, client registry.
vi.mock('../compat-detection.js', () => ({
  detectCompat: vi.fn().mockReturnValue({
    supportsDeveloperRole: false,
    requiresThinkingAsText: false,
    insertAssistantBetweenToolAndUser: false,
    strictModeAvailable: false,
    needToolResultName: false,
    supportsReasoningEffort: false,
    thinkingFormat: 'default',
    reportUsageInStream: false,
    supportsStore: false,
    maxTokensParam: 'max_tokens',
  }),
  mergeCompat: vi.fn().mockImplementation((detected: any, overrides: any) => ({ ...detected, ...overrides })),
}));
vi.mock('../env-api-keys.js', () => ({
  getApiKey: vi.fn().mockReturnValue('test-api-key'),
}));
vi.mock('../api-registry.js', () => ({
  apiRegistry: { getOrCreate: vi.fn() },
}));
// F-23: wrap parseStreamingJson bằng spy delegating tới implementation thật —
// cho phép đếm số lần re-parse arguments trong test checkpoint-parse bên dưới.
// Hành vi các test khác không đổi (mock gọi original).
vi.mock('../utils/json-parse.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/json-parse.js')>();
  return { ...actual, parseStreamingJson: vi.fn(actual.parseStreamingJson) };
});

import { buildParams, stream, complete } from './openai-compatible.js';
import { apiRegistry } from '../api-registry.js';
import { parseStreamingJson } from '../utils/json-parse.js';
import type { Model, Context, StreamOptions } from '../../llm/types.js';

// Helper to create a default model
function defaultModel(overrides: Partial<Model> = {}): Model {
  return {
    id: 'gpt-4',
    provider: 'openai',
    contextWindow: 8192,
    maxTokens: 4096,
    reasoning: false,
    baseUrl: undefined,
    compat: undefined,
    ...overrides,
  };
}

// Helper to create a default context
function defaultContext(overrides: Partial<Context> = {}): Context {
  return {
    messages: [],
    systemPrompt: 'System prompt',
    tools: [],
    ...overrides,
  };
}

// Helper to create default options
function defaultOptions(overrides: Partial<StreamOptions> = {}): StreamOptions {
  return {
    maxTokens: 1000,
    temperature: 1,
    topP: 1,
    stop: [],
    presencePenalty: 0,
    frequencyPenalty: 0,
    logitBias: undefined,
    user: undefined,
    ...overrides,
  };
}

// Helper to create required CompatSettings
function defaultCompat(overrides: any = {}): any {
  return {
    requiresThinkingAsText: false,
    supportsDeveloperRole: false,
    maxTokensParam: 'max_tokens',
    ...overrides,
  };
}

describe('buildParams branch coverage', () => {
  it('includes system message with role system when no reasoning', () => {
    const model = defaultModel();
    const ctx = defaultContext({ messages: [] });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    expect(params.messages.some((m: any) => m.role === 'system')).toBe(true);
    expect(params.messages[0].content).toContain('System prompt');
  });

  it('uses developer role when reasoning and supportsDeveloperRole true', () => {
    const model = defaultModel({ reasoning: true });
    const ctx = defaultContext();
    const compat = defaultCompat({ supportsDeveloperRole: true });
    const params = buildParams(model, ctx, defaultOptions(), compat);
    expect(params.messages[0].role).toBe('developer');
  });

  it('uses system role when reasoning but supportsDeveloperRole false', () => {
    const model = defaultModel({ reasoning: true });
    const ctx = defaultContext();
    const compat = defaultCompat({ supportsDeveloperRole: false });
    const params = buildParams(model, ctx, defaultOptions(), compat);
    expect(params.messages[0].role).toBe('system');
  });

  it('omits system message when systemPrompt empty', () => {
    const model = defaultModel();
    const ctx = defaultContext({ systemPrompt: '' });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    const hasSystem = params.messages.some((m: any) => m.role === 'system' || m.role === 'developer');
    expect(hasSystem).toBe(false);
  });

  it('sets max tokens param according to compat.maxTokensParam', () => {
    const model = defaultModel();
    const ctx = defaultContext();
    const options = defaultOptions({ maxTokens: 500 });
    const params = buildParams(model, ctx, options, defaultCompat());
    expect(params.max_tokens).toBe(500);
  });

  it('uses alternative max tokens param name for certain providers', () => {
    const model = defaultModel();
    const ctx = defaultContext();
    const options = defaultOptions({ maxTokens: 500 });
    const compat = defaultCompat({ maxTokensParam: 'max_output_tokens' });
    const params = buildParams(model, ctx, options, compat);
    expect(params.max_output_tokens).toBe(500);
  });

  it('keeps messages for a degenerate model entry (maxTokens == contextWindow)', () => {
    // Regression: nvidia/qwen4-35b-a3b khai maxTokens == contextWindow ==
    // 1048576; code cũ tính availableTokens = 0 và gửi messages: [] →
    // provider thật trả HTTP 400 "The 'messages' field cannot be empty".
    const model = defaultModel({ contextWindow: 1048576, maxTokens: 1048576 });
    const ctx = defaultContext({ messages: [{ role: 'user', content: 'hi' } as any] });
    // options không set maxTokens → buildParams dùng model.maxTokens (đúng
    // như runtime thật của picro khi gọi NVIDIA).
    const params = buildParams(model, ctx, defaultOptions({ maxTokens: undefined }), defaultCompat());
    expect(params.messages.some((m: any) => m.role === 'user')).toBe(true);
    expect(params.messages.some((m: any) => m.role === 'system' || m.role === 'developer')).toBe(true);
    // Reservation được clamp xuống dưới cửa sổ để chừa chỗ cho input.
    expect(params.max_tokens).toBeLessThan(1048576);
    expect(params.max_tokens).toBeGreaterThan(0);
  });

  it('leaves normal model entries untouched (reservation < window)', () => {
    const model = defaultModel(); // contextWindow 8192, maxTokens 4096
    const ctx = defaultContext();
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    expect(params.max_tokens).toBe(1000);
  });

  it('transforms thinking block to text when requiresThinkingAsText true', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'I am thinking' },
            { type: 'text', text: 'Hello' },
          ] as any as any,
        } as any,
      ],
    });
    const compat = defaultCompat({ requiresThinkingAsText: true });
    const params = buildParams(model, ctx, defaultOptions(), compat);
    const asstMsg = params.messages.find((m: any) => m.role === 'assistant');
    // Final content is a string concatenating thinking and text (no separator)
    expect(typeof asstMsg?.content).toBe('string');
    expect(asstMsg?.content).toBe('I am thinkingHello');
  });

  it('keeps thinking block when requiresThinkingAsText false', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'I am thinking' },
            { type: 'text', text: 'Hello' },
          ] as any as any,
        } as any,
      ],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    const asstMsg = params.messages.find((m: any) => m.role === 'assistant');
    // When requiresThinkingAsText false, thinking block is dropped; content becomes the text block's text
    expect(asstMsg?.content).toBe('Hello');
  });

  it('cleans toolCall ID containing pipe and special characters', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [
        {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: 'abc|123-xyz@456',
              name: 'test',
              arguments: {},
            } as any,
          ] as any as any,
        } as any,
      ],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    const asstMsg = params.messages.find((m: any) => m.role === 'assistant');
    // Tool calls are placed in tool_calls array, not in content
    expect(asstMsg?.tool_calls).toHaveLength(1);
    expect(asstMsg.tool_calls[0].id).toBe('abc');
  });

  it('passes through tools and tool_choice', () => {
    const model = defaultModel();
    const tools = [{ name: 'read', description: 'read file', parameters: {} }];
    const ctx = defaultContext({ tools });
    const options = defaultOptions({ toolChoice: { type: 'function', function: { name: 'read' } } });
    const params = buildParams(model, ctx, options, defaultCompat());
    expect(params.tools).toHaveLength(1);
    expect(params.tools[0]).toEqual({ type: 'function', function: tools[0] });
    expect(params.tool_choice).toEqual({ type: 'function', function: { name: 'read' } });
  });

  describe('image handling in user messages', () => {
    it('keeps image block when model supports images', () => {
      const model = defaultModel({ input: ['text', 'image'] });
      const ctx = defaultContext({
        messages: [{ role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'abc' }] as any } as any as any],
      });
      const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
      const userMsg = params.messages.find((m: any) => m.role === 'user');
      expect(userMsg?.content[0].type).toBe('image_url');
      expect(userMsg?.content[0].image_url.url).toBe('data:image/png;base64,abc');
    });

    it('filters out image block when model lacks image support', () => {
      const model = defaultModel({ input: ['text'] });
      const ctx = defaultContext({
        messages: [{ role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'abc' }] as any } as any as any],
      });
      const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
      const userMsg = params.messages.find((m: any) => m.role === 'user');
      // image block filtered, content array empty -> message not added (since length check)
      expect(userMsg).toBeUndefined();
    });
  });

  describe('insertAssistantBetweenToolAndUser', () => {
    it('inserts assistant message when toolResult followed by user', () => {
      const model = defaultModel();
      const ctx = defaultContext({
        systemPrompt: '', // no system message to simplify
        messages: [
          { role: 'toolResult', content: [{ type: 'text', text: 'result' }] as any as any, toolCallId: 'c1' },
          { role: 'user', content: [{ type: 'text', text: 'next' }] as any } as any as any,
        ],
      });
      const compat = defaultCompat({ insertAssistantBetweenToolAndUser: true });
      const params = buildParams(model, ctx, defaultOptions(), compat);
      // Expect three messages: tool, assistant placeholder, user (note: provider expects 'tool' role instead of toolResult)
      const roles = params.messages.map((m: any) => m.role);
      expect(roles).toEqual(['tool', 'assistant', 'user']);
      const asstMsg = params.messages[1];
      expect(asstMsg.content).toBe('Processed tool results.');
    });
  });

  describe('tools parameter handling', () => {
    it('sets params.tools = [] when no tools provided but tool calls present in history', () => {
      const model = defaultModel();
      const ctx = defaultContext({
        messages: [{
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { cmd: 'ls' } }] as any as any,
        }],
      });
      const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
      expect(params.tools).toEqual([]);
    });

    it('leaves params.tools undefined when no tools and no tool calls', () => {
      const model = defaultModel();
      const ctx = defaultContext({ messages: [{ role: 'user', content: 'hi' } as any] });
      const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
      expect(params.tools).toBeUndefined();
    });
  });

  describe('reasoningEffort handling', () => {
    const modelWithReasoning = defaultModel({ reasoning: true });
    const optionsWithEffort = defaultOptions({ reasoningEffort: 'medium' });

    it('enables thinking when thinkingFormat is zai', () => {
      const compat = defaultCompat({ supportsReasoningEffort: true, thinkingFormat: 'zai' });
      const params = buildParams(modelWithReasoning, defaultContext(), optionsWithEffort, compat);
      expect(params.enable_thinking).toBe(true);
    });

    it('enables thinking when thinkingFormat is qwen', () => {
      const compat = defaultCompat({ supportsReasoningEffort: true, thinkingFormat: 'qwen' });
      const params = buildParams(modelWithReasoning, defaultContext(), optionsWithEffort, compat);
      expect(params.enable_thinking).toBe(true);
    });

    it('sets reasoning object when thinkingFormat is openrouter', () => {
      const compat = defaultCompat({ supportsReasoningEffort: true, thinkingFormat: 'openrouter' });
      const params = buildParams(modelWithReasoning, defaultContext(), optionsWithEffort, compat);
      expect(params.reasoning).toEqual({ effort: 'medium' });
    });

    it('sets thinking_budget_tokens when thinkingFormat other', () => {
      const compat = defaultCompat({ supportsReasoningEffort: true, thinkingFormat: 'anthropic' });
      const params = buildParams(modelWithReasoning, defaultContext(), optionsWithEffort, compat);
      // Budget derives from the model's own maxTokens (4096):
      // effort "medium" = 20% share → floor(4096 * 0.2) = 819.
      expect(params.thinking_budget_tokens).toBe(819);
    });

    it('does not set any reasoning params when reasoning false', () => {
      const model = defaultModel({ reasoning: false });
      const compat = defaultCompat({ supportsReasoningEffort: true, thinkingFormat: 'openrouter' });
      const params = buildParams(model, defaultContext(), optionsWithEffort, compat);
      expect(params.enable_thinking).toBeUndefined();
      expect(params.reasoning).toBeUndefined();
      expect(params.reasoning_effort).toBeUndefined();
    });
  });

  describe('usage streaming and store flags', () => {
    it('sets stream_options when reportUsageInStream true', () => {
      const compat = defaultCompat({ reportUsageInStream: true });
      const params = buildParams(defaultModel(), defaultContext(), defaultOptions(), compat);
      expect(params.stream_options).toEqual({ include_usage: true });
    });

    it('sets store false when supportsStore true', () => {
      const compat = defaultCompat({ supportsStore: true });
      const params = buildParams(defaultModel(), defaultContext(), defaultOptions(), compat);
      expect(params.store).toBe(false);
    });
  });

  describe('insertAssistantBetweenToolAndUser disabled', () => {
    it('does not insert assistant when flag false', () => {
      const model = defaultModel();
      const ctx = defaultContext({
        systemPrompt: '',
        messages: [
          { role: 'toolResult', content: [{ type: 'text', text: 'result' }] as any as any, toolCallId: 'c1' },
          { role: 'user', content: [{ type: 'text', text: 'next' }] as any } as any as any,
        ],
      });
      const compat = defaultCompat({ insertAssistantBetweenToolAndUser: false });
      const params = buildParams(model, ctx, defaultOptions(), compat);
      const roles = params.messages.map((m: any) => m.role);
      expect(roles).toEqual(['tool', 'user']);
    });
  });

  describe('reportUsageInStream false', () => {
    it('does not set stream_options when disabled', () => {
      const compat = defaultCompat({ reportUsageInStream: false });
      const params = buildParams(defaultModel(), defaultContext(), defaultOptions(), compat);
      expect(params.stream_options).toBeUndefined();
    });
  });

  describe('supportsStore false', () => {
    it('does not set store flag when disabled', () => {
      const compat = defaultCompat({ supportsStore: false });
      const params = buildParams(defaultModel(), defaultContext(), defaultOptions(), compat);
      expect(params.store).toBeUndefined();
    });
  });

  describe('reasoningEffort conditions', () => {
    it('does not set reasoning params when model.reasoning false even if reasoningEffort provided', () => {
      const model = defaultModel({ reasoning: false });
      const options = defaultOptions({ reasoningEffort: 'medium' });
      const compat = defaultCompat({ supportsReasoningEffort: true, thinkingFormat: 'zai' });
      const params = buildParams(model, defaultContext(), options, compat);
      expect(params.enable_thinking).toBeUndefined();
      expect(params.reasoning).toBeUndefined();
      expect(params.reasoning_effort).toBeUndefined();
    });

    it('does not set reasoning params when reasoningEffort not provided', () => {
      const model = defaultModel({ reasoning: true });
      const options = defaultOptions({ reasoningEffort: undefined });
      const compat = defaultCompat({ supportsReasoningEffort: true, thinkingFormat: 'zai' });
      const params = buildParams(model, defaultContext(), options, compat);
      expect(params.enable_thinking).toBeUndefined();
      expect(params.reasoning).toBeUndefined();
      expect(params.reasoning_effort).toBeUndefined();
    });

    it('does not set reasoning params when compat.supportsReasoningEffort false', () => {
      const model = defaultModel({ reasoning: true });
      const options = defaultOptions({ reasoningEffort: 'medium' });
      const compat = defaultCompat({ supportsReasoningEffort: false, thinkingFormat: 'zai' });
      const params = buildParams(model, defaultContext(), options, compat);
      expect(params.enable_thinking).toBeUndefined();
      expect(params.reasoning).toBeUndefined();
      expect(params.reasoning_effort).toBeUndefined();
    });
  });

  describe('toolChoice absent', () => {
    it('does not set tool_choice when option omitted', () => {
      const model = defaultModel();
      const ctx = defaultContext();
      const options = defaultOptions(); // no toolChoice
      const params = buildParams(model, ctx, options, defaultCompat());
      expect(params.tool_choice).toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------
// Shared helpers for the streaming tests below.
// ---------------------------------------------------------------------------

function streamModel(overrides: Partial<Model> = {}): Model {
  return {
    id: 'gpt-4',
    name: 'GPT-4',
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 4096,
    ...overrides,
  } as Model;
}

function streamContext(overrides: Partial<Context> = {}): Context {
  return {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] as any } as any as any],
    systemPrompt: 'You are a helpful assistant',
    tools: [],
    ...overrides,
  } as Context;
}

/** Registers a mock client whose stream yields the given SSE chunks. */
function sseClient(chunks: any[]) {
  const create = vi.fn().mockReturnValue({
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  });
  vi.mocked(apiRegistry.getOrCreate).mockReturnValue({ chat: { completions: { create } } } as any);
  return create;
}

/** Registers a mock client whose request fails with the given error. */
function failingClient(error: any) {
  const create = vi.fn().mockRejectedValue(error);
  vi.mocked(apiRegistry.getOrCreate).mockReturnValue({ chat: { completions: { create } } } as any);
  return create;
}

async function drain(streamResult: any): Promise<any[]> {
  const events: any[] = [];
  for await (const event of streamResult) events.push(event);
  return events;
}

function eventTypes(events: any[]): string[] {
  return events.map((e: any) => e.type);
}

function chunkWith(delta: any, finish?: string): any {
  return { choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }] };
}

// ---------------------------------------------------------------------------
// buildParams: assistant turn filtering
// ---------------------------------------------------------------------------

describe('buildParams: assistant turn filtering', () => {
  it('drops an assistant turn whose string content is blank', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [{ role: 'assistant', content: '   ' } as any as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    expect(params.messages.filter((m: any) => m.role === 'assistant')).toHaveLength(0);
    expect(params.messages).toHaveLength(1);
    expect(params.messages[0].role).toBe('system');
  });

  it('normalizes a non-blank string-content assistant turn to a text block (no crash)', () => {
    // Đã sửa: trước đây asst.content.map/filter throw TypeError
    // "asst.content.map is not a function" với content dạng string — dù chính
    // dropEmptyAssistantTurns đã thừa nhận dạng content này (typeof === 'string').
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [{ role: 'assistant', content: 'Hello there' } as any as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    const assistant = params.messages.filter((m: any) => m.role === 'assistant');
    expect(assistant).toHaveLength(1);
    expect(assistant[0].content).toBe('Hello there');
  });

  it('drops an assistant turn whose content is neither a string nor blocks', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [{ role: 'assistant', content: undefined } as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    expect(params.messages.filter((m: any) => m.role === 'assistant')).toHaveLength(0);
  });

  it('drops an assistant turn that only carries a thinking block when thinking is not inlined', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] as any as any } as any as any as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat({ requiresThinkingAsText: false }));
    expect(params.messages.filter((m: any) => m.role === 'assistant')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// buildParams: tool call argument shapes
// ---------------------------------------------------------------------------

describe('buildParams: tool call argument shapes', () => {
  it('keeps tool arguments that are already a JSON string', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [{
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'c1', name: 'read', arguments: '{"path":"a.ts"}' }] as any as any,
      } as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    const asst = params.messages.find((m: any) => m.role === 'assistant');
    expect(asst.tool_calls[0].function.arguments).toBe('{"path":"a.ts"}');
  });
});

// ---------------------------------------------------------------------------
// buildParams: tool result payloads and unhandled roles
// ---------------------------------------------------------------------------

describe('buildParams: tool result payloads', () => {
  it('uses a placeholder when the tool result has no text block', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [{
        role: 'toolResult',
        content: [{ type: 'image', mimeType: 'image/png', data: 'QUJD' }] as any as any,
        toolCallId: 'call_1',
        toolName: 'screenshot',
      } as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    const tool = params.messages.find((m: any) => m.role === 'tool');
    expect(tool.content).toBe('(see image)');
    expect(tool.tool_call_id).toBe('call_1');
  });

  it('skips messages whose role the request builder does not handle', () => {
    const model = defaultModel();
    const ctx = defaultContext({
      messages: [{ role: 'tool', content: 'raw provider tool message' } as any as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    expect(params.messages.map((m: any) => m.role)).toEqual(['system']);
  });
});

// ---------------------------------------------------------------------------
// buildParams: OpenRouter cache control edge cases
// ---------------------------------------------------------------------------

describe('buildParams: OpenRouter cache control edge cases', () => {
  const orModel = (extra: Partial<Model> = {}) =>
    defaultModel({ provider: 'openrouter', id: 'anthropic/claude-sonnet-4', ...extra });

  it('skips tool messages while looking for the last cacheable message', () => {
    const ctx = defaultContext({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first' }] as any } as any as any,
        { role: 'toolResult', content: [{ type: 'text', text: 'tool out' }] as any as any, toolCallId: 'call_1' },
      ],
    });
    const params = buildParams(orModel(), ctx, defaultOptions(), defaultCompat());
    expect(params.messages.map((m: any) => m.role)).toEqual(['system', 'user', 'tool']);
    const user = params.messages[1];
    expect(user.content[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(params.messages[2].cache_control).toBeUndefined();
  });

  it('leaves an assistant tool-call-only message without a content array', () => {
    const ctx = defaultContext({
      messages: [{
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'call_1', name: 'ls', arguments: { path: '.' } }] as any as any,
      } as any],
    });
    const params = buildParams(orModel(), ctx, defaultOptions(), defaultCompat());
    const asst = params.messages.find((m: any) => m.role === 'assistant');
    expect(asst.content).toBeUndefined();
    expect(asst.tool_calls).toHaveLength(1);
    expect(asst.cache_control).toBeUndefined();
  });

  it('marks no cache point when the last message has no text part', () => {
    const model = orModel({ input: ['text', 'image'] });
    const ctx = defaultContext({
      messages: [{ role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'QUJD' }] as any } as any as any],
    });
    const params = buildParams(model, ctx, defaultOptions(), defaultCompat());
    const user = params.messages.find((m: any) => m.role === 'user');
    expect(user.content).toHaveLength(1);
    expect(user.content[0].type).toBe('image_url');
    expect(user.content[0].cache_control).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// buildParams: tool definitions
// ---------------------------------------------------------------------------

describe('buildParams: tool definitions', () => {
  it('defaults a missing description and parameters', () => {
    const ctx = defaultContext({ tools: [{ name: 'noop' } as any] });
    const params = buildParams(defaultModel(), ctx, defaultOptions(), defaultCompat());
    expect(params.tools[0].function.description).toBe('');
    expect(params.tools[0].function.parameters).toEqual({});
  });

  it('adds strict:false when the provider supports strict mode', () => {
    const ctx = defaultContext({
      tools: [{ name: 'noop', description: 'does nothing', parameters: { type: 'object' } } as any],
    });
    const params = buildParams(defaultModel(), ctx, defaultOptions(), defaultCompat({ strictModeAvailable: true }));
    expect(params.tools[0].function.strict).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildParams: session affinity and OpenRouter routing headers
// ---------------------------------------------------------------------------

describe('buildParams: session affinity and routing headers', () => {
  it('omits session headers for providers that opt out of sessions', () => {
    const model = defaultModel({ sessionAffinityFormat: 'openai-nosession' });
    const params = buildParams(model, defaultContext(), defaultOptions(), defaultCompat());
    expect(params.headers).toBeUndefined();
  });

  it('uses the openrouter session header when the affinity format is openrouter', () => {
    const model = defaultModel({ sessionAffinityFormat: 'openrouter' });
    const params = buildParams(model, defaultContext(), defaultOptions(), defaultCompat());
    expect(params.headers['openrouter-session-id']).toBe('auto');
    expect(params.headers['openai-session-id']).toBeUndefined();
  });

  it('turns routing options into x-openrouter headers and skips undefined values', () => {
    const model = defaultModel({
      provider: 'openrouter',
      id: 'openrouter/auto',
      sessionAffinityFormat: 'openai-nosession',
      openRouterRouting: { data_collection: 'deny', require_parameters: undefined } as any,
    });
    const params = buildParams(model, defaultContext(), defaultOptions(), defaultCompat());
    expect(params.headers['x-openrouter-data-collection']).toBe('deny');
    expect('x-openrouter-require-parameters' in params.headers).toBe(false);
  });

  it('merges routing headers with an existing session header', () => {
    const model = defaultModel({
      provider: 'openrouter',
      id: 'openrouter/auto',
      sessionAffinityFormat: 'openrouter',
      openRouterRouting: { zdr: true } as any,
    });
    const params = buildParams(model, defaultContext(), defaultOptions(), defaultCompat());
    expect(params.headers['openrouter-session-id']).toBe('auto');
    expect(params.headers['x-openrouter-zdr']).toBe('true');
  });
});

// ---------------------------------------------------------------------------
// stream: finish reason mapping
// ---------------------------------------------------------------------------

describe('stream: finish reason mapping', () => {
  const finishChunk = (finish: string) => ({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });

  it('maps length to the length stop reason', async () => {
    sseClient([chunkWith({ content: 'partial' }), finishChunk('length')]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    const done = events.find((e: any) => e.type === 'done');
    expect(done.reason).toBe('length');
    expect(done.message.stopReason).toBe('length');
  });

  it('maps the legacy end finish reason to stop', async () => {
    sseClient([chunkWith({ content: 'done' }), finishChunk('end')]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    expect(events.find((e: any) => e.type === 'done').reason).toBe('stop');
  });

  it('maps function_call to toolUse like tool_calls', async () => {
    sseClient([chunkWith({ content: 'calling' }), finishChunk('function_call')]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    expect(events.find((e: any) => e.type === 'done').reason).toBe('toolUse');
  });

  it('fails the stream when the provider filters content', async () => {
    sseClient([chunkWith({ content: 'blocked' }), finishChunk('content_filter')]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    const error = events.find((e: any) => e.type === 'error');
    expect(error.reason).toBe('error');
    expect(error.error.errorMessage).toBe('Content filtered by provider');
  });

  it('fails the stream on an unknown finish reason', async () => {
    sseClient([chunkWith({ content: 'hmm' }), finishChunk('mystery_reason')]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    const error = events.find((e: any) => e.type === 'error');
    expect(error.reason).toBe('error');
    expect(error.error.errorMessage).toBe('Provider finish reason: mystery_reason');
  });
});

// ---------------------------------------------------------------------------
// stream: payload rewriting, odd chunks and usage
// ---------------------------------------------------------------------------

describe('stream: payload and chunk handling', () => {
  it('sends the payload returned by onPayload', async () => {
    const create = sseClient([chunkWith({ content: 'ok' }), chunkWith({}, 'stop')]);
    const onPayload = vi.fn().mockImplementation((payload: any) => ({ ...payload, temperature: 0.25 }));
    await complete(streamModel(), streamContext(), { ...defaultOptions(), onPayload } as any);

    expect(onPayload).toHaveBeenCalledTimes(1);
    expect(onPayload.mock.calls[0][0].model).toBe('gpt-4');
    expect(create.mock.calls[0][0].temperature).toBe(0.25);
  });

  it('skips null chunks emitted by the provider', async () => {
    sseClient([
      null,
      { id: 'chatcmpl-1', choices: [{ index: 0, delta: { content: 'Hello' } }] },
      chunkWith({}, 'stop'),
    ]);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.content).toBe('Hello');
  });

  it('ends without a final block when the provider only reports usage', async () => {
    sseClient([{ usage: { prompt_tokens: 30, completion_tokens: 5 }, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    expect(eventTypes(events)).toEqual(['start', 'done']);
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.usage.input).toBe(30);
    expect(done.message.usage.output).toBe(5);
    expect(done.message.usage.totalTokens).toBe(35);
  });

  it('keeps usage at zero when the provider never reports it', async () => {
    sseClient([chunkWith({ content: 'Hi' }), chunkWith({}, 'stop')]);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.usage.input).toBe(0);
    expect(result.usage.output).toBe(0);
    expect(result.usage.totalTokens).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// stream: reasoning blocks
// ---------------------------------------------------------------------------

describe('stream: reasoning blocks', () => {
  it('closes a thinking block when text arrives', async () => {
    sseClient([
      chunkWith({ reasoning_content: 'Think' }),
      chunkWith({ content: 'Answer' }),
      chunkWith({}, 'stop'),
    ]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    expect(eventTypes(events)).toEqual([
      'start', 'thinking_start', 'thinking_delta', 'thinking_end',
      'text_start', 'text_delta', 'text_end', 'done',
    ]);
    const thinkingEnd = events.find((e: any) => e.type === 'thinking_end');
    expect(thinkingEnd.contentIndex).toBe(0);
    expect(thinkingEnd.content).toBe('Think');
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.content).toEqual([
      { type: 'thinking', thinking: 'Think', source: 'reasoning_content' },
      { type: 'text', text: 'Answer' },
    ]);
  });

  it('continues the same thinking block across consecutive reasoning deltas', async () => {
    sseClient([
      chunkWith({ reasoning_content: 'first ' }),
      chunkWith({ reasoning_content: 'second' }),
      chunkWith({}, 'stop'),
    ]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    // A second reasoning delta must not open a new thinking block.
    expect(eventTypes(events)).toEqual([
      'start', 'thinking_start', 'thinking_delta', 'thinking_delta', 'thinking_end', 'done',
    ]);
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.content).toEqual([
      { type: 'thinking', thinking: 'first second', source: 'reasoning_content' },
    ]);
  });

  it('closes a text block when a reasoning delta arrives', async () => {
    sseClient([
      chunkWith({ content: 'Hi' }),
      chunkWith({ reasoning_text: 'hmm' }),
      chunkWith({}, 'stop'),
    ]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    expect(eventTypes(events)).toEqual([
      'start', 'text_start', 'text_delta', 'text_end',
      'thinking_start', 'thinking_delta', 'thinking_end', 'done',
    ]);
    expect(events.find((e: any) => e.type === 'text_end').content).toBe('Hi');
    expect(events.find((e: any) => e.type === 'thinking_start').contentIndex).toBe(1);
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.content).toEqual([
      { type: 'text', text: 'Hi' },
      { type: 'thinking', thinking: 'hmm', source: 'reasoning_text' },
    ]);
  });

  it('closes a tool call block with a thinking_end when reasoning arrives', async () => {
    sseClient([
      chunkWith({ tool_calls: [{ id: 'call_1', function: { name: 'ls', arguments: '{"path":"."}' } }] }),
      chunkWith({ reasoning_content: 'now thinking' }),
      chunkWith({}, 'tool_calls'),
    ]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    // A reasoning delta closes the open tool call with a thinking_end event
    // (no toolcall_end is emitted for it).
    expect(eventTypes(events)).toEqual([
      'start', 'toolcall_start', 'toolcall_delta', 'thinking_end',
      'thinking_start', 'thinking_delta', 'thinking_end', 'done',
    ]);
    const firstThinkingEnd = events.find((e: any) => e.type === 'thinking_end');
    expect(firstThinkingEnd.contentIndex).toBe(0);
    expect(firstThinkingEnd.content).toBeUndefined();
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.content).toHaveLength(2);
    expect(done.message.content[0].type).toBe('toolCall');
    expect(done.message.content[1]).toEqual({ type: 'thinking', thinking: 'now thinking', source: 'reasoning_content' });
  });
});

// ---------------------------------------------------------------------------
// stream: tool call deltas
// ---------------------------------------------------------------------------

describe('stream: tool call deltas', () => {
  it('closes an open thinking block when a tool call id arrives', async () => {
    sseClient([
      chunkWith({ reasoning_content: 'Plan: list files' }),
      chunkWith({ tool_calls: [{ id: 'call_1', function: { name: 'ls', arguments: '{}' } }] }),
      chunkWith({}, 'tool_calls'),
    ]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    expect(eventTypes(events)).toEqual([
      'start', 'thinking_start', 'thinking_delta', 'thinking_end',
      'toolcall_start', 'toolcall_delta', 'toolcall_end', 'done',
    ]);
    expect(events.find((e: any) => e.type === 'thinking_end').content).toBe('Plan: list files');
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.content[0]).toEqual({ type: 'thinking', thinking: 'Plan: list files', source: 'reasoning_content' });
    expect(done.message.content[1].id).toBe('call_1');
  });

  it('continues arguments in chunks that carry no id', async () => {
    sseClient([
      chunkWith({ tool_calls: [{ id: 'call_1', function: { name: 'ls', arguments: '{"path"' } }] }),
      chunkWith({ tool_calls: [{ function: { arguments: ': "/tmp"}' } }] }),
      chunkWith({}, 'tool_calls'),
    ]);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.toolCalls).toEqual([{ id: 'call_1', name: 'ls', arguments: { path: '/tmp' } }]);
  });

  it('handles a tool call delta that carries only an id', async () => {
    sseClient([
      chunkWith({ tool_calls: [{ id: 'call_9' }] }),
      chunkWith({}, 'tool_calls'),
    ]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    expect(eventTypes(events)).toEqual(['start', 'toolcall_start', 'toolcall_end', 'done']);
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.content[0].name).toBe('');
    expect(done.message.content[0].arguments).toEqual({});
  });

  it('normalizes tool arguments that parse to null', async () => {
    sseClient([
      chunkWith({ tool_calls: [{ id: 'call_n', function: { name: 'noop', arguments: 'null' } }] }),
      chunkWith({}, 'tool_calls'),
    ]);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.toolCalls).toEqual([{ id: 'call_n', name: 'noop', arguments: {} }]);
  });
});

// ---------------------------------------------------------------------------
// stream: F-23 — indexed tool-call routing + incremental args parsing
// ---------------------------------------------------------------------------

describe('stream: F-23 indexed tool-call routing', () => {
  it('routes interleaved indexed tool-call deltas to separate blocks', async () => {
    // Provider gửi xen kẽ delta của 2 tool call (OpenAI streaming spec):
    // args của call_a và call_b không được phép trộn vào chung một block.
    sseClient([
      chunkWith({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read', arguments: '{"path"' } }] }),
      chunkWith({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'write', arguments: '{"path"' } }] }),
      chunkWith({ tool_calls: [{ index: 0, function: { arguments: ':"a.ts"}' } }] }),
      chunkWith({ tool_calls: [{ index: 1, function: { arguments: ':"b.ts"}' } }] }),
      chunkWith({}, 'tool_calls'),
    ]);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.toolCalls).toEqual([
      { id: 'call_a', name: 'read', arguments: { path: 'a.ts' } },
      { id: 'call_b', name: 'write', arguments: { path: 'b.ts' } },
    ]);
  });

  it('keeps a single block per index when the provider resends the id', async () => {
    // Some providers resend `id` on every delta of the same tool call —
    // routing must stay keyed by index, not reopen a block per delta.
    sseClient([
      chunkWith({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'ls', arguments: '{"path"' } }] }),
      chunkWith({ tool_calls: [{ index: 0, id: 'call_a', function: { arguments: ':"."}' } }] }),
      chunkWith({}, 'tool_calls'),
    ]);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.toolCalls).toEqual([{ id: 'call_a', name: 'ls', arguments: { path: '.' } }]);
  });

  it('emits toolcall_delta with the contentIndex of the indexed block', async () => {
    sseClient([
      chunkWith({ content: 'ok' }),
      chunkWith({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'read', arguments: '{"p' } }] }),
      chunkWith({ tool_calls: [{ index: 1, id: 'call_b', function: { name: 'write', arguments: '{"p' } }] }),
      chunkWith({ tool_calls: [{ index: 0, function: { arguments: 'ath":"x"}' } }] }),
      chunkWith({}, 'tool_calls'),
    ]);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    const deltas = events.filter((e: any) => e.type === 'toolcall_delta');
    // Delta thứ 3 thuộc index 0 (block 1), không phải block gần nhất (block 2).
    expect(deltas.map((d: any) => d.contentIndex)).toEqual([1, 2, 1]);
    const done = events.find((e: any) => e.type === 'done');
    expect(done.message.content[1].arguments).toEqual({ path: 'x' });
    expect(done.message.content[2].arguments).toEqual({});
  });

  it('parses long tool-call args incrementally — bounded checkpoint count', async () => {
    // F-23: re-parse toàn bộ partialArgs mỗi delta là O(n²) với arguments dài
    // (write-tool nội dung lớn). Checkpoint luỹ thừa 2 phải giữ số lần parse
    // xấp xỉ log2(chiều dài) thay vì bằng số delta, và kết quả cuối vẫn chính xác.
    const longArgs = JSON.stringify({ content: 'x'.repeat(4000) });
    const chunkSize = 40;
    const slices: string[] = [];
    for (let i = 0; i < longArgs.length; i += chunkSize) slices.push(longArgs.slice(i, i + chunkSize));
    vi.mocked(parseStreamingJson).mockClear();
    sseClient([
      chunkWith({ tool_calls: [{ id: 'call_big', function: { name: 'write', arguments: slices[0] } }] }),
      ...slices.slice(1).map((s: string) => chunkWith({ tool_calls: [{ function: { arguments: s } }] })),
      chunkWith({}, 'tool_calls'),
    ]);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.toolCalls).toEqual([{ id: 'call_big', name: 'write', arguments: JSON.parse(longArgs) }]);
    // ~log2(4014) ≈ 12 checkpoint + 1 finalize — thay vì 101 lần (mỗi delta).
    expect(vi.mocked(parseStreamingJson).mock.calls.length).toBeLessThanOrEqual(20);
  });

  it('parses interleaved indexed args incrementally per block', async () => {
    // Mỗi block giữ checkpoint riêng: parse của block này không kéo block kia.
    const longArgsA = JSON.stringify({ a: 'y'.repeat(2000) });
    const longArgsB = JSON.stringify({ b: 'z'.repeat(2000) });
    const sliceOf = (s: string): string[] => {
      const out: string[] = [];
      for (let i = 0; i < s.length; i += 50) out.push(s.slice(i, i + 50));
      return out;
    };
    const sa = sliceOf(longArgsA);
    const sb = sliceOf(longArgsB);
    vi.mocked(parseStreamingJson).mockClear();
    const chunks: any[] = [
      chunkWith({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'ta', arguments: sa[0] } }] }),
    ];
    for (let i = 1; i < sa.length; i++) chunks.push(chunkWith({ tool_calls: [{ index: 0, function: { arguments: sa[i] } }] }));
    chunks.push(chunkWith({ tool_calls: [{ index: 1, id: 'call_b', function: { name: 'tb', arguments: sb[0] } }] }));
    for (let i = 1; i < sb.length; i++) chunks.push(chunkWith({ tool_calls: [{ index: 1, function: { arguments: sb[i] } }] }));
    chunks.push(chunkWith({}, 'tool_calls'));
    sseClient(chunks);
    const result = await complete(streamModel(), streamContext(), defaultOptions() as any);
    expect(result.toolCalls).toEqual([
      { id: 'call_a', name: 'ta', arguments: JSON.parse(longArgsA) },
      { id: 'call_b', name: 'tb', arguments: JSON.parse(longArgsB) },
    ]);
    // 2 block × ~11 checkpoint + 2 finalize — xa dưới 2×(số delta mỗi block).
    expect(vi.mocked(parseStreamingJson).mock.calls.length).toBeLessThanOrEqual(40);
  });
});

// ---------------------------------------------------------------------------
// stream: error handling
// ---------------------------------------------------------------------------

describe('stream: error handling', () => {
  it('marks the result aborted when the signal was already aborted', async () => {
    failingClient(new Error('The operation was aborted'));
    const controller = new AbortController();
    controller.abort();
    const events = await drain(await stream(streamModel(), streamContext(), {
      ...defaultOptions(),
      signal: controller.signal,
    } as any));
    const error = events.find((e: any) => e.type === 'error');
    expect(error.reason).toBe('aborted');
    expect(error.error.stopReason).toBe('aborted');
  });

  it('reports the message of a plain Error rejection', async () => {
    failingClient(new Error('rate limited by provider'));
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    const error = events.find((e: any) => e.type === 'error');
    expect(error.reason).toBe('error');
    expect(error.error.errorMessage).toBe('rate limited by provider');
  });

  it('stringifies a rejection that is not an Error', async () => {
    failingClient('boom');
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    const error = events.find((e: any) => e.type === 'error');
    expect(error.reason).toBe('error');
    expect(error.error.errorMessage).toBe('boom');
  });

  it('appends the raw provider payload to the error message', async () => {
    const failure: any = new Error('upstream returned 500');
    failure.error = { metadata: { raw: '{"detail":"boom"}' } };
    failingClient(failure);
    const events = await drain(await stream(streamModel(), streamContext(), defaultOptions() as any));
    const error = events.find((e: any) => e.type === 'error');
    expect(error.reason).toBe('error');
    expect(error.error.errorMessage).toBe('upstream returned 500\n{"detail":"boom"}');
  });
});

// ---------------------------------------------------------------------------
// stream: compat resolution
// ---------------------------------------------------------------------------

describe('stream: compat resolution', () => {
  it('merges model.compat over the detected compat settings', async () => {
    const create = sseClient([chunkWith({ content: 'ok' }), chunkWith({}, 'stop')]);
    const model = streamModel({ compat: { maxTokensParam: 'max_completion_tokens' } as any });
    await complete(model, streamContext(), defaultOptions() as any);

    const payload = create.mock.calls[0][0];
    expect(payload.model).toBe('gpt-4');
    expect(payload.max_completion_tokens).toBe(1000);
    expect(payload.max_tokens).toBeUndefined();
  });
});
