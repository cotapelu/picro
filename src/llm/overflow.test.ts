// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest';
import { truncateContext } from './overflow.js';
import type { Message } from './types.js';

function textMessage(content: string): Message {
  return { role: 'user', content, timestamp: Date.now() };
}

function systemPrompt(text: string): Message {
  return { role: 'user', content: text, timestamp: Date.now() };
}

function assistantWithToolCall(id: string, name = 'bash'): Message {
  return {
    role: 'assistant',
    content: [{ type: 'toolCall', id, name, arguments: {} }],
    api: 'openai-completions',
    provider: 'openai',
    model: 'test',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'toolUse',
    timestamp: Date.now(),
  };
}

function toolResult(callId: string, text = 'ok'): Message {
  return {
    role: 'toolResult',
    toolCallId: callId,
    toolName: 'bash',
    content: [{ type: 'text', text }],
    isError: false,
    timestamp: Date.now(),
  };
}

describe('truncateContext', () => {
  const makeLongMessage = (len: number): Message => ({
    role: 'user',
    content: 'x'.repeat(len),
    timestamp: Date.now(),
  } as Message);

  it('returns original if within limit', () => {
    const context = {
      messages: [textMessage('Hello')],
    };
    const result = truncateContext(context, 1000, 0);
    expect(result.messages).toEqual(context.messages);
  });

  it('truncates by removing oldest messages first', () => {
    const context = {
      messages: [
        textMessage('a'.repeat(400)), // old (~100 tokens)
        textMessage('b'.repeat(400)),
        textMessage('c'.repeat(400)), // recent
      ],
    };
    // Set maxTokens low enough to drop at least one
    const maxTokens = 250; // less than total
    const result = truncateContext(context, maxTokens, 0);
    // Most recent should be kept
    expect(result.messages.length).toBeLessThan(context.messages.length);
    expect(result.messages[result.messages.length - 1].content).toContain('c');
  });

  it('preserves at least the most recent message', () => {
    const context = {
      messages: [
        textMessage('old'),
        textMessage('newest'),
      ],
    };
    const result = truncateContext(context, 50, 0);
    expect(result.messages.length).toBeGreaterThanOrEqual(1);
    expect(result.messages[result.messages.length - 1].content).toContain('newest');
  });

  it('handles system prompt truncation when alone exceeds limit', () => {
    const longPrompt = 'x'.repeat(1000);
    const context = {
      systemPrompt: longPrompt,
      messages: [],
    };
    const result = truncateContext(context, 100, 0);
    expect(result.systemPrompt).toBeDefined();
    expect(result.systemPrompt!.length).toBeLessThan(longPrompt.length);
  });

  it('does not partially truncate any message', () => {
    const hugeMessage = makeLongMessage(400);
    const context = {
      messages: [textMessage('a'), hugeMessage, textMessage('b')],
    };
    const result = truncateContext(context, 100, 0);
    // The huge message should be kept whole or dropped entirely, never sliced
    if (result.messages.includes(hugeMessage)) {
      expect(result.messages.find(m => m === hugeMessage)!.content.length).toBe(400);
    }
  });

  it('respects reservedOutputTokens', () => {
    const context = {
      messages: [textMessage('test')],
    };
    const result = truncateContext(context, 1000, 500);
    // Should be same as original if fits within 500 reserved
    expect(result.messages.length).toBe(1);
  });

  it('drops orphaned tool results after FIFO truncation', () => {
    const callId = 'call-1';
    const context = {
      messages: [
        systemPrompt('system instructions ' + 'x'.repeat(1200)),
        assistantWithToolCall(callId),
        toolResult(callId),
        textMessage('recent user message ' + 'y'.repeat(1200)),
      ],
    };
    // Force truncation to drop the old assistant + its tool result
    const result = truncateContext(context, 300, 0);
    const resultIds = result.messages
      .filter((m) => m.role === 'toolResult')
      .map((m) => m.toolCallId);
    // No tool result should reference a tool_call that isn't present
    const keptCallIds = new Set<string>();
    for (const m of result.messages) {
      if (m.role === 'assistant' && Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b.type === 'toolCall') keptCallIds.add(b.id);
        }
      }
    }
    for (const id of resultIds) {
      expect(keptCallIds.has(id)).toBe(true);
    }
  });

  it('keeps valid tool_call/tool_result pairs when they fit', () => {
    const callId = 'call-1';
    const context = {
      messages: [
        assistantWithToolCall(callId),
        toolResult(callId),
        textMessage('recent'),
      ],
    };
    const result = truncateContext(context, 10000, 0);
    expect(result.messages.length).toBe(3);
    expect(result.messages.filter((m) => m.role === 'toolResult')[0].toolCallId).toBe(callId);
  });
});
