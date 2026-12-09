// Regression: an assistant turn with no usable content must not be sent.
// Observed on nvidia/nemotron-3-ultra-550b-a55b: a streaming round that ended
// with stopReason "error" produced { role:"assistant", content: [] } in history,
// and the next request was rejected with "400 status code (no body)".
import { describe, it, expect } from 'vitest';
import { transformAssistantMessages, transformMessages } from '../transform-messages.js';
import type { Message } from '../types.js';

describe('regression: empty assistant turns are dropped', () => {
  it('drops an assistant message with an empty content array', () => {
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] } as Message,
      { role: 'assistant', content: [], stopReason: 'error', api: 'openai-completions', provider: 'openai', model: 'm', usage: {} as any, timestamp: Date.now() } as Message,
      { role: 'user', content: [{ type: 'text', text: 'again' }] } as Message,
    ];
    const result = transformAssistantMessages(messages);
    expect(result).toHaveLength(2);
    expect(result.every((m) => m.role !== 'assistant')).toBe(true);
  });

  it('keeps assistant turns that only carry toolCall blocks', () => {
    const messages: Message[] = [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'ls', arguments: {} }], stopReason: 'toolUse', api: 'openai-completions', provider: 'openai', model: 'm', usage: {} as any, timestamp: Date.now() } as Message,
    ];
    const result = transformAssistantMessages(messages);
    expect(result).toHaveLength(1);
    expect(result[0].role).toBe('assistant');
  });

  it('keeps assistant turns with real text', () => {
    const messages: Message[] = [
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }], stopReason: 'stop', api: 'openai-completions', provider: 'openai', model: 'm', usage: {} as any, timestamp: Date.now() } as Message,
    ];
    expect(transformAssistantMessages(messages)).toHaveLength(1);
  });

  it('transformMessages still inserts synthetic results for orphaned calls', () => {
    // An assistant toolCall with no result must be repaired, not dropped, or
    // the provider sees tool_calls with no matching tool message → 400.
    const messages: Message[] = [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c9', name: 'ls', arguments: { path: '.' } }], stopReason: 'toolUse', api: 'openai-completions', provider: 'openai', model: 'm', usage: {} as any, timestamp: Date.now() } as Message,
      { role: 'user', content: [{ type: 'text', text: 'next' }] } as Message,
    ];
    const result = transformMessages(messages);
    const toolResults = result.filter((m) => m.role === 'toolResult');
    expect(toolResults).toHaveLength(1);
    expect((toolResults[0] as any).toolCallId).toBe('c9');
  });
});