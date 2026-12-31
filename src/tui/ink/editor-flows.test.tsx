// Editor flows qua App thật: đa dòng (backslash continuation), history, bash mode,
// @file autocomplete. Drive phím thật như terminal (từng ký tự), assert kết quả nghiệp vụ.
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from './App.js';
import { InteractiveController } from '../../modes/interactive/interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getKeybindings, setKeybindings } from './core/Keybindings.js';
import { KeybindingsManager } from './core/Keybindings.js';
import { TUI_KEYBINDINGS } from './core/Keybindings.js';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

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

async function typeText(instance: { stdin: { write: (s: string) => void } }, text: string): Promise<void> {
  for (const ch of text) {
    instance.stdin.write(ch);
    await new Promise((r) => setTimeout(r, 30));
  }
  await new Promise((r) => setTimeout(r, 100));
}

async function press(instance: { stdin: { write: (s: string) => void } }, key: string): Promise<void> {
  instance.stdin.write(key);
  await new Promise((r) => setTimeout(r, 150));
}

function makeRuntime() {
  return {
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
    },
    settings: { getTheme: () => 'dark' },
    services: { modelRegistry: { getAll: () => [{ id: 'gpt-4o', provider: 'openai', name: 'GPT-4o' }] } },
    sessionManager: { getEntries: () => [], getSessionId: () => 's1', getCwd: () => '/tmp/project' } as any,
    getTree: () => [],
    getLeafId: () => null,
    getUserMessagesForForking: () => [],
    listSessions: async () => [],
    getPathSuggestions: async (prefix: string) =>
      ['README.md', 'package.json', 'src/index.ts'].filter((p) => p.toLowerCase().includes(prefix.toLowerCase())).map((p) => ({ value: p, label: p })),
    getCwd: () => '/tmp/project',
    prompt: async () => {},
    getContextUsage: () => ({ tokens: 10, contextWindow: 100, percent: 10 }),
    getSessionStats: () => ({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, cost: 0.5 }),
    copyToClipboard: async () => {},
    abort: () => {},
    cycleModel: async () => undefined,
    setThinkingLevel: async () => {},
  } as unknown as AgentSessionRuntimeInterface;
}

const countOf = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

function spySendMessage(controller: InteractiveController): string[] {
  const sent: string[] = [];
  const orig = controller.sendMessage.bind(controller);
  (controller as any).sendMessage = async (t: string) => { sent.push(t); return orig(t); };
  return sent;
}

/** History không bind sẵn (như pi-mono: user tự bind) — test bind Alt+Up/Alt+Down
 *  (Ctrl+P/N đã bị app action "cycle model" chiếm — không dùng được). */
function bindHistoryKeys(): void {
  const mgr = getKeybindings();
  mgr.setUserBindings({
    'tui.editor.historyPrevious': 'alt+up',
    'tui.editor.historyNext': 'alt+down',
  } as any);
}

afterEach(() => {
  setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS));
});

describe('Editor flows', () => {
  it('đa dòng: "\\" cuối dòng + Enter = xuống dòng, gửi 1 tin nhứn đa dòng', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const sent = spySendMessage(controller);
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await typeText(instance, 'dong A');
    await press(instance, '\\');
    await press(instance, '\r'); // "\" cuối dòng → newline, KHÔNG gửi
    expect(sent).toEqual([]);
    await typeText(instance, 'dong B');
    let frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('dong A');
    expect(frame).toContain('dong B');

    await press(instance, '\r');
    frame = strip(await settledFrame(instance));
    expect(sent).toEqual(['dong A\ndong B']);
    // Ô nhập trống lại sau khi gửi.
    expect(frame).not.toContain('Nhập tin nhắn');
  });

  it('history: Ctrl+P/Ctrl+N (đã bind) duyệt lịch sử và khôi phục draft', async () => {
    bindHistoryKeys();
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    spySendMessage(controller);
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await typeText(instance, 'tin nhan A');
    await press(instance, '\r');
    await settledFrame(instance);
    await typeText(instance, 'tin nhan B');
    await press(instance, '\r');
    await settledFrame(instance);

    // Draft đang gõ dở trước khi duyệt lịch sử.
    await typeText(instance, 'draft chua gui');
    let frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('draft chua gui');

    await press(instance, '\u001b\u005b\u0031\u003b\u0033\u0041'); // Alt+Up → mục mới nhất (B)
    frame = strip(instance.lastFrame() ?? '');
    expect(countOf(frame, 'tin nhan B')).toBe(2); // transcript + editor
    // Draft đã được cất (không còn hiện) — khôi phục khi duyệt hết lịch sử.
    expect(countOf(frame, 'draft chua gui')).toBe(0);

    await press(instance, '\u001b\u005b\u0031\u003b\u0033\u0041'); // Alt+Up → mục cũ hơn (A)
    frame = strip(instance.lastFrame() ?? '');
    expect(countOf(frame, 'tin nhan A')).toBe(2);

    await press(instance, '\u001b\u005b\u0031\u003b\u0033\u0042'); // Alt+Down → quay lại B
    frame = strip(instance.lastFrame() ?? '');
    expect(countOf(frame, 'tin nhan B')).toBe(2);

    await press(instance, '\u001b\u005b\u0031\u003b\u0033\u0042'); // Alt+Down → khôi phục draft
    frame = strip(instance.lastFrame() ?? '');
    expect(countOf(frame, 'draft chua gui')).toBe(1); // draft chưa từng gửi nên chỉ có ở editor
  });

  it('bash mode: dòng bắt đầu "!" gửi lệnh shell với tiền tố !', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const sent = spySendMessage(controller);
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await typeText(instance, '!echo xin chao');
    await press(instance, '\r');
    expect(sent).toEqual(['!echo xin chao']);
  });

  it('@file autocomplete: gõ tiền tố lọc gợi ý đường dẫn (fs thật)', async () => {
    // Controller quét fs THẬT qua runtime.cwd (nodePathSuggestions) — stub bằng
    // tmpdir có file thật (X.md §25: stub external system bằng thứ thật).
    const tmp = join(tmpdir(), `picro-at-file-${Date.now()}`);
    mkdirSync(join(tmp, 'src'), { recursive: true });
    writeFileSync(join(tmp, 'README.md'), '# readme');
    writeFileSync(join(tmp, 'package.json'), '{}');
    writeFileSync(join(tmp, 'src', 'index.ts'), 'export {};');

    const runtime = makeRuntime();
    (runtime as any).cwd = tmp;
    const controller = new InteractiveController({ runtime });
    spySendMessage(controller);
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    instance.stdin.write('@');
    await new Promise((r) => setTimeout(r, 600));
    await typeText(instance, 'R');
    await new Promise((r) => setTimeout(r, 600));
    let frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('README.md');
    expect(frame).not.toContain('package.json');

    await press(instance, '\u007f'); // xoá 'R', giữ lại '@'
    await typeText(instance, 'src');
    await new Promise((r) => setTimeout(r, 600));
    frame = strip(instance.lastFrame() ?? '');
    // nodePathSuggestions liệt kê theo thành phần path (không đệ quy):
    // 'src' khớp thư mục src/.
    expect(frame).toContain('src/');
    expect(frame).not.toContain('README.md');

    rmSync(tmp, { recursive: true, force: true });
  });
});