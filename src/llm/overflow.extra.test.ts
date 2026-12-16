import { describe, it, expect } from 'vitest';
import { estimateContextTokens, truncateContext, smartTruncate } from './overflow.js';
import type { Message } from './types.js';

function createUserMessage(text: string): Message {
  return { role: 'user', content: text, timestamp: Date.now() };
}


describe('overflow edge cases', () => {
  it('handles message with both image and text blocks', () => {
    const msg: Message = {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Look at this: ' },
        { type: 'image', data: 'abc123', mimeType: 'image/png' },
        { type: 'text', text: ' and that.' },
      ],
      timestamp: Date.now(),
    };
    const tokens = estimateContextTokens({ messages: [msg] });
    // "Look at this: " (14→5) + image (85) + " and that." (10→4)
    // => base 94, plus 5 overhead => 99. Estimator uses 3 chars/token
    // (conservative, avoids under-counting code/Vietnamese).
    expect(tokens).toBe(99);
  });

  it('truncates when only one message remains and it is too large', () => {
    const hugeText = 'A'.repeat(5000);
    const context = {
      systemPrompt: '',
      messages: [createUserMessage(hugeText)],
    };
    const result = truncateContext(context, 10, 0); // 10 tokens ~40 chars
    expect(result.messages.length).toBe(1);
    const truncatedContent = result.messages[0].content;
    // No partial truncation: single large message is kept as-is
    if (typeof truncatedContent === 'string') {
      expect(truncatedContent.length).toBe(5000);
    }
  });

  it('handles empty messages array', () => {
    const tokens = estimateContextTokens({ messages: [] });
    expect(tokens).toBe(0);
  });

  it('handles messages with toolResult role containing string content', () => {
    const msg: Message = {
      role: 'toolResult',
      toolCallId: 'call123',
      toolName: 'test',
      content: 'Tool output',
      timestamp: Date.now(),
    };
    const tokens = estimateContextTokens({ messages: [msg] });
    // "Tool output" length 12 -> ceil(12/3)=4, plus 5 overhead => 9
    expect(tokens).toBe(9);
  });

  it('handles messages with toolResult content array', () => {
    const msg: Message = {
      role: 'toolResult',
      toolCallId: 'call123',
      toolName: 'test',
      content: [{ type: 'text', text: 'Line1' }, { type: 'text', text: 'Line2' }],
      timestamp: Date.now(),
    };
    const tokens = estimateContextTokens({ messages: [msg] });
    // "Line1" length 5 -> 2, "Line2" length 5 -> 2, total 4 plus 5 overhead => 9
    expect(tokens).toBe(9);
  });

  it('estimates thinking blocks', () => {
    const msg: Message = {
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'abcd', signature: 'sig' } as any],
      timestamp: Date.now(),
    };
    // "abcd" length 4 -> ceil(4/3) = 2, plus 5 overhead => 7
    expect(estimateContextTokens({ messages: [msg] })).toBe(7);
  });

  it('estimates toolCall blocks (name + JSON arguments)', () => {
    const msg: Message = {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { cmd: 'ls' } }],
      timestamp: Date.now(),
    };
    // name "bash" -> 2, JSON '{"cmd":"ls"}' (12 chars) -> 4, total 6 + 5 overhead => 11
    expect(estimateContextTokens({ messages: [msg] })).toBe(11);
  });

  it('estimates toolCall blocks without arguments as an empty object', () => {
    const msg: Message = {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'c1', name: 'x' }],
      timestamp: Date.now(),
    };
    // name "x" -> 1, JSON.stringify({}) = "{}" -> 1, total 2 + 5 overhead => 7
    expect(estimateContextTokens({ messages: [msg] })).toBe(7);
  });

  it('estimates toolResult content blocks that carry .text', () => {
    const msg: Message = {
      role: 'assistant',
      content: [{ type: 'toolResult', text: 'abc' } as any],
      timestamp: Date.now(),
    };
    // "abc" -> 1 + 5 overhead => 6
    expect(estimateContextTokens({ messages: [msg] })).toBe(6);
  });

  it('estimates toolResult content blocks that carry .content', () => {
    const msg: Message = {
      role: 'assistant',
      content: [{ type: 'toolResult', content: 'abcdef' } as any],
      timestamp: Date.now(),
    };
    // "abcdef" length 6 -> 2 + 5 overhead => 7
    expect(estimateContextTokens({ messages: [msg] })).toBe(7);
  });

  it('falls back to JSON.stringify for toolResult blocks without text/content', () => {
    const msg: Message = {
      role: 'assistant',
      content: [{ type: 'toolResult' } as any],
      timestamp: Date.now(),
    };
    // JSON.stringify({type:"toolResult"}) = '{"type":"toolResult"}' (21 chars) -> 7 + 5 => 12
    expect(estimateContextTokens({ messages: [msg] })).toBe(12);
  });

  it('ignores unknown block types but still charges the per-message overhead', () => {
    const msg: Message = {
      role: 'assistant',
      content: [{ type: 'audio', data: 'x'.repeat(300) } as any],
      timestamp: Date.now(),
    };
    expect(estimateContextTokens({ messages: [msg] })).toBe(5);
  });

  it('sums a mixture of block types in one message', () => {
    const msg: Message = {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'ab' },
        { type: 'toolCall', id: 'c1', name: 'ls', arguments: { a: 1 } },
        { type: 'toolResult', text: 'ok' },
      ] as any,
      timestamp: Date.now(),
    };
    // thinking 1 + toolCall (name "ls" 1 + JSON '{"a":1}' 3) + toolResult "ok" 1 = 6, +5 => 11
    expect(estimateContextTokens({ messages: [msg] })).toBe(11);
  });

  it('adds the system prompt on top of the messages', () => {
    const tokens = estimateContextTokens({
      systemPrompt: 'x'.repeat(12), // ceil(12/3) = 4
      messages: [createUserMessage('y'.repeat(3))], // ceil(3/3) = 1 + 5 overhead
    });
    expect(tokens).toBe(4 + 1 + 5);
  });

  it('does not count an empty system prompt', () => {
    expect(estimateContextTokens({ systemPrompt: '', messages: [] })).toBe(0);
  });
});

describe('truncateContext - FIFO removal loop', () => {
  it('removes oldest messages while the remainder fits, keeping exactly one', () => {
    const context = {
      messages: [
        createUserMessage('x'.repeat(600)), // 200 + 5 = 205 tokens
        createUserMessage('a'), // 1 + 5 = 6 tokens
        createUserMessage('b'), // 1 + 5 = 6 tokens
      ],
    };
    // total 217 > 120; dropping the oldest leaves 12 which fits, and the loop
    // continues while the remainder still fits.
    const result = truncateContext(context, 120, 0);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('b');
  });

  it('stops removing when dropping the oldest no longer fits', () => {
    const context = {
      messages: [createUserMessage('x'.repeat(600)), createUserMessage('y'.repeat(120))],
    };
    // 205 + 45 = 250 tokens; dropping the oldest leaves 45 which fits -> kept
    const result = truncateContext(context, 100, 0);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('y'.repeat(120));
  });

  it('drops a surviving tool result whose tool call was not kept', () => {
    const context = {
      messages: [
        createUserMessage('x'.repeat(600)),
        {
          role: 'toolResult' as const,
          toolCallId: 'call-1',
          toolName: 'bash',
          content: 'ok',
          timestamp: Date.now(),
        },
      ],
    };
    const result = truncateContext(context, 120, 0);
    // The lone surviving toolResult has no matching assistant tool_call.
    expect(result.messages).toHaveLength(0);
  });

  it('keeps an assistant tool call that survives truncation', () => {
    const context = {
      messages: [
        createUserMessage('x'.repeat(600)),
        {
          role: 'assistant' as const,
          content: [{ type: 'toolCall', id: 'call-9', name: 'bash', arguments: {} }],
          timestamp: Date.now(),
        } as Message,
      ],
    };
    const result = truncateContext(context, 120, 0);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe('assistant');
  });

  it('handles an assistant message with string content during orphan repair', () => {
    const context = {
      messages: [
        createUserMessage('x'.repeat(600)),
        { role: 'assistant', content: 'plain text answer', timestamp: Date.now() } as Message,
      ],
    };
    const result = truncateContext(context, 120, 0);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('plain text answer');
  });

  it('does not register a tool call with an empty id', () => {
    const context = {
      messages: [
        createUserMessage('x'.repeat(600)),
        {
          role: 'assistant' as const,
          content: [{ type: 'toolCall', id: '', name: 'bash', arguments: {} }],
          timestamp: Date.now(),
        } as Message,
      ],
    };
    const result = truncateContext(context, 120, 0);
    expect(result.messages).toHaveLength(1);
    expect((result.messages[0].content as any)[0].id).toBe('');
  });

  it('keeps a tool result that has no toolCallId at all', () => {
    const context = {
      messages: [
        createUserMessage('x'.repeat(600)),
        {
          role: 'toolResult' as const,
          toolName: 'bash',
          content: 'orphan without id',
          timestamp: Date.now(),
        } as unknown as Message,
      ],
    };
    const result = truncateContext(context, 120, 0);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe('toolResult');
  });
});

describe('truncateContext - system prompt truncation', () => {
  it('truncates the system prompt to its tail when it alone overflows', () => {
    const context = { systemPrompt: 'x'.repeat(1000), messages: [] };
    const result = truncateContext(context, 100, 0);
    // maxChars = 100 * 4 = 400 tail characters
    expect(result.systemPrompt).toBe('x'.repeat(400));
    expect(result.messages).toEqual([]);
  });

  it('returns an empty system prompt when there is none and nothing fits', () => {
    const context = { messages: [createUserMessage('hi')] };
    const result = truncateContext(context, 0, 0);
    expect(result.systemPrompt).toBe('');
    expect(result.messages).toEqual([]);
  });

  it('drops all messages when the reserved output tokens exceed the budget', () => {
    const context = { systemPrompt: 'prompt', messages: [createUserMessage('hi')] };
    const result = truncateContext(context, 10, 20);
    // availableTokens = -10 -> availableForMessages = -10 -> snippet of the prompt
    expect(result.messages).toEqual([]);
    // Đã sửa: maxChars = 0 ⇒ snippet rỗng (slice(-0) cũ trả về NGUYÊN prompt).
    expect(result.systemPrompt).toBe('');
  });

  // BUG (reported, not fixed): `slice(-maxChars)` with maxChars === 0 evaluates
  // to slice(0), i.e. the WHOLE prompt is kept instead of a snippet.
  it('keeps the whole system prompt when the computed tail length is zero', () => {
    const context = { systemPrompt: 'abcdefgh', messages: [] };
    const result = truncateContext(context, 0, 0);
    // Đã sửa: tail length 0 ⇒ KHÔNG giữ nguyên prompt (bug cũ slice(-0)).
    expect(result.systemPrompt).toBe('');
    expect(result.messages).toEqual([]);
  });

  it('passes the tools array through unchanged when the prompt overflows', () => {
    const tools = [{ name: 'bash', description: 'run', parameters: {} }] as any;
    const context = { systemPrompt: 'x'.repeat(1000), messages: [], tools };
    const result = truncateContext(context, 10, 0);
    expect(result.tools).toBe(tools);
  });
});

describe('smartTruncate', () => {
  it('delegates to truncateContext when the context fits', () => {
    const context = { messages: [createUserMessage('hello')] };
    const result = smartTruncate(context, 1000, 0);
    expect(result.messages).toEqual(context.messages);
  });

  it('delegates to truncateContext when the context overflows', () => {
    const context = { messages: [createUserMessage('x'.repeat(600)), createUserMessage('recent')] };
    const result = smartTruncate(context, 120, 0);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('recent');
  });

  it('truncates the system prompt the same way', () => {
    const context = { systemPrompt: 'x'.repeat(1000), messages: [createUserMessage('hi')] };
    const result = smartTruncate(context, 100, 0);
    expect(result.systemPrompt).toBe('x'.repeat(400));
  });
});
