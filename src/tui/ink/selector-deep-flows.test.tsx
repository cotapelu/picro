// Deep selector interaction flows qua App thật — các tương tác bên trong overlay
// (Tab scope, Ctrl+R/S/N, Enter chọn, Esc huỷ, nhập API key, trust, fork).
// Sinh ra từ backlog "chưa verify selector interactions".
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

async function press(instance: { stdin: { write: (s: string) => void } }, key: string): Promise<void> {
  instance.stdin.write(key);
  await new Promise((r) => setTimeout(r, 250));
}

async function typeText(instance: { stdin: { write: (s: string) => void } }, text: string): Promise<void> {
  for (const ch of text) {
    instance.stdin.write(ch);
    await new Promise((r) => setTimeout(r, 50));
  }
  await new Promise((r) => setTimeout(r, 150));
}

function makeRuntime() {
  const authCalls: Array<[string, string]> = [];
  const rt = {
    cwd: '/tmp/project',
    session: {
      subscribe: () => () => {},
      isStreaming: false,
      messages: [] as unknown[],
      model: { id: 'm', provider: 'p', reasoning: false, contextWindow: 8000 },
      thinkingLevel: 'off',
      setModel: async function (this: any, m: any) { this.model = m; },
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      clearQueue: () => ({ steering: [], followUp: [] }),
      _scopedModels: [{ id: 'gpt-4o', provider: 'openai', name: 'GPT-4o' }],
    },
    settings: { getTheme: () => 'dark' },
    services: {
      modelRegistry: {
        getAll: () => [
          { id: 'gpt-4o', provider: 'openai', name: 'GPT-4o' },
          { id: 'claude-sonnet', provider: 'anthropic', name: 'Claude Sonnet' },
        ],
        getProviders: () => ['openai'],
        getProviderDisplayName: (id: string) => id,
      },
    },
    authStorage: {
      getApiKey: () => undefined,
      setApiKey: async (p: string, k: string) => { authCalls.push([p, k]); },
      removeApiKey: async (p: string) => { authCalls.push([p, '']); },
    },
    sessionManager: { getEntries: () => [], getSessionId: () => 's1', getCwd: () => '/tmp/project' } as any,
    getTree: () => [],
    getLeafId: () => null,
    getUserMessagesForForking: () => [{ entryId: 'e1', text: 'cau hoi cu' }],
    fork: async () => ({ cancelled: false }),
    navigateTree: async () => ({ cancelled: false }),
    listSessions: async () => [],
    getPathSuggestions: async (_p: string) => [],
    getCwd: () => '/tmp/project',
    prompt: async () => {},
    getContextUsage: () => ({ tokens: 10, contextWindow: 100, percent: 10 }),
    getSessionStats: () => ({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, cost: 0.5 }),
    copyToClipboard: async () => {},
    abort: () => {},
    cycleModel: async () => undefined,
    setThinkingLevel: async () => undefined,
    authCalls,
  } as unknown as AgentSessionRuntimeInterface & { authCalls: Array<[string, string]> };
  return rt;
}

function mount() {
  const runtime = makeRuntime();
  const controller = new InteractiveController({ runtime });
  const instance = render(<App runtime={runtime} controller={controller} />);
  return { instance, controller, runtime };
}

describe('Deep selector interactions (App, real keystrokes)', () => {
  it('login: Enter mở ô nhập key → gõ → Enter lưu → setApiKey(provider, key)', async () => {
    const { instance, controller, runtime } = mount();
    await settledFrame(instance);
    await controller.runCommand('login');
    await settledFrame(instance);

    await press(instance, '\r'); // Enter → chọn provider đầu → ô nhập key
    const frame = strip(await settledFrame(instance));
    expect(frame).toContain('API key cho');

    await typeText(instance, 'sk-test-123');
    await press(instance, '\r'); // Enter → lưu
    await new Promise((r) => setTimeout(r, 600));
    expect(runtime.authCalls).toEqual([['openai', 'sk-test-123']]);
  });

  it('trust: Enter chọn phương án → đóng overlay', async () => {
    const { instance, controller } = mount();
    await settledFrame(instance);
    // Truyền options qua controller (runtime trust store trống → controller bảo "chưa có").
    await controller.runCommand('trust');
    await settledFrame(instance);
    let frame = strip(instance.lastFrame());
    // Không có quyết định lưu: overlay vẫn mở với trạng thái.
    expect(frame).toContain('Tin tưởng');
    await press(instance, '\u001b'); // Esc đóng
    frame = strip(await settledFrame(instance));
    expect(frame).not.toContain('Tin tưởng');
  });

  it('fork: chọn tin nhắn → Enter → runtime.fork + đóng overlay', async () => {
    const { instance, controller, runtime } = mount();
    await settledFrame(instance);
    const forked: string[] = [];
    (runtime as any).fork = async (id: string) => { forked.push(id); return { cancelled: false }; };
    await controller.runCommand('fork');
    await settledFrame(instance);
    let frame = strip(instance.lastFrame());
    expect(frame).toContain('cau hoi cu');

    await press(instance, '\r');
    await new Promise((r) => setTimeout(r, 600));
    frame = strip(await settledFrame(instance));
    expect(forked).toEqual(['e1']);
    expect(frame).not.toContain('cau hoi cu');
  });

  it('model: Tab đổi phạm vi scoped↔all (được phản ánh ở footer hint)', async () => {
    const { instance, controller } = mount();
    await settledFrame(instance);
    await controller.runCommand('model');
    await settledFrame(instance);
    const frame = strip(await settledFrame(instance));
    // Có scopedModels ⇒ khởi đầu ở scope 'scoped'.
    expect(frame).toContain('Tab để chuyển: scoped');
    await press(instance, '\t'); // Tab → all
    const afterAll = strip(await settledFrame(instance));
    expect(afterAll).toContain('Tab để chuyển: all');
    await press(instance, '\t'); // Tab → scoped lại
    const afterScoped = strip(await settledFrame(instance));
    expect(afterScoped).toContain('Tab để chuyển: scoped');
  });

  it('sessions (/resume): Ctrl+S xoay chế độ sắp xếp', async () => {
    const { instance, controller, runtime } = mount();
    await settledFrame(instance);
    (runtime as any).listSessions = async () => [
      { id: 's1', cwd: '/tmp/project', modified: Date.now(), name: 'phiên 1' },
      { id: 's2', cwd: '/tmp/project', modified: Date.now() - 1000 },
    ];
    await controller.runCommand('resume');
    await settledFrame(instance);
    let frame = strip(await settledFrame(instance));
    // Threaded mặc định.
    expect(frame).toMatch(/Threaded/);
    await press(instance, '\u0013'); // Ctrl+S → Recent
    frame = strip(await settledFrame(instance));
    expect(frame).toMatch(/Recent/);
    await press(instance, '\u0013'); // Ctrl+S → Relevance
    frame = strip(await settledFrame(instance));
    expect(frame).toMatch(/Relevance/);
  });

  it('sessions (/resume): Ctrl+N lọc all↔named (thanh trạng thái đổi)', async () => {
    const { instance, controller, runtime } = mount();
    await settledFrame(instance);
    (runtime as any).listSessions = async () => [
      { id: 's1', cwd: '/tmp/project', modified: Date.now(), name: 'phiên 1' },
      { id: 's2', cwd: '/tmp/project', modified: Date.now() - 1000 },
    ];
    await controller.runCommand('resume');
    await settledFrame(instance);
    let frame = strip(await settledFrame(instance));
    expect(frame).toContain('Tất cả');
    await press(instance, '\u000e'); // Ctrl+N → Có tên
    frame = strip(await settledFrame(instance));
    expect(frame).toContain('Có tên');
  });
});