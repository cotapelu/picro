// Regression (model entry "sẹo"): nvidia/qwen4-35b-a3b khai
// maxTokens == contextWindow == 1048576. Code cũ tính
// availableTokens = window - reserved = 0 → truncateSystemPromptOnly() ném
// sạch hội thoại → request gửi messages: [] → provider thật trả HTTP 400
// "The 'messages' field cannot be empty" (đã probe trực tiếp
// integrate.api.nvidia.com: max_tokens lớn được chấp nhận, messages rỗng
// mới là nguyên nhân 400).
//
// File này CỐ Ý không mock overflow/transform-messages: nó chốt hành vi
// compose thật clampReservationToWindow → truncateContext → buildParams.
import { describe, it, expect } from 'vitest';
import { buildParams } from './openai-compatible-params.js';
import { detectCompat } from '../compat-detection.js';
import type { Model, Context } from '../types.js';

function degenerateModel(): Model {
  return {
    id: 'qwen/qwen4-35b-a3b',
    provider: 'nvidia',
    contextWindow: 1048576,
    maxTokens: 1048576,
    reasoning: false,
    input: ['text'],
  } as unknown as Model;
}

function conversationContext(): Context {
  return {
    systemPrompt: 'You are a coding assistant.',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ],
    tools: [],
  } as unknown as Context;
}

describe('degenerate model entry (maxTokens >= contextWindow) — no mocks', () => {
  it('buildParams keeps the conversation instead of sending messages: []', () => {
    const compat = detectCompat('nvidia', 'https://integrate.api.nvidia.com/v1', 'qwen/qwen4-35b-a3b');
    // options.maxTokens không set → buildParams dùng model.maxTokens (đúng
    // như runtime thật khi user không override thinking/max tokens).
    const params = buildParams(degenerateModel(), conversationContext(), {}, compat);

    expect(params.messages.length).toBeGreaterThan(0);
    expect(params.messages.some((m: { role: string }) => m.role === 'system' || m.role === 'developer')).toBe(true);
    expect(params.messages.some((m: { role: string }) => m.role === 'user')).toBe(true);
    // Reservation phải được clamp xuống dưới cửa sổ (chừa chỗ cho input).
    expect(params.max_tokens).toBeGreaterThan(0);
    expect(params.max_tokens).toBeLessThan(1048576);
  });

  it('normal entries keep their requested max tokens untouched', () => {
    const model = { ...degenerateModel(), contextWindow: 8192, maxTokens: 4096 } as unknown as Model;
    const compat = detectCompat('openai', 'https://api.openai.com/v1', 'gpt-4');
    const params = buildParams(model, conversationContext(), { maxTokens: 1000 }, compat);
    expect(params[compat.maxTokensParam]).toBe(1000);
    expect(params.messages.length).toBeGreaterThan(0);
  });
});