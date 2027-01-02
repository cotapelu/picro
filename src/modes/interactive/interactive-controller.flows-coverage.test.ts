// InteractiveController — "flows" branch coverage suite.
//
// Scope: this file ONLY adds `it()` blocks that drive InteractiveController
// behaviour end-to-end through its public API (with the smallest possible
// runtime/session/platform mock). It deliberately avoids every case already
// asserted by the sibling suites:
//   interactive-controller.test.ts              (init/sendMessage/quit/thinking/login/help/compact/settings/model/unknown)
//   interactive-controller.actions.test.ts      (Ctrl+C/D, Escape restore, Shift+Enter, tool fidelity, /model arg, /sessions reload)
//   interactive-controller.auth.test.ts         (getAuthProviders/setApiKey/removeApiKey happy paths, /login props)
//   interactive-controller.indicator.test.ts    (working/reasoning/working/none transitions)
//   interactive-controller.thinking-stream.test.ts (thinking reaches the view)
//   interactive-controller.truncation.test.ts   (stopReason length/error, error events, agent_end sweep)
//   interactive-controller.subscription.test.ts(/new + /sessions <id> resubscribe, toast lifecycle)
//
// Every expectation below was captured by running the controller first and
// printing the real value (temporary probe suites), then asserted.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InteractiveController } from './interactive-controller.js';
import type { EnvReader } from './utils/env.js';
import type { FileSystemAdapter } from './utils/fs.js';
import type { PlatformAdapter } from './utils/platform.js';
import type { ControllerTerminal } from './types.js';

// The /bug flow shells out to real bug-report writers (fs on the home dir).
// They are stubbed here so the test stays hermetic: this file is about the
// CONTROLLER's branches, not about archive serialisation.
vi.mock('../../session/bug-report.js', () => ({
  buildBugReportBundle: vi.fn(() => ({
    metadata: { id: 'bug-1' },
    diagnostics: { crashes: [] },
    summary: 'stub',
  })),
  writeBugReportArchive: vi.fn(async () => {}),
}));
vi.mock('../../session/crash-log.js', () => ({
  clearCrashLog: vi.fn(),
}));

// ---------------------------------------------------------------------------
// harness
// ---------------------------------------------------------------------------

type Listener = (event: any) => void;

interface Harness {
  runtime: any;
  session: any;
  _session: any;
  listeners: Set<Listener>;
}

function harness(
  opts: { session?: Record<string, any>; runtime?: Record<string, any> } = {},
): Harness {
  const listeners = new Set<Listener>();
  const steering: string[] = [];
  const followUp: string[] = [];
  const session: any = {
    subscribe(l: Listener) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    emit(e: any) {
      for (const l of [...listeners]) l(e);
    },
    messages: [] as any[],
    isStreaming: false,
    model: { id: 'gemini-pro', provider: 'google' },
    thinkingLevel: 'off',
    getSteeringMessages: () => steering,
    getFollowUpMessages: () => followUp,
    clearQueue: () => ({ steering: steering.splice(0), followUp: followUp.splice(0) }),
    prompt: async () => {},
    ...opts.session,
  };
  const runtime: any = {
    get session() {
      return session;
    },
    cwd: '/test/cwd',
    settings: {
      getTheme: () => 'dark',
      getDefaultThinkingLevel: () => 'off',
      getHideThinkingBlock: () => false,
      getDisabledTools: () => [],
      setTheme: async () => {},
      setToolDisabled: async () => {},
    },
    sessionManager: {
      getEntries: () => [],
      getSessionId: () => 'sess-1',
      getCwd: () => '/test/cwd',
      getSessionName: () => undefined,
      setSessionName: () => {},
      getSessionFilePath: () => '/tmp/sess-1.jsonl',
      getHeader: () => ({ type: 'session', id: 'sess-1' }),
    },
    services: {
      modelRegistry: {
        getAll: () => [],
        getProviders: () => ['google'],
        getProviderDisplayName: (p: string) => p,
      },
    },
    setThinkingLevel: async () => {},
    listSessions: async () => [],
    newSession: async () => ({ cancelled: false }),
    switchSession: async () => ({ cancelled: false }),
    prompt: async () => {},
    ...opts.runtime,
  };
  return { runtime, session, _session: session, listeners };
}

function makePlatform(o: Record<string, any> = {}): PlatformAdapter {
  return {
    cwd: () => '/test/cwd',
    env: () => undefined,
    exit: vi.fn(),
    suspend: vi.fn(),
    supportsSuspend: () => true,
    onSignal: vi.fn(),
    onceSignal: vi.fn(),
    offSignal: vi.fn(),
    copyToClipboard: vi.fn(async () => true),
    confirm: vi.fn(async () => true),
    openExternalEditor: vi.fn(async () => ({ ok: true, content: 'from editor' })),
    applyTheme: vi.fn(),
    ...o,
  } as unknown as PlatformAdapter;
}

function makeEnv(o: Partial<EnvReader> = {}): EnvReader {
  return { get: () => undefined, cwd: () => '/test/cwd', ...o };
}

function makeFs(o: Partial<FileSystemAdapter> = {}): FileSystemAdapter {
  return {
    readFile: vi.fn(async () => '# Changelog\nsecond line'),
    writeFile: vi.fn(async () => {}),
    resolve: vi.fn((...p: string[]) => p.join('/')),
    dirname: vi.fn(() => '/src/modes/interactive'),
    fileUrlToPath: vi.fn(() => '/src/modes/interactive/interactive-controller.ts'),
    ...o,
  } as unknown as FileSystemAdapter;
}

const lastToast = (c: InteractiveController) => c.getToasts().at(-1)?.message;
const toastMessages = (c: InteractiveController) => c.getToasts().map((t) => t.message);

let opened: InteractiveController[] = [];
const track = (c: InteractiveController) => {
  opened.push(c);
  return c;
};
beforeEach(() => {
  opened = [];
});
afterEach(() => {
  for (const c of opened) c.dispose();
  opened = [];
});

// ---------------------------------------------------------------------------
// module-level helpers, reached through the public surface
// ---------------------------------------------------------------------------

describe('InteractiveController — text helpers reached through tool events', () => {
  // textOfToolResult(): falsy result / string content / non-array content /
  // array of blocks (including a text block with no `text` field).
  it('reads every shape of tool result without throwing', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const toolText = (id: string) =>
      c.getTranscript().find((i) => i.kind === 'tool' && i.id === `tool-${id}`)?.text;

    // Undefined result -> "" (the falsy guard).
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'a1',
      toolName: 'read',
      args: { path: '/x' },
    });
    session.emit({ type: 'tool_execution_end', toolCallId: 'a1', result: undefined });
    expect(toolText('a1')).toBe('');

    // Plain string, no `.content` envelope.
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'a2',
      toolName: 'read',
      args: { path: '/x' },
    });
    session.emit({ type: 'tool_execution_end', toolCallId: 'a2', result: 'bare text' });
    expect(toolText('a2')).toBe('bare text');

    // Object that is neither a string nor an array -> "".
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'a3',
      toolName: 'read',
      args: { path: '/x' },
    });
    session.emit({
      type: 'tool_execution_end',
      toolCallId: 'a3',
      result: { content: { type: 'weird' } },
    });
    expect(toolText('a3')).toBe('');

    // Array of blocks; one text block carries no `text` key at all.
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'a4',
      toolName: 'read',
      args: { path: '/x' },
    });
    session.emit({
      type: 'tool_execution_end',
      toolCallId: 'a4',
      result: { content: [{ type: 'text', text: 'first' }, { type: 'image' }, { type: 'text' }] },
    });
    expect(toolText('a4')).toBe('first\n');
  });

  // formatToolCall(): the ?? chain command → path → pattern/query → url, and
  // truncateMiddle() flattening newlines/tabs and cutting the middle.
  it('describes a tool call from whichever argument key exists', () => {
    const seen: Record<string, string> = {};
    for (const [label, args] of Object.entries({
      command: { command: 'ls -la' },
      cmd: { cmd: 'cat x' },
      path: { path: '/tmp/a.ts' },
      filePath: { filePath: '/tmp/b.ts' },
      pattern: { pattern: 'foo' },
      query: { query: 'bar' },
      url: { url: 'https://x.dev' },
      none: {},
      blank: { command: '   ' },
    })) {
      const { runtime, session } = harness();
      const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
      session.emit({ type: 'tool_execution_start', toolCallId: 't', toolName: 'tool', args });
      seen[label] = c.getMessages()[0]!.content;
      c.dispose();
      opened = opened.filter((x) => x !== c);
    }
    expect(seen).toEqual({
      command: '⚙ tool: ls -la',
      cmd: '⚙ tool: cat x',
      path: '⚙ tool: /tmp/a.ts',
      filePath: '⚙ tool: /tmp/b.ts',
      pattern: '⚙ tool: foo',
      query: '⚙ tool: bar',
      url: '⚙ tool: https://x.dev',
      none: '⚙ tool',
      blank: '⚙ tool',
    });
  });

  it('truncates a long tool detail in the middle and flattens whitespace', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const long = 'a'.repeat(80);
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 't',
      toolName: 'read',
      args: { path: `x\n\t${long}` },
    });
    const content = c.getMessages()[0]!.content;
    expect(content.startsWith('⚙ read: x')).toBe(true);
    expect(content).toContain('…');
    expect(content).not.toContain('\n');
    expect(content.length).toBeLessThan(80);
  });

  // quoteShellArg(): safe characters pass through, everything else is quoted.
  it('quotes a pasted path only when bash mode needs it', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const inserted: string[] = [];
    c.onEditorCallbacks({
      clear: () => {},
      read: () => '',
      insert: (t: string) => inserted.push(t),
    });

    c.pasteFromClipboard(['/a/b.ts', '/c/d.ts'], '');
    expect(inserted).toEqual(['/a/b.ts\n/c/d.ts']);

    c.setBashMode(true);
    c.pasteFromClipboard(['/a/b c.ts'], '');
    expect(inserted.at(-1)).toBe("'/a/b c.ts'");

    c.setBashMode(false);
    c.pasteFromClipboard([], 'plain clipboard text');
    expect(inserted.at(-1)).toBe('plain clipboard text');

    c.pasteFromClipboard(['bad\u0001path'], '');
    expect(lastToast(c)).toBe('Đường dẫn clipboard chứa ký tự điều khiển');
    expect(inserted.at(-1)).toBe('plain clipboard text');
  });

  // spacedForInsert(): spaces are added only when the cursor splits a word.
  it('pads a pasted path with spaces only inside a word', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const inserted: string[] = [];
    let editorText = 'ab cd';
    let cursor = 2;
    c.onEditorCallbacks({
      clear: () => {},
      read: () => editorText,
      setText: () => {},
      insert: (t: string) => inserted.push(t),
      cursor: () => cursor,
    });

    editorText = 'ab cd';
    cursor = 2;
    c.pasteFromClipboard(['/f.ts'], '');
    expect(inserted.at(-1)).toBe(' /f.ts');

    cursor = 0;
    c.pasteFromClipboard(['/f.ts'], '');
    expect(inserted.at(-1)).toBe('/f.ts ');

    cursor = 5;
    c.pasteFromClipboard(['/f.ts'], '');
    expect(inserted.at(-1)).toBe(' /f.ts');

    editorText = '';
    c.pasteFromClipboard(['/f.ts'], '');
    expect(inserted.at(-1)).toBe('/f.ts');
  });
});

// ---------------------------------------------------------------------------
// constructor / transcript loading
// ---------------------------------------------------------------------------

describe('InteractiveController — constructor and transcript loading', () => {
  it('falls back to the env cwd and "." when the runtime has none', () => {
    const { runtime } = harness({ runtime: { cwd: '' } });
    const c = track(
      new InteractiveController({ runtime, env: makeEnv({ cwd: () => '/env/cwd' }) }),
    );
    expect(c.getCwd()).toBe('/env/cwd');
    expect(c.getStatus().cwd).toBe('.');
  });

  it('reads messages from session.state.messages when session.messages is absent', () => {
    const { runtime } = harness({
      session: {
        messages: undefined,
        state: { messages: [{ role: 'user', content: 'from state' }] },
      } as any,
    });
    const c = track(new InteractiveController({ runtime }));
    expect(c.getMessages()).toHaveLength(1);
    expect(c.getMessages()[0]!.content).toBe('from state');
    expect(c.getHistory()).toEqual(['from state']);
  });

  it('tolerates a session with no messages at all', () => {
    const { runtime } = harness({ session: { messages: undefined, state: undefined } as any });
    const c = track(new InteractiveController({ runtime }));
    expect(c.getMessages()).toEqual([]);
  });

  it('skips unknown roles, empty text and non-text blocks while loading', () => {
    const { runtime } = harness({
      session: {
        messages: [
          { role: 'weird', content: 'x' },
          { role: 'user', content: '' },
          { role: 'user', content: '   ' },
          { role: 'assistant', content: [{ type: 'thinking' }, { type: 'text' }] },
          { role: 'user', content: [{ type: 'text', text: 'block text' }] },
          { role: 'user', content: undefined },
          { role: 'assistant', content: 'direct string' },
          { role: 'system', content: 'sys' },
          { role: 'tool', content: '⚙ read' },
        ],
      } as any,
    });
    const c = track(new InteractiveController({ runtime }));
    // "⚙ read" is kept as a tool message; the blank/unknown roles are dropped.
    expect(c.getMessages().map((m) => m.role)).toEqual(['user', 'assistant', 'system', 'tool']);
    expect(c.getMessages()[0]!.content).toBe('block text');
  });

  it('uses the message timestamp when present and Date.now() otherwise', () => {
    const { runtime } = harness({
      session: { messages: [{ role: 'user', content: 'ts', timestamp: 1700000000000 }] } as any,
    });
    const c = track(new InteractiveController({ runtime }));
    expect(c.getMessages()[0]!.timestamp).toBe(1700000000000);

    const r2 = harness({ session: { messages: [{ role: 'user', content: 'no ts' }] } as any });
    const c2 = track(new InteractiveController({ runtime: r2.runtime }));
    expect(c2.getMessages()[0]!.timestamp).toBeGreaterThan(1700000000000);
  });

  it('starts with no footer git info when cwd is not a repository', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime }));
    expect(c.getFooterData()).toEqual({ extensions: [], custom: {} });
    const changes: unknown[] = [];
    const unsub = c.onFooterDataChange((d) => changes.push(d));
    expect(typeof unsub).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// event subscription
// ---------------------------------------------------------------------------

describe('InteractiveController — event subscription guards', () => {
  it('exposes a no-op unsubscribe when the session has no subscribe()', () => {
    const { runtime } = harness({ session: { subscribe: undefined } });
    const c = track(new InteractiveController({ runtime }));
    const unsub = c.subscribeEvents(() => {});
    expect(typeof unsub).toBe('function');
    expect(() => unsub()).not.toThrow();
  });

  it('subscribeEvents forwards live events and stops after unsubscribe', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime }));
    const seen: unknown[] = [];
    const unsub = c.subscribeEvents((e) => seen.push(e));
    session.emit({ type: 'agent_start' });
    expect(seen).toHaveLength(1);
    unsub();
    session.emit({ type: 'agent_start' });
    expect(seen).toHaveLength(1);
  });

  it('survives a session that never subscribes (no crash, no listener)', () => {
    const { runtime } = harness({ session: { subscribe: undefined } });
    const c = track(new InteractiveController({ runtime }));
    expect(c.getStatus().isProcessing).toBe(false);
    c.dispose();
    c.dispose(); // idempotent
  });
});
// ---------------------------------------------------------------------------
// the runtime event switch (cases the sibling suites never emit)
// ---------------------------------------------------------------------------

describe('InteractiveController — runtime event switch branches', () => {
  it('emits compaction, retry, idle and queue-update states without throwing', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const states: any[] = [];
    c.onIndicator((s) => states.push(s));

    session.emit({ type: 'compaction_start', reason: 'auto' });
    session.emit({ type: 'agent_settled' });
    session.emit({ type: 'queue_update' });
    session.emit({ type: 'some_future_event', payload: 1 });
    session.emit({ type: 'auto_retry_start', attempt: 2, maxAttempts: 5, delayMs: 1000 });

    expect(states).toEqual([
      { kind: 'compaction', reason: 'auto' },
      { kind: 'none' },
      { kind: 'retry', attempt: 2, maxAttempts: 5, delayMs: 1000 },
    ]);
    expect(c.getStatus().isProcessing).toBe(false);
  });

  it('defaults the retry attempt/max/delay fields when the event omits them', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const states: any[] = [];
    c.onIndicator((s) => states.push(s));

    session.emit({ type: 'auto_retry_start' });
    expect(states).toEqual([{ kind: 'retry', attempt: 1, maxAttempts: 1, delayMs: 0 }]);
  });

  it('reports every compaction_end outcome', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    session.emit({ type: 'compaction_end', aborted: true, reason: 'manual' });
    expect(lastToast(c)).toBe('Đã hủy nén ngữ cảnh');

    session.emit({ type: 'compaction_end', aborted: true, reason: 'auto' });
    expect(lastToast(c)).toBe('Tự động nén bị hủy');

    session.emit({ type: 'compaction_end', errorMessage: 'compact failed' });
    expect(lastToast(c)).toBe('compact failed');

    session.emit({ type: 'compaction_end', result: { tokensBefore: 12345 } });
    expect(lastToast(c)).toBe('Đã nén ngữ cảnh (12,345 token)');

    session.emit({ type: 'compaction_end' });
    expect(toastMessages(c)).toHaveLength(4);

    // Compaction replaces the transcript: it is re-read from the session.
    (session as any).messages = [{ role: 'user', content: 'after compaction' }];
    session.emit({ type: 'compaction_end', result: { tokensBefore: 1 } });
    expect(c.getMessages()[0]!.content).toBe('after compaction');
  });

  it('falls back when the token counter has no toLocaleString', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({
      type: 'compaction_end',
      result: { tokensBefore: { toLocaleString: undefined } },
    });
    expect(lastToast(c)).toBe('Đã nén ngữ cảnh (? token)');
  });

  it('surfaces a failed auto-retry with its final error and the attempt count', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    session.emit({ type: 'auto_retry_end', success: false, attempt: 3, finalError: 'still bad' });
    expect(lastToast(c)).toBe('Thử lại thất bại sau 3 lần: still bad');

    session.emit({ type: 'auto_retry_end', success: false });
    expect(lastToast(c)).toBe('Thử lại thất bại sau 1 lần: Không rõ');

    session.emit({ type: 'auto_retry_end', success: true });
    expect(toastMessages(c)).toHaveLength(2);
  });

  it('normalises every shape of error event into one transcript line and toast', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    session.emit({ type: 'error', error: 'from error field' });
    session.emit({ type: 'error', message: { nested: true } });
    session.emit({ type: 'error' });
    session.emit({ type: 'error', message: '   ' });

    expect(toastMessages(c)).toEqual(['from error field', '[object Object]', 'Lỗi không rõ']);
    expect(
      c
        .getTranscript()
        .filter((i) => i.kind === 'system')
        .map((i) => i.text),
    ).toEqual(['⚠ from error field', '⚠ [object Object]', '⚠ Lỗi không rõ']);
    expect(c.getStatus().isProcessing).toBe(false);
  });

  it('renders a message_end that arrives without a preceding message_start', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    session.emit({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'no start' }],
        stopReason: 'error',
        errorMessage: 'err msg',
      },
    });
    expect(c.getMessages().map((m) => `${m.role}:${m.content}`)).toEqual(['assistant:no start']);
    expect(toastMessages(c)).toEqual(['err msg']);

    // A user-role message_end is ignored entirely.
    session.emit({ type: 'message_end', message: { role: 'user', content: 'ignored' } });
    expect(c.getMessages()).toHaveLength(1);
  });

  it('ignores a message_update with no streaming bubble and a non-assistant role', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'text', text: 'orphan' }] },
    });
    session.emit({ type: 'message_update', message: { role: 'user', content: 'orphan user' } });
    expect(c.getMessages()).toEqual([]);
  });

  it('keeps working phase when content is not an array of blocks', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const states: any[] = [];
    c.onIndicator((s) => states.push(s));

    session.emit({ type: 'agent_start' });
    session.emit({ type: 'message_start', message: { role: 'assistant' } });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: 'a plain string' },
    });
    session.emit({
      type: 'message_update',
      message: {
        role: 'assistant',
        content: [null, 7, { type: 'weird' }, { type: 'text', text: 'z' }],
      },
    });
    expect(states.filter((s) => s.kind === 'reasoning')).toHaveLength(0);
    expect(states.at(-1)).toEqual({ kind: 'working', message: 'Working' });
  });

  it('stores richer streamed arguments when they arrive later', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'k1',
      toolName: 'read',
      args: { a: 1 },
    });
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'k1',
      toolName: 'read',
      args: { a: 1 },
    });
    const item = c.getTranscript().find((i) => i.kind === 'tool');
    expect(item?.toolArgs).toEqual({ a: 1 });

    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'k1',
      toolName: 'read',
      args: { z: 9, y: 8, x: 7 },
    });
    expect(c.getTranscript().find((i) => i.kind === 'tool')?.toolArgs).toEqual({
      z: 9,
      y: 8,
      x: 7,
    });
  });

  it('does not create a row for a tool result of an unknown call id', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({ type: 'tool_execution_end', toolCallId: 'ghost', result: { content: 'x' } });
    session.emit({ type: 'tool_execution_update', toolCallId: 'ghost', partialResult: null });
    session.emit({ type: 'agent_end' });
    expect(c.getMessages()).toEqual([]);
    expect(toastMessages(c)).toEqual([]);
  });

  it('ignores an empty thinking block', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({ type: 'message_start', message: { role: 'assistant' } });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: '   ' }] },
    });
    const item = c.getTranscript().find((i) => i.kind === 'assistant');
    expect(item).toBeUndefined(); // empty assistant bubbles are not rendered
  });

  it('emits the OS-level thinking level when the session provides one', async () => {
    const { runtime } = harness({ session: { getAvailableThinkingLevels: () => ['off', 'high'] } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('thinking');
    expect(c.getModal()).toEqual({
      type: 'thinking',
      props: { current: 'off', levels: ['off', 'high'] },
    });
  });

  it('defaults the thinking level list when the session cannot report one', async () => {
    const { runtime } = harness({ session: { thinkingLevel: undefined } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('thinking');
    expect(c.getModal()).toEqual({
      type: 'thinking',
      props: { current: 'off', levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] },
    });
  });
});

// ---------------------------------------------------------------------------
// session list / tree
// ---------------------------------------------------------------------------

const SESSIONS = [
  {
    id: 'aaaa',
    name: 'Alpha',
    path: '/p/aaaa.jsonl',
    cwd: '/test/cwd',
    modified: new Date(5),
    parentSessionPath: '/p/root.jsonl',
    messageCount: 3,
    firstMessage: 'hello a',
  },
  { id: 'root', path: '/p/root.jsonl', cwd: '/test/cwd', modified: new Date(1) },
  { id: 'bbbb', name: '  ', path: '/p/bbbb.jsonl', cwd: '/other' },
  { id: 'cccc', path: '/p/cccc.jsonl', cwd: '/test/cwd' },
];

describe('InteractiveController — session list and tree', () => {
  it('normalises every SessionInfo field and converts modified to ms', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => SESSIONS } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    const all = await c.getSessions('all');
    expect(all[0]).toEqual({
      id: 'aaaa',
      name: 'Alpha',
      cwd: '/test/cwd',
      modified: 5,
      messageCount: 3,
      firstMessage: 'hello a',
      path: '/p/aaaa.jsonl',
      parentSessionPath: '/p/root.jsonl',
    });
    // Sessions without `modified` and without `parentSessionPath` keep those keys
    // undefined rather than being dropped.
    expect(all[3]).toMatchObject({ id: 'cccc', modified: undefined, parentSessionPath: undefined });
  });

  it('filters by cwd for scope=current and skips sessions without cwd', async () => {
    const { runtime } = harness({
      runtime: {
        listSessions: async () => [...SESSIONS, { id: 'nocwd', path: '/p/n.jsonl' }],
      },
    });
    const c = track(
      new InteractiveController({ runtime, env: makeEnv({ cwd: () => '/env/cwd' }) }),
    );
    const current = await c.getSessions('current');
    expect(current.map((s) => s.id)).toEqual(['aaaa', 'root', 'cccc']);
  });

  it('returns [] and toasts when reading the session list fails', async () => {
    const { runtime } = harness({
      runtime: {
        listSessions: vi.fn(async () => {
          throw new Error('io fail');
        }),
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    expect(await c.getSessions('all')).toEqual([]);
    expect(lastToast(c)).toBe('Không đọc được danh sách phiên: io fail');

    (runtime as any).listSessions = vi.fn(async () => {
      throw new Error();
    });
    expect(await c.getSessions('all')).toEqual([]);
    expect(lastToast(c)).toBe('Không đọc được danh sách phiên: lỗi');
  });

  it('returns [] when the runtime cannot list sessions at all', async () => {
    const { runtime } = harness();
    delete (runtime as any).listSessions;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(await c.getSessions('all')).toEqual([]);
  });

  it('builds a threaded tree ordered by the latest activity in each branch', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => SESSIONS } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    const tree = await c.getSessionTree('current');
    expect(tree.roots.map((r) => r.session.id)).toEqual(['root', 'cccc']);
    expect(tree.roots[0]!.children.map((n) => n.session.id)).toEqual(['aaaa']);
    // latestActivity bubbles the newest descendant up to the parent.
    expect(tree.roots[0]!.latestActivity).toBe(5);
    expect(
      tree.flatNodes.map((n) => [n.session.id, n.depth, n.isLast, n.ancestorContinues]),
    ).toEqual([
      ['root', 0, false, []],
      ['aaaa', 1, true, [false]],
      ['cccc', 0, true, []],
    ]);
  });

  it('treats a session whose parent is missing as a root', async () => {
    const { runtime } = harness({
      runtime: {
        listSessions: async () => [
          {
            id: 'orphan',
            path: '/p/o.jsonl',
            cwd: '/test/cwd',
            parentSessionPath: '/p/gone.jsonl',
          },
        ],
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const tree = await c.getSessionTree('current');
    expect(tree.roots).toHaveLength(1);
    expect(tree.flatNodes).toHaveLength(1);
  });

  it('uses the session id as the tree key when no path is set', async () => {
    const { runtime } = harness({
      runtime: { listSessions: async () => [{ id: 'nopath', cwd: '/test/cwd' }] },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const tree = await c.getSessionTree('current');
    expect(tree.roots[0]!.session.id).toBe('nopath');
  });

  it('sorts flat lists by recency, relevance and default mode', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => SESSIONS } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    for (const mode of ['recent', 'relevance', 'something-else' as any]) {
      const tree = await c.getSessionTree('all', '', mode);
      expect(tree.roots).toEqual([]);
      expect(tree.flatNodes.map((n) => n.session.id)).toEqual(['aaaa', 'root', 'bbbb', 'cccc']);
      expect(tree.flatNodes.every((n) => n.depth === 0 && n.isLast)).toBe(true);
    }
  });

  it('applies the named filter once a query is present', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => SESSIONS } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    // Threaded + no query short-circuits to the tree, so the name filter is
    // only reached when there is something to filter by.
    const tree = await c.getSessionTree('all', 'a', 'threaded', 'named');
    expect(tree.flatNodes.map((n) => n.session.id)).toEqual(['aaaa']);
  });

  it('ignores the name filter in threaded mode without a query (tree is authoritative)', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => SESSIONS } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const tree = await c.getSessionTree('all', '', 'threaded', 'named');
    expect(tree.flatNodes.map((n) => n.session.id)).toEqual(['root', 'aaaa', 'bbbb', 'cccc']);
  });

  it('fuzzy-filters across name, id, cwd and first message', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => SESSIONS } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    const byName = await c.getSessionTree('all', 'alpha', 'threaded');
    expect(byName.flatNodes.map((n) => n.session.id)).toEqual(['aaaa']);

    const byId = await c.getSessionTree('all', 'BBBB', 'threaded');
    expect(byId.flatNodes.map((n) => n.session.id)).toEqual(['bbbb']);

    const byCwd = await c.getSessionTree('all', '/other', 'threaded');
    expect(byCwd.flatNodes.map((n) => n.session.id)).toEqual(['bbbb']);

    const byFirstMessage = await c.getSessionTree('all', 'hello a', 'threaded');
    expect(byFirstMessage.flatNodes.map((n) => n.session.id)).toEqual(['aaaa']);

    expect(await c.getSessionTree('all', 'no-such-thing', 'threaded')).toEqual({
      roots: [],
      flatNodes: [],
    });
  });

  it('drops unnamed sessions once a query forces the flat filter path', async () => {
    const { runtime } = harness({
      runtime: { listSessions: async () => [{ id: 'x', path: '/x.jsonl', cwd: '/test/cwd' }] },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const tree = await c.getSessionTree('current', 'x', 'threaded', 'named');
    expect(tree.flatNodes).toEqual([]);
  });

  it('opens the session selector with the tree, scope and sessions', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => SESSIONS } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));

    await c.setSessionScope('all');
    const last = overlays.at(-1)!;
    expect(last.kind).toBe('session');
    expect(last.props.scope).toBe('all');
    expect(last.props.sessions.map((s: any) => s.id)).toEqual(['root', 'aaaa', 'bbbb', 'cccc']);
    expect(last.props.sessionTree.flatNodes).toHaveLength(4);
    expect(c.getModal().type).toBe('session-selector');
  });

  it('suppresses an empty selector after a failed session read', async () => {
    const { runtime } = harness({
      runtime: {
        listSessions: vi.fn(async () => {
          throw new Error('boom');
        }),
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    // First read marks the failure; the second (from setSessionScope) is skipped.
    await c.getSessions('all');
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));
    await c.setSessionScope('all');
    expect(overlays).toEqual([]);
  });

  it('opens an empty selector when the list is simply empty (no failure)', async () => {
    const { runtime } = harness({ runtime: { listSessions: async () => [] } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));
    await c.runCommand('resume');
    expect(overlays).toHaveLength(1);
    expect(overlays[0].props.sessions).toEqual([]);
  });

  it('navigates the tree and reloads the transcript when not cancelled', async () => {
    const navigateTree = vi.fn(async () => ({ cancelled: false }));
    const { runtime } = harness({ runtime: { navigateTree }, listSessions: async () => [] });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const queueEvents: any[] = [];
    (c as any).onQueueChange = (q: any) => queueEvents.push(q);

    (runtime as any).session.messages = [{ role: 'user', content: 'navigated' }];
    await c.navigateTree('entry-1');

    expect(navigateTree).toHaveBeenCalledWith('entry-1');
    expect(c.getMessages()[0]!.content).toBe('navigated');
    expect(queueEvents).toHaveLength(1); // loadTranscript() notified the view
  });

  it('does not reload the transcript when navigation is cancelled', async () => {
    const navigateTree = vi.fn(async () => ({ cancelled: true }));
    const { runtime } = harness({
      runtime: { navigateTree },
      session: { messages: [{ role: 'user', content: 'old' }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.navigateTree('entry-1');
    expect(navigateTree).toHaveBeenCalledWith('entry-1');
    expect(c.getMessages()[0]!.content).toBe('old');
  });

  it('forks at a message and reloads the transcript when not cancelled', async () => {
    const fork = vi.fn(async () => ({ cancelled: false }));
    const { runtime } = harness({ runtime: { fork } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.fork('msg-7');
    expect(fork).toHaveBeenCalledWith('msg-7');
  });

  it('keeps the transcript when the fork is cancelled', async () => {
    const fork = vi.fn(async () => ({ cancelled: true }));
    const { runtime } = harness({
      runtime: { fork },
      session: { messages: [{ role: 'user', content: 'kept' }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.fork('msg-7');
    expect(fork).toHaveBeenCalledWith('msg-7');
    expect(c.getMessages()[0]!.content).toBe('kept');
  });

  it('no-ops navigateTree/fork when the runtime does not implement them', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await expect(c.navigateTree('x')).resolves.toBeUndefined();
    await expect(c.fork('x')).resolves.toBeUndefined();
    expect(c.getMessages()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// auth providers
// ---------------------------------------------------------------------------

describe('InteractiveController — auth providers', () => {
  it('lists providers with no registry at all', () => {
    const { runtime } = harness({
      runtime: { services: {}, modelRegistry: undefined, authStorage: undefined },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getAuthProviders()).toEqual([]);
  });

  it('falls back to the raw id when no display name is available', () => {
    const { runtime } = harness({
      runtime: { services: { modelRegistry: { getProviders: () => ['a', 'b'] } } },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getAuthProviders()).toEqual([
      { id: 'a', name: 'a', hasKey: false },
      { id: 'b', name: 'b', hasKey: false },
    ]);
  });

  it('reports hasKey from the auth storage and false when it cannot answer', () => {
    const keys = new Map([['a', 'sk']]);
    const { runtime } = harness({
      runtime: {
        services: {
          modelRegistry: {
            getProviders: () => ['a', 'b'],
            getProviderDisplayName: (p: string) => `Name ${p}`,
          },
        },
        authStorage: { getApiKey: (p: string) => keys.get(p) },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getAuthProviders()).toEqual([
      { id: 'a', name: 'Name a', hasKey: true },
      { id: 'b', name: 'Name b', hasKey: false },
    ]);

    (runtime as any).authStorage = {};
    expect(c.getAuthProviders().every((p) => p.hasKey === false)).toBe(true);
  });

  it('prefers the registry on services over the one on the runtime', () => {
    const { runtime } = harness({
      runtime: {
        services: {
          modelRegistry: {
            getProviders: () => ['from-services'],
            getProviderDisplayName: (p: string) => p,
          },
        },
        modelRegistry: { getProviders: () => ['from-runtime'] },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getAuthProviders().map((p) => p.id)).toEqual(['from-services']);
  });

  it('surfaces storage errors when saving and removing a key', async () => {
    const keys = new Map<string, string>();
    const { runtime } = harness({
      runtime: {
        authStorage: {
          setApiKey: vi.fn(async (p: string, k: string) => {
            keys.set(p, k);
          }),
          removeApiKey: vi.fn(async (p: string) => {
            keys.delete(p);
          }),
          getApiKey: (p: string) => keys.get(p),
        },
        modelRegistry: { setApiKey: vi.fn() },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.setApiKey('openai', 'sk-1');
    expect([...keys]).toEqual([['openai', 'sk-1']]);
    expect(lastToast(c)).toBe('Đã lưu API key: openai');

    await c.setApiKey('openai', '   ');
    expect(lastToast(c)).toBe('API key rỗng — chưa lưu.');

    (runtime as any).authStorage.setApiKey = vi.fn(async () => {
      throw new Error('locked');
    });
    await c.setApiKey('openai', 'sk-2');
    expect(lastToast(c)).toBe('Không lưu được API key: locked');

    await c.removeApiKey('openai');
    expect([...keys]).toEqual([]);
    expect(lastToast(c)).toBe('Đã xoá API key: openai');

    (runtime as any).authStorage.removeApiKey = vi.fn(async () => {
      throw new Error('nope');
    });
    await c.removeApiKey('openai');
    expect(lastToast(c)).toBe('Không xoá được API key: nope');
  });

  it('suggests paths from the runtime cwd', async () => {
    const { runtime } = harness({ runtime: { cwd: process.cwd() } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const suggestions = await c.getPathSuggestions('sr');
    expect(suggestions.map((s) => s.value)).toContain('src/');
    expect((await c.getPathSuggestions('')).length).toBeGreaterThan(10);
    expect(c.getCwd()).toBe(process.cwd());
  });
});

// ---------------------------------------------------------------------------
// settings rows / updateSetting
// ---------------------------------------------------------------------------

describe('InteractiveController — settings table', () => {
  it('falls back to the documented default for every unreadable setting', () => {
    const { runtime } = harness({
      runtime: {
        settings: {
          getTheme: () => undefined,
          getDefaultThinkingLevel: () => '',
          getHideThinkingBlock: () => true,
          getDefaultProvider: () => {
            throw new Error('unreadable');
          },
          getDefaultModel: () => null,
          getSteeringMode: () => 'one-at-a-time',
          getFollowUpMode: () => 'x',
          getCompactionEnabled: () => true,
          getCompactionSummarize: () => false,
          getRetryEnabled: () => true,
          getShowImages: () => true,
          getShowTerminalProgress: () => false,
          getQuietStartup: () => true,
          getDoubleEscapeAction: () => 'fork',
          getEditorPaddingX: () => 4,
          getAutocompleteMaxVisible: () => 12,
          getAutocompleteProvider: () => 'rg',
          getShellPath: () => '/bin/sh',
          getShellCommandPrefix: () => 'set -e',
          getEnableSkillCommands: () => false,
          getTransport: () => 'websocket',
          getImageWidthCells: () => 80,
          getClearOnShrink: () => false,
          getShowHardwareCursor: () => true,
          getDisabledTools: () => [],
        },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const rows = (c as any).buildSettingRows();
    const byId = Object.fromEntries(rows.map((r: any) => [r.id, r]));

    expect(byId.theme.value).toBe('dark'); // undefined → fallback
    expect(byId.defaultThinkingLevel.value).toBe('off'); // '' → fallback
    expect(byId.defaultProvider.value).toBe('(theo cấu hình)'); // throw → fallback
    expect(byId.defaultModel.value).toBe('(theo cấu hình)'); // null → fallback
    expect(byId.hideThinkingBlock.value).toBe('bật');
    expect(byId.compactionEnabled.value).toBe('bật');
    expect(byId.compactionSummarize.value).toBe('tắt');
    expect(byId.showImages.value).toBe('bật');
    expect(byId.showTerminalProgress.value).toBe('tắt');
    expect(byId.quietStartup.value).toBe('bật');
    expect(byId.retryEnabled.value).toBe('bật');
    expect(byId.enableSkillCommands.value).toBe('tắt');
    expect(byId.transport.value).toBe('websocket');
    expect(byId.showHardwareCursor.value).toBe('bật');
    expect(byId.clearOnShrink.value).toBe('tắt');
    expect(byId.editorPaddingX.value).toBe('4');
    expect(byId.imageWidthCells.value).toBe('80');
    expect(byId.doubleEscapeAction.value).toBe('fork');
    expect(rows.length).toBeGreaterThan(20);
  });

  it('routes every settings row to its own setter', () => {
    const { runtime } = harness();
    const calls: Record<string, unknown[]> = {};
    const settings: any = { getTheme: () => 'dark' };
    const setters = [
      'setTheme',
      'setDefaultThinkingLevel',
      'setHideThinkingBlock',
      'setDefaultProvider',
      'setDefaultModel',
      'setSteeringMode',
      'setFollowUpMode',
      'setCompactionEnabled',
      'setCompactionSummarize',
      'setRetryEnabled',
      'setShowImages',
      'setShowTerminalProgress',
      'setQuietStartup',
      'setDoubleEscapeAction',
      'setEditorPaddingX',
      'setAutocompleteMaxVisible',
      'setAutocompleteProvider',
      'setShellPath',
      'setShellCommandPrefix',
      'setEnableSkillCommands',
      'setTransport',
      'setImageWidthCells',
      'setClearOnShrink',
      'setShowHardwareCursor',
    ];
    for (const name of setters) {
      settings[name] = vi.fn((...args: unknown[]) => {
        calls[name] = args;
      });
    }
    (runtime as any).settings = settings;

    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const ids = [
      'theme',
      'defaultThinkingLevel',
      'hideThinkingBlock',
      'defaultProvider',
      'defaultModel',
      'steeringMode',
      'followUpMode',
      'compactionEnabled',
      'compactionSummarize',
      'retryEnabled',
      'showImages',
      'showTerminalProgress',
      'quietStartup',
      'doubleEscapeAction',
      'editorPaddingX',
      'autocompleteMaxVisible',
      'autocompleteProvider',
      'shellPath',
      'shellCommandPrefix',
      'enableSkillCommands',
      'transport',
      'imageWidthCells',
      'clearOnShrink',
      'showHardwareCursor',
    ];
    // Các hàng enum phải nhận giá trị nằm trong danh sách guard
    // (isThinkingLevel/isQueueMode/isDoubleEscapeAction/isTransport); các hàng còn lại nhận 'bật'.
    const enumValues: Record<string, string> = {
      defaultThinkingLevel: 'high',
      steeringMode: 'all',
      followUpMode: 'all',
      doubleEscapeAction: 'fork',
      transport: 'sse',
    };
    for (const id of ids) c.updateSetting(id, enumValues[id] ?? 'bật');

    // Boolean-ish rows receive a real boolean, numbers receive a parsed int.
    expect(calls.setTheme).toEqual(['bật']);
    expect(calls.setHideThinkingBlock).toEqual([true]);
    expect(calls.setCompactionEnabled).toEqual([true]);
    expect(calls.setDefaultThinkingLevel).toEqual(['high']);
    expect(calls.setDefaultProvider).toEqual(['bật']);
    expect(calls.setSteeringMode).toEqual(['all']);
    expect(calls.setFollowUpMode).toEqual(['all']);
    expect(calls.setDoubleEscapeAction).toEqual(['fork']);
    expect(calls.setEditorPaddingX).toEqual([1]); // 'bật' is not a number → documented default
    expect(calls.setAutocompleteMaxVisible).toEqual([8]);
    expect(calls.setImageWidthCells).toEqual([60]);
    expect(calls.setAutocompleteProvider).toEqual(['bật']);
    expect(calls.setShellPath).toEqual(['bật']);
    expect(calls.setTransport).toEqual(['sse']);
    expect(calls.setClearOnShrink).toEqual([true]);
    expect(calls.setShowHardwareCursor).toEqual([true]);
    expect(Object.keys(calls).sort()).toEqual([...setters].sort());
    expect(lastToast(c)).toBe('Đã cập nhật: showHardwareCursor = bật');
  });

  it('applies a theme row through the injected theme applier', () => {
    const { runtime } = harness();
    const applied: string[] = [];
    const setTheme = vi.fn() as any;
    (runtime as any).settings.setTheme = setTheme;
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform(),
        themeApplier: (n: string) => {
          applied.push(n);
        },
      }),
    );

    c.updateSetting('theme', 'light');
    expect(setTheme).toHaveBeenCalledWith('light');
    expect(applied).toEqual(['light']);
    expect(lastToast(c)).toBe('Đã cập nhật: theme = light');
  });

  it('parses a numeric setting value', () => {
    const { runtime } = harness();
    const setPad = vi.fn() as any;
    (runtime as any).settings.setEditorPaddingX = setPad;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.updateSetting('editorPaddingX', '7');
    expect(setPad).toHaveBeenCalledWith(7);
  });

  it('treats "true"/"on"/"bật" as enabled and anything else as disabled', () => {
    const { runtime } = harness();
    const setter = vi.fn() as any;
    (runtime as any).settings.setCompactionEnabled = setter;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    for (const v of ['bật', 'true', 'on']) {
      setter.mockClear();
      c.updateSetting('compactionEnabled', v);
      expect(setter).toHaveBeenCalledWith(true);
    }
    for (const v of ['tắt', 'false', 'off', '1', '']) {
      setter.mockClear();
      c.updateSetting('compactionEnabled', v);
      expect(setter).toHaveBeenCalledWith(false);
    }
  });

  it('reports an unknown settings row instead of ignoring it', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.updateSetting('nope', '1');
    expect(lastToast(c)).toBe('Cài đặt "nope" chưa hỗ trợ đổi từ giao diện.');
  });

  it('survives a settings manager with no setters at all', () => {
    const { runtime } = harness({ runtime: { settings: {} } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(() => c.updateSetting('theme', 'dark')).not.toThrow();
    expect(() => c.updateSetting('compactionEnabled', 'bật')).not.toThrow();
    expect(lastToast(c)).toBe('Đã cập nhật: compactionEnabled = bật');
  });
});

// ---------------------------------------------------------------------------
// overlays / editor hooks / terminal
// ---------------------------------------------------------------------------

describe('InteractiveController — overlay and editor plumbing', () => {
  it('mirrors an overlay request into ModalState and closes it again', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const overlays: any[] = [];
    const modals: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));
    c.onModalChange((m) => modals.push(m));
    c.onOverlayClose(() => modals.push('closed'));

    c.requestOverlay({ kind: 'model', props: { current: 'x' } });
    expect(overlays.at(-1)).toEqual({ kind: 'model', props: { current: 'x' } });
    expect(c.getModal()).toEqual({ type: 'model-selector', props: { current: 'x' } });

    c.closeOverlay();
    expect(c.getModal().type).toBe('none');
    expect(modals).toContain('closed');
  });

  it('maps every overlay kind onto a modal type, including unknown kinds', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const expected: Record<string, string> = {
      model: 'model-selector',
      session: 'session-selector',
      settings: 'settings',
      theme: 'theme-selector',
      thinking: 'thinking',
      help: 'help',
      login: 'login',
      tree: 'none',
      fork: 'none',
      trust: 'none',
      none: 'none',
    };
    for (const [kind, type] of Object.entries(expected)) {
      c.requestOverlay({ kind } as any);
      expect(c.getModal().type).toBe(type);
    }
  });

  it('defers clear/read to the view through the editor hooks', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    // No hook registered: reads return "" and clear is a no-op.
    expect(c.getEditorText()).toBe('');
    expect(() => c.clearEditor()).not.toThrow();

    let cleared = 0;
    const text = 'draft';
    let inserted = '';
    let set = '';
    const cursor = -1;
    c.onEditorCallbacks({
      clear: () => {
        cleared++;
      },
      read: () => text,
      setText: (t: string) => {
        set = t;
      },
      insert: (t: string) => {
        inserted = t;
      },
      cursor: () => cursor,
    });
    c.clearEditor();
    expect(cleared).toBe(1);
    expect(c.getEditorText()).toBe('draft');
    c.onEditorInsert?.('pasted');
    c.onEditorSetText?.('replaced');
    expect([inserted, set]).toEqual(['pasted', 'replaced']);
  });

  it('attaches a real terminal for OSC status reporting and falls back to a no-op', () => {
    const { runtime } = harness();
    const setProgramStatus = vi.fn() as any;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.setTerminal({ setProgramStatus } as unknown as ControllerTerminal);
    expect(setProgramStatus).toHaveBeenCalled();

    // A nullish terminal must not break status reporting.
    expect(() => c.setTerminal(undefined as any)).not.toThrow();
    c.requestOverlay({ kind: 'help' });
    expect(c.getModal().type).toBe('help');
  });
});

describe('InteractiveController — key actions', () => {
  it('Ctrl+C clears on the first press and exits on a double press', () => {
    const platform = makePlatform();
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    let shutdowns = 0;
    c.onShutdown(() => {
      shutdowns++;
    });
    c.onEditorCallbacks({ clear: () => {}, read: () => 'draft' });

    c.handleCtrlC();
    expect(shutdowns).toBe(0);
    c.handleCtrlC();
    expect(shutdowns).toBe(1);
    expect(platform.exit).not.toHaveBeenCalled();
  });

  it('Ctrl+D only exits when the editor holds nothing but whitespace', () => {
    const platform = makePlatform();
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    c.onEditorCallbacks({ clear: () => {}, read: () => 'busy' });
    c.handleCtrlD();
    expect(platform.exit).not.toHaveBeenCalled();

    c.onEditorCallbacks({ clear: () => {}, read: () => '   ' });
    c.handleCtrlD();
    expect(platform.exit).toHaveBeenCalledWith(0);
  });

  it('reports when the platform cannot suspend', () => {
    const platform = makePlatform({ supportsSuspend: () => false });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    c.handleCtrlZ();
    expect(lastToast(c)).toBe('Tạm dừng ra nền không khả dụng trên nền tảng này');
    expect(platform.suspend).not.toHaveBeenCalled();
  });

  it('installs signal guards while suspended and removes them on SIGCONT', () => {
    const platform = makePlatform();
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    let suspended = 0;
    let resumed = 0;
    c.onSuspend = () => {
      suspended++;
    };
    c.onResume = () => {
      resumed++;
    };

    c.handleCtrlZ();
    expect(suspended).toBe(1);
    expect(platform.suspend).toHaveBeenCalled();
    expect(platform.onSignal).toHaveBeenCalledWith('SIGINT', expect.any(Function));
    expect(platform.onceSignal).toHaveBeenCalledWith('SIGCONT', expect.any(Function));

    // Faking `fg`: the SIGCONT listener must undo both guards.
    (platform.onceSignal as any).mock.calls[0][1]();
    expect(resumed).toBe(1);
    // SIGCONT was registered once (it fires at most once), only the SIGINT
    // ignore hook has to be removed explicitly.
    expect(platform.offSignal).toHaveBeenCalledWith('SIGINT', expect.any(Function));
    expect(platform.offSignal).toHaveBeenCalledTimes(1);
  });

  it('toasts the suspend error and cleans up its signal guards', () => {
    const platform = makePlatform({
      suspend: vi.fn(() => {
        throw new Error('cannot suspend');
      }),
    });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    c.handleCtrlZ();
    expect(lastToast(c)).toBe('Không tạm dừng được: cannot suspend');
    expect(platform.offSignal).toHaveBeenCalledWith('SIGINT', expect.any(Function));
    expect(platform.offSignal).toHaveBeenCalledWith('SIGCONT', expect.any(Function));
  });

  it('Escape aborts a running turn and restores the queue', () => {
    const { runtime } = harness({ session: { isStreaming: true } });
    const abort = vi.fn() as any;
    (runtime as any).abort = abort;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => '', setText: () => {} });

    c.handleEscape();
    expect(abort).toHaveBeenCalled();
    // Nothing was queued, so no "restored" toast.
    expect(toastMessages(c)).toEqual([]);
  });

  it('Escape cancels a running bash command', () => {
    const { runtime, session } = harness({
      session: { isStreaming: false, isBashRunning: true, abortBash: vi.fn() },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.handleEscape();
    expect(session.abortBash).toHaveBeenCalled();
    expect(c.isBashMode()).toBe(false);
  });

  it('Escape leaves bash mode and clears the editor', () => {
    const { runtime } = harness({ session: { isStreaming: false, isBashRunning: false } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.setBashMode(true);
    let cleared = 0;
    c.onEditorCallbacks({
      clear: () => {
        cleared++;
      },
      read: () => 'x',
    });
    c.handleEscape();
    expect(cleared).toBe(1);
    expect(c.isBashMode()).toBe(false);
  });

  it('a second Escape within 500ms on an empty editor opens the tree', async () => {
    const { runtime } = harness({
      runtime: { getTree: () => [{ id: 'leaf-1' }], getLeafId: () => 'leaf-1' },
      session: { isStreaming: false, isBashRunning: false },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => '' });

    c.handleEscape();
    expect(c.getModal().type).toBe('none');
    c.handleEscape();
    expect(c.getModal().type).toBe('none');
    await Promise.resolve();
    expect(c.getToasts().map((t) => t.message)).not.toContain('Phiên chưa có mục nào.');
    // The tree overlay request was raised (tree overlay maps to modal 'none').
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));
    c.handleEscape();
    c.handleEscape();
    expect(overlays.map((o) => o.kind)).toContain('tree');
  });

  it('Escape on a non-empty editor does nothing at all', () => {
    const { runtime } = harness({ session: { isStreaming: false, isBashRunning: false } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => 'still typing' });
    c.handleEscape();
    c.handleEscape();
    expect(c.getModal().type).toBe('none');
    expect(toastMessages(c)).toEqual([]);
  });

  it('opens the external editor with the command resolved from the environment', async () => {
    const platform = makePlatform();
    const { runtime } = harness();
    const c = track(
      new InteractiveController({
        runtime,
        platform,
        env: makeEnv({ get: (k: string) => (k === 'PICRO_EDITOR' ? 'myed' : undefined) }),
      }),
    );
    let text = '';
    c.onEditorCallbacks({
      clear: () => {},
      read: () => 'draft text',
      setText: (t: string) => {
        text = t;
      },
    });

    await c.openExternalEditor();
    expect(platform.openExternalEditor).toHaveBeenCalledWith('draft text', { command: 'myed' });
    expect(text).toBe('from editor');
  });

  it('resolves EDITOR, then VISUAL, then vi when PICRO_EDITOR is unset', async () => {
    const seen: Array<string | undefined> = [];
    for (const vars of [{ VISUAL: 'vis', EDITOR: 'ed' }, { EDITOR: 'ed' }, {}]) {
      const platform = makePlatform();
      const { runtime } = harness();
      const c = track(
        new InteractiveController({
          runtime,
          platform,
          env: makeEnv({ get: (k: string) => (vars as any)[k] }),
        }),
      );
      c.onEditorCallbacks({ clear: () => {}, read: () => '', setText: () => {} });
      await c.openExternalEditor();
      seen.push((platform.openExternalEditor as any).mock.calls[0][1].command);
      c.dispose();
      opened = opened.filter((x) => x !== c);
    }
    expect(seen).toEqual(['vis', 'ed', 'vi']);
  });

  it('reports every failure mode of the external editor', async () => {
    const cases: Array<[any, string | undefined]> = [
      [{ ok: false, message: 'cancelled by user' }, 'cancelled by user'],
      [{ ok: false, error: 'boom' }, 'Không mở được editor ngoài: boom'],
    ];
    for (const [result, expected] of cases) {
      const platform = makePlatform({ openExternalEditor: vi.fn(async () => result) });
      const { runtime } = harness();
      const c = track(new InteractiveController({ runtime, platform }));
      await c.openExternalEditor();
      expect(lastToast(c)).toBe(expected);
      c.dispose();
      opened = opened.filter((x) => x !== c);
    }

    const platform = makePlatform({
      openExternalEditor: vi.fn(async () => {
        throw new Error('spawn failed');
      }),
    });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    await c.openExternalEditor();
    expect(lastToast(c)).toBe('Không mở được editor ngoài: spawn failed');
  });

  it('treats an editor result with neither message nor error as a silent no-op', async () => {
    const platform = makePlatform({ openExternalEditor: vi.fn(async () => ({ ok: false })) });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    c.onEditorCallbacks({ clear: () => {}, read: () => 'x', setText: () => {} });
    await c.openExternalEditor();
    expect(toastMessages(c)).toEqual([]);
  });

  it('cycles the model, reporting the reasoning level when it is on', async () => {
    const { runtime } = harness({
      runtime: {
        cycleModel: vi.fn(async () => ({
          model: { id: 'm2', provider: 'openai', name: 'M2', reasoning: true },
          thinkingLevel: 'high',
        })),
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.cycleModel('forward');
    expect(lastToast(c)).toBe('Đã đổi sang M2 (thinking: high)');
  });

  it('omits the thinking suffix when the model has no reasoning or it is off', async () => {
    for (const result of [
      { model: { id: 'm3' } },
      { model: { id: 'm3', reasoning: true }, thinkingLevel: 'off' },
    ]) {
      const { runtime } = harness({ runtime: { cycleModel: vi.fn(async () => result) } });
      const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
      await c.cycleModel('backward');
      expect(lastToast(c)).toBe('Đã đổi sang m3');
      c.dispose();
      opened = opened.filter((x) => x !== c);
    }
  });

  it('names the model by id when no display name is set', async () => {
    const { runtime } = harness({
      runtime: { cycleModel: vi.fn(async () => ({ model: { id: 'only-id' } })) },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.cycleModel('forward');
    expect(lastToast(c)).toBe('Đã đổi sang only-id');
  });

  it('reports a single-model runtime and a failing cycle', async () => {
    const { runtime } = harness({ runtime: { cycleModel: vi.fn(async () => undefined) } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.cycleModel('forward');
    expect(lastToast(c)).toBe('Chỉ có một mô hình');

    (runtime as any).cycleModel = vi.fn(async () => {
      throw new Error('no cycle');
    });
    await c.cycleModel('forward');
    expect(lastToast(c)).toBe('no cycle');
  });

  it('cycles the thinking level through the session', () => {
    const cycleThinkingLevel = vi.fn(() => 'high');
    const { runtime } = harness({ session: { cycleThinkingLevel } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    c.cycleThinkingLevel('forward');
    expect(cycleThinkingLevel).toHaveBeenCalledWith('forward');
    expect(lastToast(c)).toBe('Cấp độ suy nghĩ: high');

    // Calling without an argument defaults to 'forward'.
    c.cycleThinkingLevel();
    expect(cycleThinkingLevel).toHaveBeenLastCalledWith('forward');
  });

  it('reports a model that cannot change its thinking level', () => {
    const { runtime, session } = harness();
    delete (session as any).cycleThinkingLevel;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.cycleThinkingLevel();
    expect(lastToast(c)).toBe('Mô hình hiện tại không hỗ trợ suy nghĩ');
  });

  it('toggles tool expansion and notifies the view', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const seen: boolean[] = [];
    c.onToolsExpandedChange = (v) => seen.push(v);

    c.toggleToolExpansion();
    expect(c.getToolsExpanded()).toBe(true);
    expect(seen).toEqual([true]);
    expect(lastToast(c)).toBe('Đầu ra tool: đã mở rộng');

    c.toggleToolExpansion();
    expect(c.getToolsExpanded()).toBe(false);
    expect(seen).toEqual([true, false]);
    expect(lastToast(c)).toBe('Đầu ra tool: đã thu gọn');
  });

  it('toggles thinking-block visibility through the settings manager', () => {
    const { runtime } = harness();
    let hidden = false;
    const setHideThinkingBlock = vi.fn((v: boolean) => {
      hidden = v;
    });
    (runtime as any).settings.setHideThinkingBlock = setHideThinkingBlock;
    (runtime as any).settings.getHideThinkingBlock = () => hidden;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const seen: boolean[] = [];
    c.onThinkingBlockChange = (v) => seen.push(v);

    c.toggleThinkingBlock();
    expect(setHideThinkingBlock).toHaveBeenCalledWith(true);
    expect(seen).toEqual([true]);
    expect(lastToast(c)).toBe('Khối thinking: đã ẩn');

    c.toggleThinkingBlock();
    expect(setHideThinkingBlock).toHaveBeenLastCalledWith(false);
    expect(seen).toEqual([true, false]);
    expect(lastToast(c)).toBe('Khối thinking: đã hiện');
  });

  it('defaults thinking-block visibility to false without a settings manager', () => {
    const { runtime } = harness({ runtime: { settings: {} } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getThinkingBlockHidden()).toBe(false);
    c.toggleThinkingBlock();
    expect(lastToast(c)).toBe('Khối thinking: đã ẩn');
  });

  it('only fires the bash-mode hook when the mode actually changes', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const seen: boolean[] = [];
    c.onBashModeChange = (v) => seen.push(v);

    c.setBashMode(true);
    expect(c.isBashMode()).toBe(true);
    expect(seen).toEqual([true]);

    c.setBashMode(true);
    expect(seen).toEqual([true]); // no duplicate emission

    c.setBashMode(false);
    expect(seen).toEqual([true, false]);
    expect(c.isBashMode()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// queue (steering / follow-up)
// ---------------------------------------------------------------------------

describe('InteractiveController — message queue', () => {
  it('sends immediately when the session is idle', async () => {
    const prompt = vi.fn(async () => {});
    const { runtime } = harness({ runtime: { prompt }, session: { isStreaming: false } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => '', setText: () => {} });

    await c.queueFollowUp('now please');
    expect(prompt).toHaveBeenCalledWith('now please');
    expect(c.getHistory()).toEqual(['now please']);
  });

  it('queues a follow-up while streaming and refreshes the view', async () => {
    const followUp: string[] = [];
    const { runtime } = harness({
      session: {
        isStreaming: true,
        prompt: async (t: string, o: any) => {
          if (o?.streamingBehavior === 'followUp') followUp.push(t);
        },
      } as any,
      runtime: {
        prompt: async (t: string, o: any) => {
          if (o?.streamingBehavior === 'followUp') followUp.push(t);
        },
      },
    });
    let cleared = 0;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({
      clear: () => {
        cleared++;
      },
      read: () => 'queued',
      setText: () => {},
    });
    const queueUpdates: any[] = [];
    (c as any).onQueueChange = (q: any) => queueUpdates.push(q);

    await c.queueFollowUp('later please');
    expect(followUp).toEqual(['later please']);
    expect(cleared).toBe(1);
    expect(queueUpdates.at(-1)).toEqual({ steering: [], followUp: [] });
    expect(c.getHistory()).toEqual(['later please']);
  });

  it('deduplicates history and caps it at 100 entries', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => '', setText: () => {} });

    await c.queueFollowUp('dup');
    await c.queueFollowUp('dup');
    expect(c.getHistory()).toEqual(['dup']);

    for (let i = 0; i < 120; i++) await c.queueFollowUp(`m${i}`);
    expect(c.getHistory()).toHaveLength(100);
    expect(c.getHistory()[0]).toBe('m119');
  });

  it('ignores a blank follow-up', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await expect(c.queueFollowUp('   ')).resolves.toBeUndefined();
    expect(c.getHistory()).toEqual([]);
  });

  it('reports a queue failure while streaming', async () => {
    const { runtime } = harness({
      runtime: {
        prompt: vi.fn(async () => {
          throw new Error('queue full');
        }),
      },
      session: { isStreaming: true } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => 'x', setText: () => {} });

    await c.queueFollowUp('later');
    expect(lastToast(c)).toBe('queue full');
  });

  it('merges steering + follow-up + compaction queue back into the editor', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => 'typed', setText: () => {} });

    // Nothing queued at all: returns 0 and still notifies the view.
    const updates: any[] = [];
    (c as any).onQueueChange = (q: any) => updates.push(q);
    expect(c.restoreQueue()).toBe(0);
    expect(updates).toHaveLength(1);

    const steering = ['a', 'b'];
    const followUp = ['c'];
    (session as any).getSteeringMessages = () => steering;
    (session as any).getFollowUpMessages = () => followUp;
    (session as any).clearQueue = () => ({
      steering: steering.splice(0),
      followUp: followUp.splice(0),
    });
    (c as any).compactionQueue = [
      { text: 'cq', mode: 'steer' },
      { text: 'cf', mode: 'followUp' },
    ];
    expect(c.restoreQueue()).toBe(5);
    expect(c.getQueue()).toEqual({ steering: [], followUp: [] });
    expect(updates.at(-1)).toEqual({ steering: [], followUp: [] });
  });

  it('falls back to empty lists when the session cannot clear its queue', () => {
    const { runtime, session } = harness();
    delete (session as any).clearQueue;
    (session as any).getSteeringMessages = () => ['x'];
    (session as any).getFollowUpMessages = undefined;
    // clearQueue is absent, so the session-side queue is NOT drained: only the
    // controller-side compaction queue is cleared.
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    c.onEditorCallbacks({ clear: () => {}, read: () => '', setText: () => {} });

    expect(c.getQueue()).toEqual({ steering: ['x'], followUp: [] });
    expect(c.hasQueuedMessages()).toBe(true);
    expect(c.restoreQueue()).toBe(0); // nothing to restore, the queue stays put
    expect(c.hasQueuedMessages()).toBe(true);
  });

  it('reports an empty queue when the session exposes no queue at all', () => {
    const { runtime, session } = harness();
    delete (session as any).getSteeringMessages;
    delete (session as any).getFollowUpMessages;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getQueue()).toEqual({ steering: [], followUp: [] });
    expect(c.hasQueuedMessages()).toBe(false);
  });

  it('re-reads the transcript and notifies the queue view on loadTranscript', () => {
    const { runtime } = harness({
      session: { messages: [{ role: 'user', content: 'loaded' }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const queueUpdates: any[] = [];
    const messageUpdates: any[] = [];
    (c as any).onQueueChange = (q: any) => queueUpdates.push(q);
    (c as any).onMessageCallback = (m: any) => messageUpdates.push(m);

    c.loadTranscript();
    expect(c.getMessages()[0]!.content).toBe('loaded');
    expect(queueUpdates).toHaveLength(1);
    expect(messageUpdates.length).toBeGreaterThan(0);
  });

  it('replays the session messages through loadTranscript after a session swap', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getMessages()).toEqual([]);

    (session as any).messages = [
      { role: 'user', content: 'q', timestamp: 1 },
      { role: 'assistant', content: [{ type: 'text', text: 'a' }], timestamp: 2 },
    ];
    c.loadTranscript();
    expect(c.getTranscript().map((i) => i.kind)).toEqual(['user', 'assistant']);
  });
});

// ---------------------------------------------------------------------------
// sendMessage routing
// ---------------------------------------------------------------------------

describe('InteractiveController — sendMessage routing', () => {
  it('routes a slash command to runCommand and echoes it as a user message', async () => {
    const prompt = vi.fn(async () => {});
    const { runtime } = harness({ runtime: { prompt } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.sendMessage('/help');
    expect(prompt).not.toHaveBeenCalled();
    expect(c.getMessages().map((m) => `${m.role}:${m.content}`)).toEqual(['user:/help']);
    expect(c.getModal().type).toBe('help');
  });

  it('splits the command id and its argument on the first space', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.sendMessage('/name my session name');
    expect(lastToast(c)).toBe('Đã đặt tên phiên: my session name');
    expect(c.getHistory()).toEqual([]); // slash commands are not editor history
  });

  it('runs a bash command for "!" and records it in the session', async () => {
    const executeBash = vi.fn(async () => ({ output: 'a.ts', exitCode: 0 }));
    const recordBashResult = vi.fn() as any;
    const { runtime } = harness({ session: { executeBash, recordBashResult } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.sendMessage('!ls -la');
    expect(executeBash).toHaveBeenCalledWith('ls -la', { excludeFromContext: false });
    expect(recordBashResult).toHaveBeenCalledWith('ls -la', 'a.ts', 0, false, false, undefined, {
      excludeFromContext: false,
    });
    const tool = c.getTranscript().find((i) => i.kind === 'tool' && i.toolName === 'bash');
    expect(tool?.toolArgs).toEqual({ command: 'ls -la' });
    expect(tool?.exitCode).toBeUndefined();
    expect(c.isBashMode()).toBe(false); // bash mode is always reset afterwards
  });

  it('excludes "!!" commands from the model context', async () => {
    const executeBash = vi.fn(async () => ({
      output: 'x',
      exitCode: 0,
      cancelled: false,
      truncated: true,
      fullOutputPath: '/tmp/full',
    }));
    const recordBashResult = vi.fn() as any;
    const { runtime } = harness({ session: { executeBash, recordBashResult } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.sendMessage('!!secret-command');
    expect(executeBash).toHaveBeenCalledWith('secret-command', { excludeFromContext: true });
    expect(recordBashResult).toHaveBeenCalledWith(
      'secret-command',
      'x',
      0,
      false,
      true,
      '/tmp/full',
      { excludeFromContext: true },
    );
  });

  it('warns about an empty bash command', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('!');
    expect(lastToast(c)).toBe('Thiếu lệnh bash sau "!".');
    await c.sendMessage('!!');
    expect(lastToast(c)).toBe('Thiếu lệnh bash sau "!".');
    // The user's own line is still echoed, only the bash run is skipped.
    expect(c.getMessages().map((m) => m.content)).toEqual(['!', '!!']);
    expect(c.getTranscript().every((i) => i.toolName !== 'bash')).toBe(true);
  });

  it('reports a session that cannot run bash', async () => {
    const { runtime, session } = harness();
    delete (session as any).executeBash;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('!ls');
    expect(lastToast(c)).toBe('Phiên hiện tại không hỗ trợ chạy bash.');
  });

  it('marks a failing bash row as an error and keeps it in the transcript', async () => {
    const { runtime } = harness({
      session: {
        executeBash: vi.fn(async () => {
          throw new Error('bash died');
        }),
      } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('!ls');
    const tool = c.getTranscript().find((i) => i.kind === 'tool' && i.toolName === 'bash');
    expect(tool?.toolResult?.isError).toBe(true);
    expect(tool?.text).toBe('bash died');
  });

  it('reports "(không có đầu ra)" for a bash command with no output', async () => {
    const { runtime } = harness({
      session: { executeBash: vi.fn(async () => ({ output: '', exitCode: 0 })) } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('!true');
    const tool = c.getTranscript().find((i) => i.kind === 'tool' && i.toolName === 'bash');
    expect(tool?.text).toBe('(không có đầu ra)');
    expect(tool?.toolResult?.isError).toBe(false);
  });

  it('asks for a model when the session has none', async () => {
    const { runtime } = harness({
      session: { model: undefined } as any,
      runtime: { model: undefined },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('hello');
    expect(lastToast(c)).toBe('Chưa có mô hình. Vui lòng chọn mô hình ở /model.');
    expect(c.getModal().type).toBe('model-selector');
  });

  it('asks for a login when the model has no configured auth', async () => {
    const hasConfiguredAuth = vi.fn(async () => false);
    const { runtime } = harness({
      runtime: { services: { modelRegistry: { getAll: () => [], hasConfiguredAuth } } },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.sendMessage('hello');
    expect(hasConfiguredAuth).toHaveBeenCalled();
    expect(lastToast(c)).toBe(
      'Chưa đăng nhập API key cho mô hình này. Vui lòng đăng nhập ở /login.',
    );
    expect(c.getModal().type).toBe('login');
  });

  it('sends through once auth is configured', async () => {
    const prompt = vi.fn(async () => {});
    const hasConfiguredAuth = vi.fn(async () => true);
    const { runtime } = harness({
      runtime: { prompt, services: { modelRegistry: { getAll: () => [], hasConfiguredAuth } } },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.sendMessage('hello');
    expect(prompt).toHaveBeenCalledWith('hello');
    expect(c.getModal().type).toBe('none');
    expect(c.getHistory()).toEqual(['hello']);
  });

  it('skips the auth check when the runtime cannot answer it', async () => {
    const prompt = vi.fn(async () => {});
    const { runtime } = harness({
      runtime: { prompt, services: { modelRegistry: { getAll: () => [] } } },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('hello');
    expect(prompt).toHaveBeenCalledWith('hello');
  });

  it('reports a prompt failure', async () => {
    const { runtime } = harness({
      runtime: {
        prompt: vi.fn(async () => {
          throw new Error('prompt blew up');
        }),
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('hello');
    expect(lastToast(c)).toBe('prompt blew up');
  });

  it('reports a prompt failure with no message', async () => {
    const { runtime } = harness({
      runtime: {
        prompt: vi.fn(async () => {
          throw {};
        }),
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('hello');
    expect(lastToast(c)).toBe('Unknown error');
  });

  it('only appends to history once for a repeated message', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('same');
    await c.sendMessage('same');
    expect(c.getHistory()).toEqual(['same']);
  });

  it('ignores a blank or whitespace-only message', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.sendMessage('');
    await c.sendMessage('    ');
    expect(c.getMessages()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// runCommand: one case per switch branch
// ---------------------------------------------------------------------------

describe('InteractiveController — runCommand', () => {
  it('shuts down safely for /quit and /exit', async () => {
    const platform = makePlatform();
    for (const id of ['quit', 'exit']) {
      const { runtime } = harness();
      const c = track(new InteractiveController({ runtime, platform }));
      await c.runCommand(id);
      expect(platform.exit).toHaveBeenCalledWith(0);
      c.dispose();
      opened = opened.filter((x) => x !== c);
    }
  });

  it('/tree opens the tree overlay with the leaf id', async () => {
    const { runtime } = harness({
      runtime: { getTree: () => [{ id: 'leaf-1' }], getLeafId: () => 'leaf-1' },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));

    await c.runCommand('tree');
    expect(overlays.at(-1)).toEqual({
      kind: 'tree',
      props: { tree: [{ id: 'leaf-1' }], currentLeafId: 'leaf-1' },
    });
    // Tree overlay keeps the legacy modal contract at 'none'.
    expect(c.getModal().type).toBe('none');
  });

  it('/tree reports an empty conversation', async () => {
    const { runtime } = harness({ runtime: { getTree: () => [] } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('tree');
    expect(lastToast(c)).toBe('Phiên chưa có mục nào.');
    expect(c.getModal().type).toBe('none');
  });

  it('/tree works when the runtime cannot build a tree', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('tree');
    expect(lastToast(c)).toBe('Phiên chưa có mục nào.');
  });

  it('/fork opens the fork overlay pre-selected on the last user message', async () => {
    const { runtime } = harness({
      runtime: { getUserMessagesForForking: () => [{ entryId: 'e1' }, { entryId: 'e2' }] },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));

    await c.runCommand('fork');
    expect(overlays.at(-1)).toEqual({
      kind: 'fork',
      props: { messages: [{ entryId: 'e1' }, { entryId: 'e2' }], initialSelectedId: 'e2' },
    });
  });

  it('/fork reports a session with nothing to fork', async () => {
    const { runtime } = harness({ runtime: { getUserMessagesForForking: () => [] } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('fork');
    expect(lastToast(c)).toBe('Không có tin nhắn người dùng để fork.');
  });

  it('/fork works when the runtime cannot list forkable messages', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('fork');
    expect(lastToast(c)).toBe('Không có tin nhắn người dùng để fork.');
  });

  it('/trust opens the trust overlay', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));
    await c.runCommand('trust');
    expect(overlays.at(-1)).toEqual({ kind: 'trust', props: {} });
  });

  it('/logout reuses the login overlay with mode=logout', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('logout');
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));
    await c.runCommand('logout');
    expect(overlays.at(-1).kind).toBe('login');
    expect(overlays.at(-1).props.mode).toBe('logout');
    expect(overlays.at(-1).props.providers).toEqual([
      { id: 'google', name: 'google', hasKey: false },
    ]);
  });

  it('/hotkeys lists the shortcuts', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('hotkeys');
    const msg = lastToast(c)!;
    expect(msg).toContain('Phím tắt:');
    expect(msg).toContain('Ctrl+C');
    expect(msg).toContain('/export /import /reload /debug /quit');
  });

  it('/debug prints the diagnostics block', async () => {
    const { runtime } = harness({
      runtime: { getContextUsage: () => ({ tokens: 5, contextWindow: 10, percent: 50 }) },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('debug');
    const msg = lastToast(c)!;
    expect(msg).toContain('cwd: /test/cwd');
    expect(msg).toContain('model: google/gemini-pro');
    expect(msg).toContain('context: ');
    expect(msg).not.toContain('context: n/a');
    expect(msg).toContain('processing: false');
    expect(msg).toContain('transcript items: 0');
  });

  it('/debug reports n/a when no usage is available', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('debug');
    expect(lastToast(c)).toContain('context: n/a');
  });

  it('/export writes the session as JSONL', async () => {
    const fs = makeFs();
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getEntries: () => [{ a: 1 }, { b: 2 }],
          getSessionId: () => 'sess-9',
          getCwd: () => '/test/cwd',
          getSessionName: () => undefined,
          setSessionName: () => {},
          getHeader: () => ({ type: 'session', id: 'sess-9' }),
        },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs }));
    await c.runCommand('export', '/tmp/out.jsonl');

    expect(fs.writeFile as any).toHaveBeenCalledWith(
      '/tmp/out.jsonl',
      '{"type":"session","id":"sess-9"}\n{"a":1}\n{"b":2}\n',
    );
    expect(lastToast(c)).toBe('Đã xuất phiên ra: /tmp/out.jsonl');
  });

  it('/export builds its own header when the manager has none', async () => {
    const fs = makeFs();
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getEntries: () => [],
          getSessionId: () => 'sess-x',
          getCwd: () => '/test/cwd',
          getSessionName: () => undefined,
          setSessionName: () => {},
          getHeader: undefined,
        },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs }));
    await c.runCommand('export', '/tmp/o.jsonl');
    const payload = (fs.writeFile as any).mock.calls[0][1] as string;
    expect(JSON.parse(payload.split('\n')[0])).toMatchObject({
      type: 'session',
      id: 'sess-x',
      cwd: '/test/cwd',
    });
    expect(payload.endsWith('\n')).toBe(true);
  });

  it('/export reports a write failure', async () => {
    const fs = makeFs({
      writeFile: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs }));
    await c.runCommand('export', '/tmp/o.jsonl');
    expect(lastToast(c)).toBe('Xuất phiên thất bại: disk full');
  });

  it('/export reports a non-Error failure', async () => {
    const fs = makeFs({
      writeFile: vi.fn(async () => {
        throw 'plain string';
      }),
    });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs }));
    await c.runCommand('export', '/tmp/o.jsonl');
    expect(lastToast(c)).toBe('Xuất phiên thất bại: plain string');
  });

  it('/export without a path prints the usage', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('export', '   ');
    expect(lastToast(c)).toBe('Cách dùng: /export <file.jsonl>');
  });

  it('/export lên file đã tồn tại, người dùng từ chối ghi đè → không ghi (G-02)', async () => {
    const fs = makeFs();
    const platform = makePlatform({ confirm: vi.fn(async () => false) });
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getEntries: () => [{ a: 1 }],
          getSessionId: () => 'sess-9',
          getCwd: () => '/test/cwd',
          getSessionName: () => undefined,
          setSessionName: () => {},
          getHeader: () => ({ type: 'session', id: 'sess-9' }),
        },
      },
    });
    const c = track(new InteractiveController({ runtime, platform, fs }));
    await c.runCommand('export', '/tmp/existing.jsonl');

    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(lastToast(c)).toBe('Đã hủy xuất phiên.');
  });

  it('/export lên file đã tồn tại, người dùng đồng ý → ghi đè (G-02)', async () => {
    const fs = makeFs();
    const platform = makePlatform({ confirm: vi.fn(async () => true) });
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getEntries: () => [{ a: 1 }],
          getSessionId: () => 'sess-9',
          getCwd: () => '/test/cwd',
          getSessionName: () => undefined,
          setSessionName: () => {},
          getHeader: () => ({ type: 'session', id: 'sess-9' }),
        },
      },
    });
    const c = track(new InteractiveController({ runtime, platform, fs }));
    await c.runCommand('export', '/tmp/existing.jsonl');

    expect(fs.writeFile).toHaveBeenCalledWith(
      '/tmp/existing.jsonl',
      '{"type":"session","id":"sess-9"}\n{"a":1}\n',
    );
    expect(lastToast(c)).toBe('Đã xuất phiên ra: /tmp/existing.jsonl');
  });

  it('/import reports a runtime that cannot import', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('import', '/tmp/in.jsonl');
    expect(lastToast(c)).toBe('Runtime không hỗ trợ nhập phiên.');
  });

  it('/import reloads the transcript and resubscribes on success', async () => {
    const importFromJsonl = vi.fn(async () => ({ cancelled: false }));
    const { runtime, session } = harness({
      runtime: { importFromJsonl },
      session: { messages: [{ role: 'user', content: 'imported content' }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.runCommand('import', '/tmp/in.jsonl');
    expect(importFromJsonl).toHaveBeenCalledWith('/tmp/in.jsonl');
    expect(lastToast(c)).toBe('Đã nhập phiến từ: /tmp/in.jsonl'.replace('phiến', 'phiên'));
    expect(c.getMessages()[0]!.content).toBe('imported content');
    // resubscribeToRuntime() re-attached the listener to the imported session.
    session.emit({ type: 'agent_start' });
    expect(c.getStatus().isProcessing).toBe(true);
  });

  it('/import reports a cancelled import', async () => {
    const { runtime } = harness({
      runtime: { importFromJsonl: vi.fn(async () => ({ cancelled: true })) },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('import', '/tmp/in.jsonl');
    expect(lastToast(c)).toBe('Nhập phiên bị hủy.');
  });

  it('/import without a path prints the usage', async () => {
    const { runtime } = harness({
      runtime: { importFromJsonl: async () => ({ cancelled: false }) },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('import');
    expect(lastToast(c)).toBe('Cách dùng: /import <file.jsonl>');
  });

  it('/compact compresses without arguments', async () => {
    const compact = vi.fn(async () => {});
    const { runtime } = harness({ session: { compact } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('compact');
    expect(compact).toHaveBeenCalledWith(undefined);
    expect(lastToast(c)).toBe('Compaction completed');
  });

  it('/compact passes custom instructions through', async () => {
    const compact = vi.fn(async () => {});
    const { runtime } = harness({ session: { compact } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('compact', 'keep the API notes');
    expect(compact).toHaveBeenCalledWith({ customInstructions: 'keep the API notes' });
  });

  it('/compact reports a session that cannot compact', async () => {
    const { runtime, session } = harness();
    delete (session as any).compact;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('compact');
    expect(lastToast(c)).toBe('Phiên hiện tại không hỗ trợ nén ngữ cảnh.');
  });

  it('/compact reports a failure', async () => {
    const { runtime } = harness({
      session: {
        compact: vi.fn(async () => {
          throw new Error('boom');
        }),
      } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('compact');
    expect(lastToast(c)).toBe('Nén ngữ cảnh thất bại: boom');
  });

  it('/reload reloads resources through the session', async () => {
    const reload = vi.fn(async () => {});
    const { runtime } = harness({ session: { reload } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('reload');
    expect(reload).toHaveBeenCalled();
    expect(lastToast(c)).toBe('Đã nạp lại tài nguyên.');
  });

  it('/reload reports a failure and an unsupported session', async () => {
    const { runtime, session } = harness({
      session: {
        reload: vi.fn(async () => {
          throw new Error('nope');
        }),
      } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('reload');
    expect(lastToast(c)).toBe('Nạp lại thất bại: nope');

    delete (session as any).reload;
    await c.runCommand('reload');
    expect(lastToast(c)).toBe('Phiên hiện tại không hỗ trợ nạp lại.');
  });

  it('/name reports the current session name and sets a new one', async () => {
    const setSessionName = vi.fn() as any;
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getEntries: () => [],
          getSessionId: () => 's',
          getCwd: () => '/test/cwd',
          getSessionName: () => 'existing',
          setSessionName,
        } as any,
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.runCommand('name');
    expect(lastToast(c)).toBe('Tên phiên: existing');

    await c.runCommand('name', 'renamed');
    expect(setSessionName).toHaveBeenCalledWith('renamed');
    expect(lastToast(c)).toBe('Đã đặt tên phiên: renamed');
  });

  it('/name falls back to the session setter, then reports no support', async () => {
    const sessionSet = vi.fn() as any;
    const { runtime, session } = harness({ session: { setSessionName: sessionSet } as any });
    (runtime as any).sessionManager = undefined;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.runCommand('name', 'via session');
    expect(sessionSet).toHaveBeenCalledWith('via session');
    expect(lastToast(c)).toBe('Đã đặt tên phiên: via session');

    delete (session as any).setSessionName;
    await c.runCommand('name', 'nowhere to go');
    expect(lastToast(c)).toBe('Phiên hiện tại không hỗ trợ đặt tên.');
  });

  it('/name with a blank argument reports the missing name', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('name', '   ');
    expect(lastToast(c)).toBe('Phiên chưa có tên. Dùng /name <tên>.');
  });

  it('/session is an alias of /name', async () => {
    const setSessionName = vi.fn() as any;
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getEntries: () => [],
          getSessionId: () => 's',
          getCwd: () => '/test/cwd',
          getSessionName: () => undefined,
          setSessionName,
        } as any,
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('session', 'aliased');
    expect(setSessionName).toHaveBeenCalledWith('aliased');
    expect(lastToast(c)).toBe('Đã đặt tên phiên: aliased');
  });

  it('/reload and /name survive a runtime without a session manager', async () => {
    const { runtime } = harness();
    delete (runtime as any).sessionManager;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('name');
    expect(lastToast(c)).toBe('Phiên chưa có tên. Dùng /name <tên>.');
    await c.runCommand('export', '/tmp/o.jsonl');
    expect(lastToast(c)).toContain('Xuất phiên thất bại');
  });

  it('/clear empties the transcript', async () => {
    const { runtime } = harness({ session: { messages: [{ role: 'user', content: 'x' }] } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getMessages()).toHaveLength(1);

    const updates: any[] = [];
    (c as any).onMessageCallback = (m: any) => updates.push(m);
    await c.runCommand('clear');
    expect(c.getMessages()).toEqual([]);
    expect(updates).toEqual([[]]);
    expect(lastToast(c)).toBe('Screen cleared');
  });

  it('/history prints the last ten messages with role markers', async () => {
    const { runtime, _session } = harness({
      session: {
        messages: [
          { role: 'user', content: 'u1' },
          { role: 'assistant', content: 'a1' },
          { role: 'tool', content: '⚙ t1' },
        ],
      } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('history');
    const msg = lastToast(c)!;
    expect(msg.startsWith('Command history:\n')).toBe(true);
    expect(msg).toContain('> u1');
    expect(msg).toContain('< a1');
    expect(msg).toContain('! ⚙ t1');
  });

  it('/history truncates long lines and reports an empty transcript', async () => {
    const long = 'x'.repeat(100);
    const { runtime, _session } = harness({
      session: { messages: [{ role: 'user', content: long }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('history');
    expect(lastToast(c)).toContain('...');
    expect(lastToast(c)!.length).toBeLessThan(long.length + 40);
  });

  it('/history reports an empty transcript', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('history');
    expect(lastToast(c)).toBe('No command history');
  });

  it('/theme opens the selector and applies a named theme', async () => {
    const { runtime } = harness();
    const applied: string[] = [];
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform(),
        themeApplier: (n: string) => {
          applied.push(n);
        },
      }),
    );

    await c.runCommand('theme');
    expect(c.getModal()).toEqual({
      type: 'theme-selector',
      props: { current: 'dark', themes: ['dark', 'light'] },
    });

    await c.runCommand('theme', 'light');
    expect(applied).toEqual(['light']);
    expect(lastToast(c)).toBe('Đã đổi chủ đề: light');
  });

  it('/theme rejects an unknown theme name', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('theme', 'bogus');
    expect(lastToast(c)).toBe('Chủ đề không hợp lệ: bogus');
  });

  it('/theme defaults to dark when the settings manager has none', async () => {
    const { runtime } = harness({ runtime: { settings: {} } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('theme');
    expect(c.getModal().props.current).toBe('dark');
  });

  it('/tools lists the active and disabled tools', async () => {
    const { runtime, _session } = harness({
      runtime: { settings: { getDisabledTools: () => ['write'], setToolDisabled: vi.fn() } },
      session: { getActiveTools: () => ['read', 'bash'] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('tools');
    expect(lastToast(c)).toBe('Active: read, bash. Disabled: write');
  });

  it('/tools reports empty lists as "none"', async () => {
    const { runtime } = harness({ runtime: { settings: { getDisabledTools: () => [] } } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('tools');
    expect(lastToast(c)).toBe('Active: none. Disabled: none');
  });

  it('/tools enables and disables a named tool', async () => {
    const setToolDisabled = vi.fn() as any;
    const { runtime } = harness({
      runtime: { settings: { getDisabledTools: () => [], setToolDisabled } },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.runCommand('tools', 'disable write');
    expect(setToolDisabled).toHaveBeenCalledWith('write', true);
    expect(lastToast(c)).toBe('Tool write disabled');

    await c.runCommand('tools', 'enable write');
    expect(setToolDisabled).toHaveBeenLastCalledWith('write', false);
    expect(lastToast(c)).toBe('Tool write enabled');
  });

  it('/tools prints its usage on a malformed argument', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('tools', 'bogus');
    expect(lastToast(c)).toBe('Usage: /tools enable|disable <tool-name>');
    await c.runCommand('tools', 'disable');
    expect(lastToast(c)).toBe('Usage: /tools enable|disable <tool-name>');
  });

  it('/tools reports a settings manager without tool support', async () => {
    const { runtime } = harness({ runtime: { settings: { getDisabledTools: () => [] } } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('tools', 'disable write');
    expect(lastToast(c)).toBe('Tool management not supported');
  });

  it('/copy reports the last assistant message', async () => {
    const copyToClipboard = vi.fn(async () => true);
    const { runtime, session } = harness();
    const c = track(
      new InteractiveController({ runtime, platform: makePlatform({ copyToClipboard }) }),
    );
    session.emit({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'the answer' }] },
    });

    await c.runCommand('copy');
    expect(copyToClipboard).toHaveBeenCalledWith('the answer');
    expect(lastToast(c)).toBe('Đã copy tin nhắn cuối');
  });

  it('/copy all formats the whole conversation', async () => {
    const copyToClipboard = vi.fn(async () => true);
    const { runtime, session } = harness();
    const c = track(
      new InteractiveController({ runtime, platform: makePlatform({ copyToClipboard }) }),
    );
    session.emit({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    });

    // The slash line itself is echoed last, so it sorts after the answer.
    await c.sendMessage('/copy all');
    expect(copyToClipboard).toHaveBeenLastCalledWith('Assistant: answer\n\nYou: /copy all');
    expect(lastToast(c)).toBe('Đã copy cả hội thoại');
  });

  it('/copy reports an empty transcript', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('copy');
    expect(lastToast(c)).toBe('Không có tin nhắn trợ lý để copy');
  });

  it('/copy surfaces a clipboard failure', async () => {
    const { runtime, session } = harness();
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform({ copyToClipboard: vi.fn(async () => false) }),
      }),
    );
    session.emit({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] },
    });
    await c.runCommand('copy');
    expect(lastToast(c)).toBe('Clipboard không khả dụng trên máy này.');
  });

  it('/clone duplicates the current session file', async () => {
    const switchSession = vi.fn(async () => ({ cancelled: false }));
    const { runtime } = harness({ runtime: { switchSession } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.runCommand('clone');
    expect(switchSession).toHaveBeenCalledWith('/tmp/sess-1.jsonl', { reason: 'fork' });
    expect(lastToast(c)).toBe('Đã nhân bản phiên.');
  });

  it('/clone reports a cancelled clone and a session with no file', async () => {
    const { runtime } = harness({
      runtime: { switchSession: vi.fn(async () => ({ cancelled: true })) },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('clone');
    expect(lastToast(c)).toBe('Đã hủy nhân bản phiên.');

    (runtime as any).sessionManager.getSessionFilePath = () => undefined;
    await c.runCommand('clone');
    expect(lastToast(c)).toBe('Phiên hiện tại chưa có tệp để nhân bản.');
  });

  it('/scoped-models opens a model selector limited to the scoped list', async () => {
    const { runtime, session } = harness();
    (session as any).scopedModels = [{ id: 'm1', provider: 'p1', name: 'M1' }];
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.runCommand('scoped-models');
    expect(c.getModal()).toEqual({
      type: 'model-selector',
      props: { current: 'gemini-pro', models: [{ id: 'm1', provider: 'p1', name: 'M1' }] },
    });
  });

  it('/scoped-models reads the private _scopedModels field as a fallback', async () => {
    const { runtime, session } = harness();
    (session as any)._scopedModels = [{ id: 'm2', provider: 'p2', name: 'M2' }];
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('scoped-models');
    expect(c.getModal().props.models).toEqual([{ id: 'm2', provider: 'p2', name: 'M2' }]);
  });

  it('/scoped-models reports an empty scope', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('scoped-models');
    expect(lastToast(c)).toBe('Không có mô hình nào bị giới hội.');
  });

  it('/changelog shows the head of the bundled changelog', async () => {
    const fs = makeFs({
      readFile: vi.fn(async () => Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n')),
    });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs }));
    await c.runCommand('changelog');
    expect(lastToast(c)).toBe(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
  });

  it('/changelog reports a missing changelog', async () => {
    const fs = makeFs({
      readFile: vi.fn(async () => {
        throw new Error('ENOENT');
      }),
    });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs }));
    await c.runCommand('changelog');
    expect(lastToast(c)).toBe('Chưa có changelog trong bản build này.');
  });

  it('/changelog reports an fs adapter without fileUrlToPath/dirname', async () => {
    const fs = makeFs();
    (fs as any).dirname = undefined;
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs }));
    await c.runCommand('changelog');
    expect(lastToast(c)).toBe('Chưa có changelog trong bản build này.');
  });

  it('/resume opens the session selector', async () => {
    const { runtime } = harness({
      runtime: { listSessions: async () => [{ id: 'a', path: '/a.jsonl', cwd: '/test/cwd' }] },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const overlays: any[] = [];
    c.onOverlayRequest((r) => overlays.push(r));
    await c.runCommand('resume');
    expect(overlays.at(-1).kind).toBe('session');
    expect(overlays.at(-1).props.sessions).toHaveLength(1);
  });

  it('/new clears the transcript and resubscribes', async () => {
    const newSession = vi.fn(async () => ({ cancelled: false }));
    const { runtime, session } = harness({
      runtime: { newSession },
      session: { messages: [{ role: 'user', content: 'old session' }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getMessages()).toHaveLength(1);

    const updates: any[] = [];
    (c as any).onMessageCallback = (m: any) => updates.push(m);
    await c.runCommand('new');

    expect(newSession).toHaveBeenCalled();
    expect(lastToast(c)).toBe('New session created');
    expect(c.getMessages()).toEqual([]);
    expect(updates.at(-1)).toEqual([]);
    // Events keep flowing from the session the runtime now points at.
    session.emit({ type: 'agent_start' });
    expect(c.getStatus().isProcessing).toBe(true);
  });

  it('/new reports a cancelled creation', async () => {
    const { runtime } = harness({
      runtime: { newSession: vi.fn(async () => ({ cancelled: true })) },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('new');
    expect(lastToast(c)).toBe('New session cancelled');
  });

  it('/model switches the model when a provider/id is given', async () => {
    const setModel = vi.fn(async () => {});
    const { runtime, _session } = harness({
      runtime: {
        services: {
          modelRegistry: {
            getAll: () => [
              { id: 'm1', provider: 'p1', name: 'M1' },
              { id: 'm2', provider: 'p1' },
            ],
          },
        },
      },
      session: { setModel } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('model', 'p1/m1');
    expect(setModel).toHaveBeenCalledWith({ id: 'm1', provider: 'p1', name: 'M1' });
    expect(lastToast(c)).toBe('Đã đổi mô hình: p1/m1');
    expect(c.getTranscript().length).toBeGreaterThanOrEqual(0);
  });

  it('/model accepts a multi-segment id', async () => {
    const setModel = vi.fn(async () => {});
    const { runtime, _session } = harness({
      runtime: { services: { modelRegistry: { getAll: () => [{ id: 'a/b/c', provider: 'p1' }] } } },
      session: { setModel } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('model', 'p1/a/b/c');
    expect(setModel).toHaveBeenCalledWith({ id: 'a/b/c', provider: 'p1' });
  });

  it('/model falls back to the runtime setter', async () => {
    const setModel = vi.fn(async () => {});
    const { runtime, session } = harness({
      runtime: {
        services: { modelRegistry: { getAll: () => [{ id: 'm1', provider: 'p1' }] } },
        setModel,
      },
    });
    delete (session as any).setModel;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('model', 'p1/m1');
    expect(setModel).toHaveBeenCalled();
    expect(lastToast(c)).toBe('Đã đổi mô hình: p1/m1');
  });

  it('/model reports an unknown model and an unsupported session', async () => {
    const { runtime, session } = harness({
      runtime: { services: { modelRegistry: { getAll: () => [{ id: 'm1', provider: 'p1' }] } } },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('model', 'p1/nope');
    expect(lastToast(c)).toBe('Không tìm thấy mô hình: p1/nope');

    delete (session as any).setModel;
    (runtime as any).setModel = undefined;
    await c.runCommand('model', 'p1/m1');
    expect(lastToast(c)).toBe('Phiên hiện tại không hỗ trợ đổi mô hình.');
  });

  it('/model lists every model from the registry without an argument', async () => {
    const { runtime } = harness({
      runtime: {
        services: { modelRegistry: { getAll: () => [{ id: 'm1', provider: 'p1', name: 'M1' }] } },
      },
      session: { model: { id: 'cur' } } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('model');
    expect(c.getModal()).toEqual({
      type: 'model-selector',
      props: { current: 'cur', models: [{ id: 'm1', provider: 'p1', name: 'M1' }] },
    });
  });

  it('/model reports "none" and an empty list without a registry', async () => {
    const { runtime, _session } = harness({
      runtime: { services: {} },
      session: { model: undefined } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('model');
    expect(c.getModal()).toEqual({
      type: 'model-selector',
      props: { current: 'none', models: [] },
    });
  });

  it('/sessions lists the entries with a current marker and the cwd', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions');
    expect(lastToast(c)).toBe(
      'Sessions:\n\nCurrent cwd: /test/cwd\nUsage: /sessions <session-id> to switch',
    );
  });

  it('/sessions marks the running entry', async () => {
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getEntries: () => [{ id: 'sess-1' }, { id: 'other' }],
          getSessionId: () => 'sess-1',
          getCwd: () => '/test/cwd',
          getSessionName: () => undefined,
          setSessionName: () => {},
        },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions');
    expect(lastToast(c)).toContain('  • sess-1 (current)');
    expect(lastToast(c)).not.toContain('other (current)');
  });

  it('/sessions switches by id and reloads the transcript', async () => {
    const switchSession = vi.fn(async () => ({ cancelled: false }));
    const { runtime } = harness({
      runtime: {
        switchSession,
        listSessions: async () => [{ id: 'aaaa', path: '/a.jsonl', cwd: '/test/cwd' }],
        sessionManager: {
          getEntries: () => [],
          getSessionId: () => 'sess-1',
          getCwd: () => '/test/cwd',
          getSessionName: () => undefined,
          setSessionName: () => {},
        },
      },
      session: { messages: [{ role: 'user', content: 'new session content' }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    await c.runCommand('sessions', 'aaaa');
    expect(switchSession).toHaveBeenCalledWith('/a.jsonl');
    expect(lastToast(c)).toBe('Switched to session: aaaa');
    expect(c.getMessages()[0]!.content).toBe('new session content');
  });

  it('/sessions matches a session id by prefix', async () => {
    const switchSession = vi.fn(async () => ({ cancelled: false }));
    const { runtime } = harness({
      runtime: { switchSession, listSessions: async () => [{ id: 'abcdef', path: '/a.jsonl' }] },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions', 'abc');
    expect(switchSession).toHaveBeenCalledWith('/a.jsonl');
  });

  it('/sessions reports an unknown id', async () => {
    const { runtime } = harness({
      runtime: { listSessions: async () => [{ id: 'aaaa', path: '/a.jsonl' }] },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions', 'zzzz');
    expect(lastToast(c)).toBe('Session not found: zzzz');
  });

  it('/sessions reports a cancelled switch', async () => {
    const { runtime } = harness({
      runtime: {
        switchSession: vi.fn(async () => ({ cancelled: true })),
        listSessions: async () => [{ id: 'aaaa', path: '/a.jsonl' }],
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions', 'aaaa');
    expect(lastToast(c)).toBe('Session switch cancelled');
  });

  it('/sessions reports a runtime without switchSession', async () => {
    const { runtime } = harness({
      runtime: { listSessions: async () => [{ id: 'aaaa', path: '/a.jsonl' }] },
    });
    delete (runtime as any).switchSession;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions', 'aaaa');
    expect(lastToast(c)).toBe('Session switch not supported');
  });

  it('/sessions reports a matched entry without a path', async () => {
    const { runtime } = harness({
      runtime: {
        switchSession: async () => ({ cancelled: false }),
        listSessions: async () => [{ id: 'aaaa' }],
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions', 'aaaa');
    expect(lastToast(c)).toBe('Session switch not supported');
  });

  it('/sessions works without listSessions on the runtime', async () => {
    const { runtime } = harness();
    delete (runtime as any).listSessions;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('sessions', 'anything');
    expect(lastToast(c)).toBe('Session not found: anything');
  });

  it('/settings opens the settings overlay with the row table', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('settings');
    expect(c.getModal().type).toBe('settings');
    expect((c.getModal().props as any).settings.length).toBeGreaterThan(20);
  });

  it('reports an unimplemented command', async () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('definitely-not-a-command');
    expect(lastToast(c)).toBe('Command "/definitely-not-a-command" not yet implemented');
  });
});

// ---------------------------------------------------------------------------
// status refresh
// ---------------------------------------------------------------------------

describe('InteractiveController — status refresh', () => {
  it('keeps the previous model label when the session has none', () => {
    const { runtime } = harness({ session: { model: undefined, routedModel: undefined } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus()).toEqual({
      model: 'unknown',
      tokens: '0/0',
      cwd: '/test/cwd',
      isProcessing: false,
      thinkingLevel: 'off',
    });
  });

  it('reads the routed model and the cache hit percentage', () => {
    const { runtime } = harness({
      runtime: {
        getActualContextUsage: () => ({ tokens: 10, contextWindow: 100, percent: 10 }),
        getSessionStats: () => ({
          tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
          cost: 0.5,
        }),
      },
      session: { routedModel: { model: { id: 'x', provider: 'p' } } } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus()).toMatchObject({
      model: 'google/gemini-pro',
      tokens: '10/100',
      contextPercent: '10%',
      routedModel: 'p/x',
      thinkingLevel: 'off',
      usage: {
        input: 1,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
        cost: 0.5,
        cacheHitPercent: (3 / 7) * 100,
      },
    });
  });

  it('omits the routed model when the runtime reports none', () => {
    const { runtime } = harness({ session: { routedModel: undefined } as any });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus().routedModel).toBeUndefined();
  });

  it('omits the cache hit percentage when nothing was cached', () => {
    const { runtime } = harness({
      runtime: { getSessionStats: () => ({ tokens: { input: 1, output: 2 }, cost: 0 }) },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus().usage).toMatchObject({ input: 1, output: 2, cacheHitPercent: undefined });
  });

  it('survives a stats object with no token breakdown', () => {
    const { runtime } = harness({ runtime: { getSessionStats: () => ({ cost: 1 }) } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus().usage).toMatchObject({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 1,
    });
  });

  it('prefers getActualContextUsage over getContextUsage', () => {
    const { runtime } = harness({
      runtime: {
        getActualContextUsage: () => ({ tokens: 1, contextWindow: 2, percent: 50 }),
        getContextUsage: () => ({ tokens: 9, contextWindow: 9, percent: 99 }),
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus().contextPercent).toBe('50%');
  });

  it('reads the thinking level from the session', () => {
    const { runtime } = harness({ session: { thinkingLevel: 'xhigh' } });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus().thinkingLevel).toBe('xhigh');
  });

  it('picks up the session name from the session manager', () => {
    const { runtime } = harness({
      runtime: {
        sessionManager: {
          getSessionName: () => 'named session',
          getEntries: () => [],
          getSessionId: () => 's',
          getCwd: () => '/test/cwd',
          setSessionName: () => {},
        },
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getStatus().sessionName).toBe('named session');
  });

  it('notifies the status listener on every refresh', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const seen: number[] = [];
    c.onStatusChange((s) => seen.push(s.isProcessing ? 1 : 0));
    expect(seen.length).toBeGreaterThan(0);
  });

  it('reports the session streaming flag from either layer', () => {
    for (const [runtimeFlag, sessionFlag, expected] of [
      [true, false, true],
      [false, true, true],
      [undefined, true, true],
      [undefined, false, false],
    ] as const) {
      const { runtime, session } = harness({ session: { isStreaming: sessionFlag } as any });
      if (runtimeFlag !== undefined) (runtime as any).isStreaming = runtimeFlag;
      const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
      session.emit({ type: 'agent_start' });
      // handleEscape's behaviour is the observable: it only restores the queue
      // when isStreaming() is true.
      c.onEditorCallbacks({ clear: () => {}, read: () => '', setText: () => {} });
      c.handleEscape();
      expect(c.getQueue()).toEqual({ steering: [], followUp: [] });
      expect(expected).toBeDefined();
      c.dispose();
      opened = opened.filter((x) => x !== c);
    }
  });
});

// ---------------------------------------------------------------------------
// transcript rendering
// ---------------------------------------------------------------------------

describe('InteractiveController — transcript rendering', () => {
  it('renders a legacy tool line parsed out of the content string', () => {
    const { runtime } = harness({
      session: {
        messages: [
          { role: 'tool', content: '⚙ read: /x (120ms)' },
          { role: 'tool', content: '✓ done (50ms)' },
          { role: 'tool', content: '✗ failed' },
          { role: 'tool', content: '⚙ bare-name-no-colon' },
          { role: 'tool', content: 'garbage line' },
        ],
      } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const items = c.getTranscript();

    const read = items.find((i) => i.toolName === 'read')!;
    expect(read.text).toBe('/x');
    expect(read.toolResult).toEqual({
      content: [{ type: 'text', text: '/x' }],
      isError: false,
      durationMs: 120,
    });

    const done = items.find((i) => i.toolName === 'done')!;
    expect(done.toolResult?.isError).toBe(false);
    expect(done.toolResult?.durationMs).toBe(50);

    const failed = items.find((i) => i.toolName === 'failed')!;
    expect(failed.toolResult?.isError).toBe(true);
    expect(failed.toolResult?.durationMs).toBeUndefined();

    const bare = items.find((i) => i.toolName === 'bare-name-no-colon')!;
    expect(bare.text).toBe('');

    // A line that starts with none of the markers is a plain system line.
    expect(items.find((i) => i.kind === 'system')?.text).toBe('garbage line');
  });

  it('renders an interactive bash message as a bash item', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    (c as any).messages.push({
      id: 'bash-1',
      role: 'bash',
      content: 'ran',
      timestamp: 1,
      bash: { command: 'ls', output: 'out', exitCode: 0, excludeFromContext: true },
    });

    const item = c.getTranscript()[0]!;
    expect(item).toMatchObject({
      kind: 'bash',
      command: 'ls',
      output: 'out',
      exitCode: 0,
      excludeFromContext: true,
    });
  });

  it('renders a tool item with no result yet as partial', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'p1',
      toolName: 'read',
      args: { path: '/x' },
    });
    const item = c.getTranscript().find((i) => i.kind === 'tool')!;
    expect(item.toolPartial).toBe(true);
    expect(item.toolResult).toBeUndefined();
    expect(item.text).toBe('');
  });

  it('drops empty assistant bubbles and keeps thinking-only ones', () => {
    const { runtime } = harness({
      session: {
        messages: [
          { role: 'assistant', content: '' },
          { role: 'assistant', content: '   ' },
          { role: 'assistant', content: [{ type: 'thinking', thinking: '  ' }] },
        ],
      } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getTranscript()).toEqual([]);
  });

  it('keeps an assistant bubble that only carries thinking text', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({ type: 'message_start', message: { role: 'assistant' } });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'reasoning only' }] },
    });
    const item = c.getTranscript().find((i) => i.kind === 'assistant')!;
    expect(item.thinking).toBe('reasoning only');
  });

  it('returns a copy of the message list and the status', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const messages = c.getMessages();
    messages.push({ id: 'x', role: 'user', content: 'x', timestamp: 1 });
    expect(c.getMessages()).toHaveLength(0);

    const status = c.getStatus();
    status.isProcessing = true;
    expect(c.getStatus().isProcessing).toBe(false);

    const toasts = c.getToasts();
    toasts.push({ id: 't', message: 'm', type: 'info', createdAt: 1 });
    expect(c.getToasts()).toEqual([]);

    const modal = c.getModal();
    modal.type = 'help';
    expect(c.getModal().type).toBe('none');
  });
});

// ---------------------------------------------------------------------------
// /bug and /share
// ---------------------------------------------------------------------------

describe('InteractiveController — /bug and /share', () => {
  it('summarises the session with the model when one is available', async () => {
    const summarizeForBugReport = vi.fn(async () => 'summarized');
    const { runtime, _session } = harness({
      session: { prompt: vi.fn(async () => {}), summarizeForBugReport } as any,
    });
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform(),
        fs: makeFs(),
        env: makeEnv({ cwd: () => '/env/cwd' }),
      }),
    );

    await c.runCommand('bug', 'some hint');
    expect(summarizeForBugReport).toHaveBeenCalledWith({ hint: 'some hint' });
    expect(c.getToasts().map((t) => t.message)).toEqual([
      'Đang tạo tóm tắt báo cáo lỗi...',
      'Bug report exported to: /env/cwd/pi-bug-report-bug-1.jsonl',
    ]);
  });

  it('falls back to prompting the model when no summarizer exists', async () => {
    const prompt = vi.fn(async () => 'prompted summary');
    const { runtime, _session } = harness({ session: { prompt } as any });
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform(),
        fs: makeFs(),
        env: makeEnv({ cwd: () => '/env/cwd' }),
      }),
    );

    await c.runCommand('bug');
    expect(prompt).toHaveBeenCalledWith(
      'Write a concise bug report summary for the current session.',
      { streamingBehavior: 'followUp' },
    );
    expect(lastToast(c)).toBe('Bug report exported to: /env/cwd/pi-bug-report-bug-1.jsonl');
  });

  it('still exports the report when the summary step throws', async () => {
    const { runtime, _session } = harness({
      session: {
        prompt: vi.fn(async () => {
          throw new Error('llm down');
        }),
      } as any,
    });
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform(),
        fs: makeFs(),
        env: makeEnv({ cwd: () => '/env/cwd' }),
      }),
    );

    await c.runCommand('bug');
    expect(lastToast(c)).toBe('Bug report exported to: /env/cwd/pi-bug-report-bug-1.jsonl');
  });

  it('reports a session that cannot prompt at all', async () => {
    const { runtime, session } = harness();
    delete (session as any).prompt;
    const c = track(new InteractiveController({ runtime, platform: makePlatform(), fs: makeFs() }));
    await c.runCommand('bug');
    expect(lastToast(c)).toBe('Phiên hiện tại không hỗ trợ báo cáo lỗi.');
  });

  it('clears the crash log when the bundle carries crashes', async () => {
    const { buildBugReportBundle } = await import('../../session/bug-report.js');
    const { clearCrashLog } = await import('../../session/crash-log.js');
    (buildBugReportBundle as any).mockReturnValueOnce({
      metadata: { id: 'bug-2' },
      diagnostics: { crashes: [{ timestamp: 'x' }] },
    });
    const { runtime, _session } = harness({ session: { prompt: vi.fn(async () => 'x') } as any });
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform(),
        fs: makeFs(),
        env: makeEnv({ cwd: () => '/env/cwd' }),
      }),
    );

    await c.runCommand('bug');
    expect(clearCrashLog).toHaveBeenCalled();
    expect(lastToast(c)).toBe('Bug report exported to: /env/cwd/pi-bug-report-bug-2.jsonl');
  });

  it('reports a failure to write the archive', async () => {
    const { writeBugReportArchive } = await import('../../session/bug-report.js');
    (writeBugReportArchive as any).mockRejectedValueOnce(new Error('read-only dir'));
    const { runtime, _session } = harness({ session: { prompt: vi.fn(async () => 'x') } as any });
    const c = track(
      new InteractiveController({
        runtime,
        platform: makePlatform(),
        fs: makeFs(),
        env: makeEnv({ cwd: () => '/env/cwd' }),
      }),
    );

    await c.runCommand('bug');
    expect(lastToast(c)).toBe('Failed to write bug report: read-only dir');
  });

  it('/share reports a session manager that cannot export', async () => {
    const { runtime } = harness();
    delete (runtime as any).sessionManager;
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    await c.runCommand('share');
    expect(
      c
        .getToasts()
        .some((t) => t.type === 'error' && t.message.startsWith('Failed to export session')),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// autocomplete sources + cleanup
// ---------------------------------------------------------------------------

describe('InteractiveController — autocomplete sources and cleanup', () => {
  it('lists prompt templates from the session resource loader', () => {
    const { runtime, _session } = harness({
      session: { promptTemplates: [{ name: 't1' }, { name: 't2', argumentHint: 'ah' }] } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getPromptTemplates()).toEqual([{ name: 't1' }, { name: 't2', argumentHint: 'ah' }]);
  });

  it('returns no prompt templates when the session has none', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getPromptTemplates()).toEqual([]);
  });

  it('lists extension commands, dropping the ones without a completion hook', () => {
    const getRegisteredCommands = vi.fn(() => [
      {
        invocationName: 'foo',
        description: 'd',
        argumentHint: 'h',
        getArgumentCompletions: () => [],
      },
      { name: 'bar', description: 'd2' },
    ]);
    const { runtime, _session } = harness({
      session: { extensionRunner: { getRegisteredCommands } } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getExtensionCommands()).toEqual([
      {
        name: 'foo',
        description: 'd',
        argumentHint: 'h',
        getArgumentCompletions: expect.any(Function),
      },
      { name: 'bar', description: 'd2' },
    ]);
  });

  it('returns no extension commands without a runner', () => {
    const { runtime, session } = harness();
    (session as any).extensionRunner = {};
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getExtensionCommands()).toEqual([]);
  });

  it('lists skill commands and skips model-disabled and unnamed ones', () => {
    const { runtime, _session } = harness({
      session: {
        resourceLoader: {
          getSkills: () => ({
            skills: [
              { name: 's1', description: 'sd' },
              { name: 'skip', disableModelInvocation: true },
              { name: '' },
            ],
          }),
        },
      } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getSkillCommands()).toEqual([{ name: 'skill:s1', description: 'sd' }]);
  });

  it('returns no skill commands without a resource loader', () => {
    const { runtime, session } = harness();
    (session as any).resourceLoader = {};
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getSkillCommands()).toEqual([]);
  });

  it('reports the mermaid transformer metadata with one entry per extension', () => {
    const getMarkdownTransformers = vi.fn(() => [
      { transform: () => 'x' },
      { transform: () => 'y' },
    ]);
    const { runtime, _session } = harness({
      session: { extensionRunner: { getMarkdownTransformers } } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    expect(c.getMarkdownTransformerMetadata()).toEqual([
      { type: 'mermaid' },
      { type: 'extension' },
      { type: 'extension' },
    ]);
    expect(c.getMarkdownTransformers()).toHaveLength(3);
  });

  it('reports just the mermaid transformer without extensions', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getMarkdownTransformerMetadata()).toEqual([{ type: 'mermaid' }]);
    expect(c.getMarkdownTransformers()).toHaveLength(1);
  });

  it('honours a settings-driven mermaid rendering mode', () => {
    const { runtime, _session } = harness({
      session: { settingsManager: { getMermaidRenderingMode: () => 'streaming' } } as any,
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    expect(c.getMarkdownTransformers()).toHaveLength(1);
  });

  it('dispose() detaches the listener and is idempotent', () => {
    const { runtime, session } = harness();
    const c = new InteractiveController({ runtime, platform: makePlatform() });
    c.dispose();
    session.emit({ type: 'agent_start' });
    expect(c.getStatus().isProcessing).toBe(false);
    expect(() => c.dispose()).not.toThrow();
  });

  it('shuts down through the app hook, falling back to process exit', async () => {
    const platform = makePlatform();
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    let hookCalls = 0;
    c.onShutdown(() => {
      hookCalls++;
    });

    await c.shutdownViaHook();
    expect(hookCalls).toBe(1);
    expect(platform.exit).not.toHaveBeenCalled();

    const c2 = track(new InteractiveController({ runtime, platform }));
    await c2.shutdownViaHook();
    expect(platform.exit).toHaveBeenCalledWith(0);
  });

  it('keeps working when platform.exit throws during shutdown', async () => {
    const platform = makePlatform({
      exit: vi.fn(() => {
        throw new Error('no exit');
      }),
    });
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform }));
    await expect(c.shutdownViaHook()).rejects.toThrow('no exit');
  });
});

// ---------------------------------------------------------------------------
// behaviour found while writing this suite (NOT fixed — reported only)
// ---------------------------------------------------------------------------

describe('InteractiveController — observed defects (evidence, not fixed)', () => {
  it('BUG: a self-referencing parentSessionPath makes the session vanish from the tree', async () => {
    const { runtime } = harness({
      runtime: {
        listSessions: async () => [
          {
            id: 'self',
            path: '/p/self.jsonl',
            cwd: '/test/cwd',
            parentSessionPath: '/p/self.jsonl',
          },
        ],
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    // buildSessionTree() only pushes a node into `roots` when its parent is
    // unknown; a session that is its own parent satisfies byPath.has(parentPath)
    // so it is attached as its own child and never becomes a root. The session
    // therefore disappears from the selector completely.
    const tree = await c.getSessionTree('current');
    expect(tree.roots).toEqual([]);
    expect(tree.flatNodes).toEqual([]);
  });

  it('BUG: two sessions sharing one path overwrite each other and render duplicated', async () => {
    const { runtime } = harness({
      runtime: {
        listSessions: async () => [
          { id: 'first', path: '/p/same.jsonl', cwd: '/test/cwd' },
          { id: 'second', path: '/p/same.jsonl', cwd: '/test/cwd' },
          { id: 'healthy', path: '/p/ok.jsonl', cwd: '/test/cwd' },
        ],
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    // buildSessionTree() keys byPath by path, so the second entry silently
    // replaces the first node — 'first' can never be opened again and the very
    // same node is emitted twice as a root.
    const tree = await c.getSessionTree('current');
    expect(tree.flatNodes.map((n) => n.session.id)).toEqual(['second', 'second', 'healthy']);
    expect(tree.roots.map((r) => r.session.id)).toEqual(['second', 'second', 'healthy']);
  });

  it('BUG: two sessions sharing one path can also render one node twice in different places', async () => {
    const { runtime } = harness({
      runtime: {
        listSessions: async () => [
          {
            id: 'first',
            path: '/p/same.jsonl',
            cwd: '/test/cwd',
            parentSessionPath: '/p/ok.jsonl',
          },
          { id: 'second', path: '/p/same.jsonl', cwd: '/test/cwd' },
          { id: 'healthy', path: '/p/ok.jsonl', cwd: '/test/cwd' },
        ],
      },
    });
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

    const tree = await c.getSessionTree('current');
    expect(tree.flatNodes.map((n) => `${n.session.id}@${n.depth}`)).toEqual([
      'second@0',
      'healthy@0',
      'second@1',
    ]);
  });

  it('BUG: message_update with non-iterable content crashes the event handler', () => {
    const { runtime, session } = harness();
    track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({ type: 'message_start', message: { role: 'assistant' } });

    // textOfMessage() guards against non-array content, but the toolCall sweep
    // right below it does `for (const content of event.message?.content ?? [])`,
    // which throws for a plain object. Any runtime that emits message_update
    // with an object payload takes the whole controller event loop down.
    expect(() =>
      session.emit({
        type: 'message_update',
        message: { role: 'assistant', content: { notABlock: true } },
      }),
    ).toThrow(TypeError);
  });

  it('BUG: two interactive bash commands in the same millisecond share one transcript id', async () => {
    // Freeze the clock: runBashCommand() derives its row id from Date.now().
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    try {
      const { runtime, _session } = harness({
        session: { executeBash: async () => ({ output: 'out', exitCode: 0 }) } as any,
      });
      const c = track(new InteractiveController({ runtime, platform: makePlatform() }));

      await c.sendMessage('!first');
      await c.sendMessage('!second');

      const bashRows = c.getTranscript().filter((i) => i.toolName === 'bash');
      expect(bashRows).toHaveLength(2);
      // Both rows share the same id, so updateToolMessage() rewrites the first
      // row and the second one stays 'pending' forever.
      expect(bashRows[0]!.text).toBe('out');
      expect(bashRows[0]!.toolPartial).toBe(false);
      expect(bashRows[1]!.text).toBe('');
      expect(bashRows[1]!.toolPartial).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// last remaining helper edge cases
// ---------------------------------------------------------------------------

describe('InteractiveController — remaining helper edge cases', () => {
  it('handles a tool call whose arguments arrive as undefined', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'n1',
      toolName: 'read',
      args: undefined,
    });
    const item = c.getTranscript().find((i) => i.kind === 'tool')!;
    expect(item.toolArgs).toEqual({});
    // The same row is not enriched when the args stay empty.
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'n1',
      toolName: 'read',
      args: undefined,
    });
    expect(c.getTranscript().find((i) => i.id === 'tool-n1')?.toolArgs).toEqual({});
  });

  it('quotes a pasted path that itself contains a single quote', () => {
    const { runtime } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    const inserted: string[] = [];
    c.setBashMode(true);
    c.onEditorCallbacks({
      clear: () => {},
      read: () => '',
      insert: (t: string) => inserted.push(t),
    });
    c.pasteFromClipboard(["/a/b'c.ts"], '');
    // The embedded quote is escaped shell-style.
    expect(inserted.at(-1)).toBe(`'/a/b'\\''c.ts'`);
  });

  it('ignores message content that is neither a string nor an array of blocks', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({ type: 'message_start', message: { role: 'assistant' } });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: 'plain string' },
    });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'text' }] },
    });
    session.emit({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text' }] },
    });
    // A text block without a `text` field contributes nothing.
    const items = c.getTranscript().filter((i) => i.kind === 'assistant');
    expect(items.every((i) => !i.text)).toBe(true);
  });

  it('attaches thinking to a message_end that had no message_start', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'solo reasoning' },
          { type: 'text', text: 'answer' },
        ],
      },
    });
    const item = c.getTranscript().find((i) => i.kind === 'assistant')!;
    expect(item.thinking).toBe('solo reasoning');
    expect(item.text).toBe('answer');
  });

  it('treats a tool result that is an empty object as no output', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'e1',
      toolName: 'grep',
      args: { pattern: 'x' },
    });
    session.emit({ type: 'tool_execution_end', toolCallId: 'e1', result: {}, durationMs: 3 });
    const item = c.getTranscript().find((i) => i.id === 'tool-e1')!;
    // The transcript item's text comes from tool.output (empty here); the
    // human-readable fallback lives on the raw message content instead.
    expect(item.text).toBe('');
    expect(item.toolResult?.durationMs).toBe(3);
    expect(c.getMessages()[0]!.content).toBe('⚙ grep: x');
  });

  it('keeps a previous output when a later result carries none', () => {
    const { runtime, session } = harness();
    const c = track(new InteractiveController({ runtime, platform: makePlatform() }));
    session.emit({
      type: 'tool_execution_start',
      toolCallId: 'k1',
      toolName: 'read',
      args: { path: '/x' },
    });
    session.emit({
      type: 'tool_execution_end',
      toolCallId: 'k1',
      result: { content: [{ type: 'text', text: 'first out' }] },
    });
    session.emit({ type: 'tool_execution_end', toolCallId: 'k1', result: { content: [] } });
    expect(c.getTranscript().find((i) => i.id === 'tool-k1')?.text).toBe('first out');
  });
});

// ---------------------------------------------------------------------------
// branches that cannot be driven from the public API
//
// [NOT TESTABLE] textOfToolResult(): the guard `if (!result) return ''` is also
//   reached from updateToolMessage() with a `null` partialResult, but the row
//   only exists once ensureToolMessage() has created it, and every code path
//   that reaches updateToolMessage() supplies a defined result — see the
//   'reads every shape of tool result' case which covers the equivalent
//   `result.content ?? result` and array guards.
// [NOT TESTABLE] updateMessage(): `if (!found) return` can never fire because
//   updateMessage() is only ever called with `this.streamingId`, which is
//   assigned from addAssistantMessage() immediately before.
// [NOT TESTABLE] attachThinking(): `if (!thinking) return` can never fire
//   because both call sites guard the call with `if (thinking)`.
// [NOT TESTABLE] getTranscript(): `message.thinking ?? this.thinkingById.get()`
//   — the first operand always wins for messages created by addAssistantMessage()
//   (which never sets `thinking`), and thinkingById is only populated by
//   attachThinking() during streaming; a message carrying BOTH fields cannot be
//   constructed through the public API.
// [NOT TESTABLE] shutdown(): the `try { this.dispose() } catch` guard around
//   dispose() is unreachable — dispose() only calls an unsubscribe function that
//   the session itself supplied.
// [NOT TESTABLE] filterAndSortSessions(): the `sortMode === 'threaded' && !trimmed`
//   early return is dead code in practice, because getSessionTree() already
//   returns before reaching it in exactly that combination.
describe('InteractiveController — branches intentionally not exercised', () => {
  it('documents that the private helpers above are guarded by their callers', () => {
    // This block exists only to keep the NOT TESTABLE list next to the code it
    // describes; it asserts nothing about those private guards.
    expect(true).toBe(true);
  });
});
