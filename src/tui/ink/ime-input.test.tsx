// Hồi quy: chunk nhiều code unit (IME Unikey/Telex commit cả chuỗi trong MỘT
// lần ghi stdin, hoặc gõ nhanh làm nhiều phím gộp vào một chunk) phải được
// chèn nguyên vẹn vào ô nhập, không bị nuốt.
// Trước fix: TextInput đòi data.length === 1 / charCodeAt(0) → chunk bị bỏ rơi.
import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from './App.js';
import { InteractiveController } from '../../modes/interactive/interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

async function settledFrame(instance: { lastFrame: () => string | undefined }): Promise<string> {
  let previous: string | undefined;
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const value = instance.lastFrame();
    if (value && value === previous) return value;
    previous = value;
  }
  return instance.lastFrame() ?? '';
}

function makeRuntime() {
  const session = {
    subscribe: () => () => {},
    isStreaming: false,
    messages: [] as unknown[],
    model: { id: 'm', provider: 'p', reasoning: false, contextWindow: 8000 },
    thinkingLevel: 'off',
    setModel: async function (this: any, m: any) { this.model = m; },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    clearQueue: () => ({ steering: [], followUp: [] }),
  };
  return {
    cwd: '/tmp/project',
    session,
    settings: {},
    services: {
      modelRegistry: {
        getAll: () => [
          { id: 'gpt-4o', provider: 'openai', name: 'GPT-4o' },
          { id: 'claude-sonnet', provider: 'anthropic', name: 'Claude Sonnet' },
          { id: 'llama-3', provider: 'meta', name: 'Llama 3' },
        ],
      },
    },
    prompt: async () => {},
    getContextUsage: () => ({ tokens: 10, contextWindow: 100, percent: 10 }),
    getSessionStats: () => ({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, cost: 0.5 }),
    copyToClipboard: async () => {},
    abort: () => {},
    cycleModel: async () => undefined,
  } as unknown as AgentSessionRuntimeInterface;
}

describe('IME / multi-code-unit chunk input', () => {
  it('Vietnamese combining sequence in ONE chunk appears in the overlay input', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await controller.runCommand('model');
    await settledFrame(instance);

    // Telex commit "ế" dạng kết hợp: e + U+0301 — một chunk duy nhất
    instance.stdin.write('e\u0301');
    await new Promise((r) => setTimeout(r, 150));
    let frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('e\u0301');

    // Precomposed "ế" (U+1EBF) — cũng phải hiện
    instance.stdin.write('\u1ebf');
    await new Promise((r) => setTimeout(r, 150));
    frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('ế');
  });

  it('fast typed multi-char chunk is inserted verbatim', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await controller.runCommand('model');
    await settledFrame(instance);

    // Gõ nhanh: "gpt" đến trong MỘT chunk
    instance.stdin.write('gpt');
    await new Promise((r) => setTimeout(r, 200));
    const frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('gpt');
    // Lọc được danh sách còn đúng model
    expect(frame).toContain('gpt-4o');
  });

  it('backspace inside a multi-char chunk is honored (Telex re-order pattern)', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await controller.runCommand('model');
    await settledFrame(instance);

    instance.stdin.write('ab');
    await new Promise((r) => setTimeout(r, 100));
    // Telex kiểu: xóa lùi rồi chèn lại trong cùng một chunk
    instance.stdin.write('\x7fc');
    await new Promise((r) => setTimeout(r, 150));
    const frame = strip(instance.lastFrame() ?? '');
    // "ab" -> Backspace" → "a" -> chèn "c" → "ac"
    expect(frame).toContain('ac');
    expect(frame).not.toContain('abc');
  });
});
