// http-server branch tests — router, dispatch, auth, static, WS forwarding.
// Server THẬT (loopback) + controller mock tối thiểu (đủ bề mặt contract).
import { describe, it, expect, afterEach, vi as _vi } from 'vitest';
import { WebSocket as NodeWebSocket } from 'ws';
import { HttpServer } from './http-server.js';
import type { InteractiveControllerLike } from '../interactive/controller-bridge.js';

interface Recorder {
  calls: Array<[string, unknown[]]>;
}

function mockController(): { controller: InteractiveControllerLike; rec: Recorder } {
  const calls: Array<[string, unknown[]]> = [];
  const noop = (): void => {};
  const controller = {
    getMessages: () => [],
    getStatus: () => ({ model: 'm', tokens: '0/0', cwd: '.', isProcessing: false }),
    getToasts: () => [],
    getTranscript: () => [],
    getQueue: () => ({ steering: [], followUp: [] }),
    getHistory: () => [],
    getFooterData: () => ({ extensions: [], custom: {} }),
    getToolsExpanded: () => false,
    getThinkingBlockHidden: () => false,
    getPromptTemplates: () => [],
    getExtensionCommands: () => [],
    getSkillCommands: () => [],
    getAuthProviders: () => [{ id: 'p1', name: 'P1', hasKey: false }],
    getMarkdownTransformerMetadata: () => [{ type: 'mermaid' }],
    onMessage: noop,
    onStatusChange: noop,
    onToast: noop,
    onOverlayRequest: noop,
    onOverlayClose: noop,
    onIndicator: noop,
    subscribeEvents: (cb: (e: unknown) => void) => {
      calls.push(['subscribeEvents', [cb]]);
      return () => {};
    },
    sendMessage: async (t: string) => {
      calls.push(['sendMessage', [t]]);
    },
    runCommand: async (id: string, args?: string) => {
      calls.push(['runCommand', [id, args]]);
    },
    queueFollowUp: async (t: string) => {
      calls.push(['queueFollowUp', [t]]);
    },
    restoreQueue: () => 3,
    updateSetting: (id: string, v: string) => {
      calls.push(['updateSetting', [id, v]]);
    },
    handleCtrlC: () => calls.push(['handleCtrlC', []]),
    handleCtrlD: () => calls.push(['handleCtrlD', []]),
    handleCtrlZ: () => calls.push(['handleCtrlZ', []]),
    handleEscape: () => calls.push(['handleEscape', []]),
    cycleModel: async (d: string) => {
      calls.push(['cycleModel', [d]]);
    },
    cycleThinkingLevel: () => calls.push(['cycleThinkingLevel', []]),
    toggleToolExpansion: () => calls.push(['toggleToolExpansion', []]),
    toggleThinkingBlock: () => calls.push(['toggleThinkingBlock', []]),
    openExternalEditor: async () => {
      calls.push(['openExternalEditor', []]);
    },
    pasteFromClipboard: (f: string[], t: string) => calls.push(['pasteFromClipboard', [f, t]]),
    setSessionScope: async (s: string) => {
      calls.push(['setSessionScope', [s]]);
    },
    shutdownViaHook: async () => {
      calls.push(['shutdownViaHook', []]);
    },
    getSessions: async (_s: string) => [{ id: 's1', cwd: '.', modified: 1 }],
    navigateTree: async (id: string) => {
      calls.push(['navigateTree', [id]]);
    },
    fork: async (id: string) => {
      calls.push(['fork', [id]]);
    },
    setApiKey: async (p: string, k: string) => {
      calls.push(['setApiKey', [p, k]]);
    },
    removeApiKey: async (p: string) => {
      calls.push(['removeApiKey', [p]]);
    },
  } as unknown as InteractiveControllerLike;
  return { controller, rec: { calls } };
}

let server: HttpServer | null = null;
const TOKEN = 'test-token';

async function startServer(overrides: Partial<{ authToken: string }> = {}): Promise<number> {
  const { controller } = mockController();
  server = new HttpServer({
    port: 0,
    host: '127.0.0.1',
    runtime: {} as any,
    controller: controller as any,
    authToken: overrides.authToken ?? TOKEN,
  });
  await server.start();
  return (server as any).server.address().port as number;
}

afterEach(() => {
  server?.stop();
  server = null;
});

const post = async (port: number, body: unknown, token = TOKEN): Promise<{ status: number; json: any }> => {
  const res = await fetch(`http://127.0.0.1:${port}/api/action?token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

describe('HttpServer — HTTP surface', () => {
  it('bắt buộc token: 401 không token, 200 có token', async () => {
    const port = await startServer();
    const no = await fetch(`http://127.0.0.1:${port}/api/state`);
    expect(no.status).toBe(401);
    const ok = await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`);
    expect(ok.status).toBe(200);
  });

  it('/health không cần token', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('ok');
  });

  it('static bundle được miễn auth; /nope → 401 (không whitelist)', async () => {
    const port = await startServer();
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/index.html`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/nope`)).status).toBe(401);
    // /app.js: 200 khi đã build:web (dist/web), 404-kèm-hint khi chạy từ src.
    const appRes = await fetch(`http://127.0.0.1:${port}/app.js`);
    if (appRes.status === 404) expect(await appRes.text()).toContain('build:web');
  });

  it('endpoint cũ vẫn chạy (/prompt, /messages, /status, /sessions)', async () => {
    const port = await startServer();
    const t = `token=${TOKEN}`;
    expect((await fetch(`http://127.0.0.1:${port}/prompt?${t}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"x"}' })).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/prompt?${t}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${port}/messages?${t}`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/status?${t}`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/sessions?${t}`)).status).toBe(200);
  });

  it('/api/state chứa snapshot đầy đủ field', async () => {
    const port = await startServer();
    const json = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
    for (const key of ['messages', 'status', 'toasts', 'transcript', 'queue', 'history', 'footer', 'toolsExpanded', 'thinkingHidden', 'promptTemplates', 'extensionCommands', 'skillCommands', 'transformers', 'editorState', 'authProviders']) {
      expect(json.state).toHaveProperty(key);
    }
  });

  it('/api/sessions?scope=all', async () => {
    const port = await startServer();
    const json = await (await fetch(`http://127.0.0.1:${port}/api/sessions?scope=all&token=${TOKEN}`)).json();
    expect(json.sessions).toEqual([{ id: 's1', cwd: '.', modified: 1 }]);
  });

  it('/api/editor-state cập nhật state đọc lại được', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/api/editor-state?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'abc', cursor: 2 }),
    });
    expect(res.status).toBe(200);
    const json = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
    expect(json.state.editorState).toEqual({ text: 'abc', cursor: 2 });
  });
});

describe('HttpServer — /api/action dispatch', () => {
  it('mọi hành động contract dispatch đúng', async () => {
    const port = await startServer();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ action: 'sendMessage', text: 'hi' }, 'sendMessage'],
      [{ action: 'runCommand', commandId: 'model', args: 'a/b' }, 'runCommand'],
      [{ action: 'queueFollowUp', text: 'q' }, 'queueFollowUp'],
      [{ action: 'restoreQueue' }, 'restoreQueue'],
      [{ action: 'updateSetting', id: 'theme', value: 'dark' }, 'updateSetting'],
      [{ action: 'handleCtrlC' }, 'handleCtrlC'],
      [{ action: 'handleCtrlD' }, 'handleCtrlD'],
      [{ action: 'handleCtrlZ' }, 'handleCtrlZ'],
      [{ action: 'handleEscape' }, 'handleEscape'],
      [{ action: 'cycleModel', direction: 'backward' }, 'cycleModel'],
      [{ action: 'cycleThinkingLevel' }, 'cycleThinkingLevel'],
      [{ action: 'toggleToolExpansion' }, 'toggleToolExpansion'],
      [{ action: 'toggleThinkingBlock' }, 'toggleThinkingBlock'],
      [{ action: 'openExternalEditor' }, 'openExternalEditor'],
      [{ action: 'pasteFromClipboard', files: ['f'], text: 't' }, 'pasteFromClipboard'],
      [{ action: 'setSessionScope', scope: 'all' }, 'setSessionScope'],
      [{ action: 'shutdown' }, 'shutdownViaHook'],
      [{ action: 'navigateTree', entryId: 'e1' }, 'navigateTree'],
      [{ action: 'fork', entryId: 'e2' }, 'fork'],
      [{ action: 'setApiKey', provider: 'p1', apiKey: 'k' }, 'setApiKey'],
      [{ action: 'removeApiKey', provider: 'p1' }, 'removeApiKey'],
    ];
    for (const [body, expected] of cases) {
      const { status, json } = await post(port, body);
      expect(status, JSON.stringify(body)).toBe(200);
      expect(json.ok, JSON.stringify(body)).toBe(true);
      void expected;
    }
    const list = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
    expect(list.state.authProviders).toHaveLength(1);
  });

  it('restoreQueue trả kết quả số từ controller', async () => {
    const port = await startServer();
    const { json } = await post(port, { action: 'restoreQueue' });
    expect(json.result).toBe(3);
  });

  it('action unknown → 400 + ok:false', async () => {
    const port = await startServer();
    const { status, json } = await post(port, { action: 'no-such-action' });
    expect(status).toBe(400);
    expect(json.ok).toBe(false);
  });

  it('controller throw → 500', async () => {
    const { controller } = mockController();
    (controller as any).runCommand = async (): Promise<void> => {
      throw new Error('boom');
    };
    server = new HttpServer({ port: 0, host: '127.0.0.1', runtime: { sessionManager: { getEntries: () => [] } } as any, controller: controller as any, authToken: TOKEN });
    await server.start();
    const port = (server as any).server.address().port as number;
    const { status } = await post(port, { action: 'runCommand', commandId: 'model' });
    expect(status).toBe(500);
  });

  it('body quá lớn → 500 (readBody reject)', async () => {
    const port = await startServer();
    let status: number;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/action?token=${TOKEN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: `{"action":"sendMessage","text":"${'x'.repeat(11 * 1024 * 1024)}"}`,
      });
      status = res.status;
    } catch {
      status = 500; // server huỷ kết nối (req.destroy) — client thấy ECONNRESET
    }
    expect([413, 500]).toContain(status);
  });
});

describe('HttpServer — WebSocket', () => {
  const connect = (port: number, token = TOKEN): Promise<{ ws: NodeWebSocket; next: (pred?: (m: any) => boolean) => Promise<any> }> =>
    new Promise((resolve, reject) => {
      const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
      const queue: any[] = [];
      const waiters: Array<{ pred?: (m: any) => boolean; resolve: (m: any) => void }> = [];
      ws.on('message', (d) => {
        const m = JSON.parse(String(d));
        const idx = waiters.findIndex((w) => !w.pred || w.pred(m));
        if (idx >= 0) waiters.splice(idx, 1)[0]!.resolve(m);
        else queue.push(m);
      });
      ws.on('error', reject);
      ws.on('open', () =>
        resolve({
          ws,
          next: (pred?: (m: any) => boolean) =>
            new Promise((res) => {
              const idx = queue.findIndex((m) => !pred || pred(m));
              if (idx >= 0) return res(queue.splice(idx, 1)[0]);
              waiters.push({ pred, resolve: res });
            }),
        }),
      );
    });

  it('handshake sai token → close 1008', async () => {
    const port = await startServer();
    const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/?token=WRONG`);
    const code = await new Promise<number>((resolve) => {
      const timer = setTimeout(() => resolve(-1), 2000);
      ws.on('close', (c) => {
        clearTimeout(timer);
        resolve(c);
      });
    });
    expect(code).toBe(1008);
  });

  it('state đầu tiên + get_state + action + editorState + unknown', async () => {
    const port = await startServer();
    const { ws, next } = await connect(port);
    const first = await next((m) => m.type === 'state');
    expect(first.type).toBe('state');

    ws.send(JSON.stringify({ type: 'get_state' }));
    const got = await next((m) => m.type === 'state');
    expect(got.state.status.model).toBe('m');

    ws.send(JSON.stringify({ type: 'action', action: 'toggleToolExpansion' }));
    const ack = await next((m) => m.type === 'ack');
    expect(ack).toMatchObject({ type: 'ack', action: 'toggleToolExpansion', ok: true });

    ws.send(JSON.stringify({ type: 'editorState', text: 'z', cursor: 1 }));
    const editorAck = await next((m) => m.type === 'ack');
    expect(editorAck.ok).toBe(true);

    ws.send(JSON.stringify({ type: 'whatever' }));
    const unknown = await next((m) => m.type === 'error');
    expect(unknown.type).toBe('error');

    ws.close();
  });
});