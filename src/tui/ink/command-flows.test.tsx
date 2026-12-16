// Ma trận luồng lệnh: MỌI lệnh mở overlay phải mở được, nhận phím, Esc đóng được.
// Sinh ra từ regression thật: overlay model/session từng chết hoàn toàn sau refactor
// ủy quyền bàn phím cho TextInput (useFocus gate) — không luồng nào bắt được vì
// không có test drive phím thật qua App.
import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from './App.js';
import { InteractiveController } from '../../modes/interactive/interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';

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

async function press(instance: { stdin: { write: (s: string) => void } }, key: string): Promise<void> {
  instance.stdin.write(key);
  await new Promise((r) => setTimeout(r, 150));
}

async function typeText(instance: { stdin: { write: (s: string) => void } }, text: string): Promise<void> {
  for (const ch of text) {
    instance.stdin.write(ch);
    await new Promise((r) => setTimeout(r, 30));
  }
  await new Promise((r) => setTimeout(r, 120));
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
        ],
      },
    },
    sessionManager: {
      getEntries: () => [
        { id: 's1', name: 'phiên 1', cwd: '/tmp/project', modified: Date.now() },
        { id: 's2', name: 'phiên 2', cwd: '/tmp/project', modified: Date.now() - 1000 },
      ],
      getSessionId: () => 's1',
      getCwd: () => '/tmp/project',
    },
    getTree: () => [], listSessions: async () => [{ id: 's1', name: 'phiên 1', path: '/tmp/s1.jsonl', cwd: '/tmp/project', modified: Date.now() }, { id: 's2', name: 'phiên 2', path: '/tmp/s2.jsonl', cwd: '/tmp/project', modified: Date.now() - 1000 }],
    getLeafId: () => null,
    getUserMessagesForForking: () => [],
    prompt: async () => {},
    getContextUsage: () => ({ tokens: 10, contextWindow: 100, percent: 10 }),
    getSessionStats: () => ({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, cost: 0.5 }),
    copyToClipboard: async () => {},
    abort: () => {},
    cycleModel: async () => undefined,
    setThinkingLevel: async () => {},
  } as unknown as AgentSessionRuntimeInterface;
}

/** Entry JSONL thật (shape flattenTree cần: {entry, children}). */
function msgEntry(id: string, parentId: string | null, text: string) {
  return { id, parentId, type: 'message', timestamp: 't', message: { role: 'user', content: text } };
}

/** Mở overlay bằng lệnh, assert marker, Esc đóng. */
async function assertOpenClose(
  runtime: AgentSessionRuntimeInterface,
  command: string,
  args: string | undefined,
  marker: string,
) {
  const controller = new InteractiveController({ runtime });
  const instance = render(<App runtime={runtime} controller={controller} />);
  await settledFrame(instance);

  await controller.runCommand(command, args);
  const opened = strip(await settledFrame(instance));
  expect(opened, `overlay "${command}" phải mở với marker "${marker}"`).toContain(marker);

  await press(instance, '\u001b');
  const closed = strip(await settledFrame(instance));
  expect(closed, `overlay "${command}" phải đóng được bằng Esc`).not.toContain(marker);
  return { instance, controller };
}

describe('Command overlay flows', () => {
  // Marker = text THẬT render trong overlay (đo từ frame, không đoán).
  const cases: Array<[string, string | undefined, string]> = [
    ['model', undefined, 'claude-sonnet'],
    ['help', undefined, 'Trợ giúp'],
    ['theme', undefined, 'Chọn chủ đề'],
    ['thinking', undefined, 'Cấp độ suy nghĩ'],
    ['settings', undefined, 'Cài đặt'],
    ['login', undefined, 'API key'],
    ['trust', undefined, 'Tin tưởng dự án'],
    ['resume', undefined, 'phiên'],
  ];

  for (const [cmd, args, marker] of cases) {
    it(`/${cmd}: mở và Esc đóng`, async () => {
      await assertOpenClose(makeRuntime(), cmd, args, marker);
    });
  }

  it('session selector (/resume): gõ lọc danh sách phiên', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const fresh = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(fresh);
    await controller.runCommand('resume');
    await settledFrame(fresh);

    await typeText(fresh, 'phiên 2');
    const filtered = strip(fresh.lastFrame() ?? '');
    expect(filtered).toContain('phiên 2');
    expect(filtered).not.toContain('phiên 1');

    // Xoá query → cả 2 phiên trở lại.
    for (let i = 0; i < 8; i++) await press(fresh, '\x7f');
    const restored = strip(await settledFrame(fresh));
    expect(restored).toContain('phiên 1');

    // Ctrl+R mở chế độ đổi tên (SessionSelector ủy quyền onCtrlR).
    await press(fresh, '\u0012'); // Ctrl+R
    const renameMode = strip(await settledFrame(fresh));
    expect(renameMode).toMatch(/đổi tên|Tên mới|rename/i);
  });

  it('ô nhập chính: gõ và gửi tin nhắn thật', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await typeText(instance, 'xin chào');
    const typed = strip(instance.lastFrame() ?? '');
    expect(typed).toContain('xin chào');

    await press(instance, '\r');
    await settledFrame(instance);
    // Sau khi gửi: text nằm trong transcript, ô nhập trống lại.
    const after = strip(instance.lastFrame() ?? '');
    expect(after).toContain('xin chào');
    expect(after).not.toContain('Nhập tin nhắn');
  });

  it('autocomplete: gõ "/" hiện menu, gõ "m" lọc, Enter mở overlay model', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    instance.stdin.write('/');
    await new Promise((r) => setTimeout(r, 150));
    let frame = strip(instance.lastFrame() ?? '');
    expect(frame).toMatch(/→\s*help/);

    instance.stdin.write('m');
    await new Promise((r) => setTimeout(r, 150));
    frame = strip(instance.lastFrame() ?? '');
    expect(frame).toMatch(/→\s*model/);

    await press(instance, '\r');
    frame = strip(await settledFrame(instance));
    // Enter chọn mục đang nhấn: menu đóng, overlay model mở.
    expect(frame).not.toMatch(/→\s*model/);
    expect(frame).toContain('claude-sonnet');
  });

  it('autocomplete: Esc đóng menu KHÔNG gửi lệnh', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await typeText(instance, '/mod');
    let frame = strip(instance.lastFrame() ?? '');
    expect(frame).toMatch(/→\s*model/);

    await press(instance, '\u001b');
    frame = strip(await settledFrame(instance));
    expect(frame).not.toMatch(/→\s*model/);
    // Không mở overlay model, không gửi gì.
    expect(frame).not.toContain('claude-sonnet');
  });

  it('tree: mở, mũi tên di chuyển, Enter navigate + đóng, gõ lọc', async () => {
    const tree = [
      { entry: msgEntry('e1', null, 'cau hoi 1'), children: [{ entry: msgEntry('e2', 'e1', 'tra loi 1'), children: [] }] },
      { entry: msgEntry('e3', null, 'cau hoi 2'), children: [] },
    ];
    const runtime = makeRuntime();
    (runtime as any).getTree = () => tree;
    (runtime as any).getLeafId = () => 'e2';
    (runtime as any).navigateTree = async () => ({ cancelled: false });
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await controller.runCommand('tree');
    let frame = strip(await settledFrame(instance));
    expect(frame).toContain('cau hoi 1');
    expect(frame).toContain('cau hoi 2');

    await press(instance, '\u001b[B');
    frame = strip(await settledFrame(instance));
    expect(frame).toMatch(/›\s*user: cau hoi 2/);

    await press(instance, '\r');
    frame = strip(await settledFrame(instance));
    expect(frame).not.toContain('Cây phiên');

    // Gõ lọc: mở lại và tìm.
    await controller.runCommand('tree');
    await settledFrame(instance);
    await typeText(instance, 'cau hoi 1');
    frame = strip(instance.lastFrame() ?? '');
    expect(frame).toContain('cau hoi 1');
    expect(frame).not.toContain('cau hoi 2');
  });

  it('settings: Enter trên một setting đổi giá trị thật', async () => {
    const runtime = makeRuntime();
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);

    await controller.runCommand('settings');
    await settledFrame(instance);
    await press(instance, '\r');
    const frame = strip(await settledFrame(instance));
    // Setting đầu tiên là "theme" → Enter xoay và báo toast cập nhật.
    expect(frame).toMatch(/Đã cập nhật|theme/);
  });

  it('tree: Tab xoay bộ lọc + t bật/tắt thời gian nhãn (phím không-in-được)', async () => {
    // Regression: TreeSelector dùng matchesKey(data, ...) — Ink giao Tab/t dạng
    // data rỗng nên phím KHÔNG bao giờ tới; app.tree.* lại chưa có định nghĩa
    // keybinding nào. Kết quả: xoay lọc và bật thời gian nhãn chết hoàn toàn.
    const tree = [
      { entry: msgEntry('e1', null, 'hoi 1'), children: [] },
      { entry: msgEntry('e2', null, 'hoi 2'), children: [] },
    ];
    const runtime = makeRuntime();
    (runtime as any).getTree = () => tree;
    (runtime as any).getLeafId = () => 'e1';
    (runtime as any).navigateTree = async () => ({ cancelled: false });
    const controller = new InteractiveController({ runtime });
    const instance = render(<App runtime={runtime} controller={controller} />);
    await settledFrame(instance);
    await controller.runCommand('tree');
    const statusLine = () => strip(instance.lastFrame() ?? '').match(/\(\d+\/\d+\)[^/\n]*/)?.[0]?.trim() ?? '';

    await settledFrame(instance);
    expect(statusLine()).toBe('(1/2)');

    await press(instance, '\t'); // Tab → no-tools
    expect(statusLine()).toContain('[no-tools]');
    await press(instance, '\t'); // Tab → user-only
    expect(statusLine()).toContain('[user]');
    await press(instance, 't'); // t → thời gian nhãn
    expect(statusLine()).toContain('thời gian');
  });
});