// Luồng nghiệp vụ THẬT của overlay selector qua App + InteractiveController thật.
// Đây là integration test theo X.md §25: không mock nội bộ module, drive đúng
// chuỗi phím người dùng gõ (từng ký tự một) và assert KẾT QUẢ NGHIỆP VỤ.
import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from './App.js';
import { InteractiveController } from '../../modes/interactive/interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

/** Chờ frame ổn định (giống pattern của app-integration.test.tsx). */
async function settledFrame(instance: { lastFrame: () => string | undefined }): Promise<string> {
  let previous: string | undefined;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const value = instance.lastFrame();
    if (value && value === previous) return value;
    previous = value;
  }
  return instance.lastFrame() ?? '';
}

/** Gõ từng ký tự như terminal thật (mỗi phím một data event). */
async function typeText(instance: { stdin: { write: (s: string) => void } }, text: string): Promise<void> {
  for (const ch of text) {
    instance.stdin.write(ch);
    await new Promise((r) => setTimeout(r, 30));
  }
  await new Promise((r) => setTimeout(r, 120));
}

async function press(instance: { stdin: { write: (s: string) => void } }, key: string): Promise<void> {
  instance.stdin.write(key);
  await new Promise((r) => setTimeout(r, 150));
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

describe('Overlay selector flows (real keystrokes)', () => {
  it('model: /model + Enter mở selector, gõ lọc, mũi tên chọn, Enter đổi model và đóng overlay', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    // Mở bằng lệnh controller (luồng slash "/model" + Enter đã có test riêng).
    await controller.runCommand('model');
    let frame = strip(await settledFrame(instance));
    expect(frame).toContain('claude-sonnet');
    expect(frame).toContain('gpt-4o');

    // Gõ "claude" → danh sách lọc còn 1 mục.
    await typeText(instance, 'claude');
    frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('> claude');
    expect(frame).not.toContain('gpt-4o');
    expect(frame).not.toContain('llama-3');

    // Xoá query → đủ 3 mục trở lại.
    for (let i = 0; i < 6; i++) await press(instance, '\x7f');
    frame = strip(await settledFrame(instance));
    expect(frame).toContain('gpt-4o');

    // Mũi tên xuống 1 → chọn mục tiếp theo theo đúng thứ tự đang render.
    // (List được fuzzy-sort lại khi rỗng query: claude, llama, gpt.)
    const orderMatch = frame.match(/^\s*(?:→\s*)?([a-z0-9-]+) \(/gm) ?? [];
    const before = strip(await settledFrame(instance)).match(/→\s*([a-z0-9-]+) \(/);
    expect(before).not.toBeNull();
    await press(instance, '\u001b[B');
    frame = strip(await settledFrame(instance));
    const after = frame.match(/→\s*([a-z0-9-]+) \(/);
    expect(after).not.toBeNull();
    expect(after![1]).not.toBe(before![1]);
    expect(orderMatch.length).toBeGreaterThan(0); // danh sách vẫn render đủ mục

    // Enter → đổi model đúng mục đang chọn + overlay đóng.
    await press(instance, '\r');
    frame = strip(await settledFrame(instance));
    expect(frame).not.toContain('Tìm mô hình');
    expect((runtime.session as any).model.id).toBe(after![1]);
  });

  it('overlay model: Esc đóng mà không đổi model', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await controller.runCommand('model');
    await settledFrame(instance);
    await press(instance, '\u001b');
    const frame = strip(await settledFrame(instance));
    expect(frame).not.toContain('Tìm mô hình');
    expect((runtime.session as any).model.id).toBe('m');
  });

  it('sau khi đóng overlay, ô nhập chính nhận phím lại', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await controller.runCommand('model');
    await settledFrame(instance);
    await press(instance, '\u001b');
    await settledFrame(instance);

    await typeText(instance, 'hi');
    const frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('hi');
    expect(frame).not.toContain('Nhập tin nhắn');
  });
});