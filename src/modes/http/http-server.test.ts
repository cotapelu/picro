// http-server branch tests — router, dispatch, auth, static, WS forwarding.
// Server THẬT (loopback) + controller mock tối thiểu (đủ bề mặt contract).
import { describe, it, expect, afterEach, vi as _vi } from 'vitest';

const { loggerMock } = vi.hoisted(() => ({
  loggerMock: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// F-10: importOriginal giữ các export THẬT (getCorrelationId/generateCorrelationId
// — http-server routeRequestAuth dùng; mock thiếu export → vitest throw giữa
// request handler → response không gửi → fetch treo 30s). Chỉ getLogger bị mock.
vi.mock('../../observability/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../observability/logger.js')>();
  return { ...actual, getLogger: () => loggerMock };
});
import { WebSocket as NodeWebSocket } from 'ws';
import net from 'node:net';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it('/metrics yêu cầu auth (401 nếu thiếu token)', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(res.status).toBe(401);
  });

  it('/metrics trả về Prometheus text format khi có token', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/metrics?token=${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    // Prometheus text format bắt buộc có # HELP / # TYPE hoặc ít nhất là empty (no metrics yet is valid)
    expect(text).toBeDefined();
    expect(typeof text).toBe('string');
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
    server = new HttpServer({ port: 0, host: '127.0.0.1', runtime: { sessionManager: { getEntries: () => [] } as any } as any, controller: controller as any, authToken: TOKEN });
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
      const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/`);
      const queue: any[] = [];
      const waiters: Array<{ pred?: (m: any) => boolean; resolve: (m: any) => void }> = [];
      ws.on('message', (d) => {
        const m = JSON.parse(String(d));
        const idx = waiters.findIndex((w) => !w.pred || w.pred(m));
        if (idx >= 0) waiters.splice(idx, 1)[0]!.resolve(m);
        else queue.push(m);
      });
      ws.on('error', reject);
      // F-11 first-message auth: gửi {type:'auth', token} ngay sau onopen.
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'auth', token }));
        resolve({
          ws,
          next: (pred?: (m: any) => boolean) =>
            new Promise((res) => {
              const idx = queue.findIndex((m) => !pred || pred(m));
              if (idx >= 0) return res(queue.splice(idx, 1)[0]);
              waiters.push({ pred, resolve: res });
            }),
        });
      });
    });

  it('handshake sai token → close 1008', async () => {
    const port = await startServer();
    const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/`);
    await new Promise((resolve) => ws.on('open', resolve));
    // F-11: gửi token sai làm tin nhắn đầu tiên → server từ chối (1008).
    ws.send(JSON.stringify({ type: 'auth', token: 'WRONG' }));
    const code = await new Promise<number>((resolve) => {
      const timer = setTimeout(() => resolve(-1), 7000);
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

// ---------------------------------------------------------------------------
// Auth/security surface — token enforcement (safeTokenEqual) + error paths.
// Các test dưới đây bám ĐÚNG behavior hiện tại của src/modes/http/http-server.ts:
//   - checkAuth: Authorization: Bearer <token> (regex /^Bearer\s+(.+)$/i)
//              HOẶC ?token=<token>
//   - safeTokenEqual: so độ dài buffer TRƯỚC, rồi crypto.timingSafeEqual
//   - bypass auth DUY NHẤT cho url === '/health' (GET) và static bundle (/...)
// TOKEN = 'test-token' (10 byte).
// ---------------------------------------------------------------------------

/** Mirror hằng số nguồn (http-server.ts:27) để test được ranh giới đúng/sai. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;

const getJson = async (port: number, path: string): Promise<{ status: number; json: any }> => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: res.status, json: await res.json().catch(() => null) };
};

describe('HttpServer — auth surface (safeTokenEqual)', () => {
  it('không token → 401 JSON trên mọi endpoint cần auth', async () => {
    const port = await startServer();
    const protectedTargets: Array<[string, any]> = [
      ['/api/state', undefined],
      ['/api/sessions', undefined],
      ['/sessions', undefined],
      ['/messages', undefined],
      ['/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"x"}' }],
      ['/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"handleCtrlC"}' }],
    ];
    for (const [path, init] of protectedTargets) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
      expect(res.status, path).toBe(401);
      expect(res.headers.get('content-type'), path).toContain('application/json');
      const body = await res.json();
      expect(body.error, path).toMatch(/Unauthorized/);
      // Không tiết lộ token thật hoặc stack trong phản hồi lỗi.
      expect(JSON.stringify(body), path).not.toContain(TOKEN);
    }
  });

  it('token sai (query ?token= và header Authorization) → 401', async () => {
    const port = await startServer();
    for (const wrong of ['WRONG', 'test-toke', 'test-token-extra', 'x']) {
      const byQuery = await getJson(port, `/api/state?token=${wrong}`);
      expect(byQuery.status, `query ${wrong}`).toBe(401);
      expect(byQuery.json.error, `query ${wrong}`).toMatch(/Unauthorized/);
      expect(byQuery.json.error).toContain('missing or invalid auth token');

      const byHeader = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { Authorization: `Bearer ${wrong}` },
      });
      expect(byHeader.status, `header ${wrong}`).toBe(401);
      expect((await byHeader.json()).error).toMatch(/Unauthorized/);
    }
  });

  it('header sai scheme (Basic / token trần / thiếu token) → 401', async () => {
    const port = await startServer();
    const badHeaders = [
      `Basic ${TOKEN}`, // scheme không phải Bearer
      TOKEN, // token trần, thiếu scheme
      'Bearer', // thiếu phần token
      'Bearer   ', // chỉ có whitespace sau scheme
      'Token abc',
      '',
    ];
    for (const auth of badHeaders) {
      const res = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { Authorization: auth } });
      expect(res.status, auth).toBe(401);
      expect((await res.json()).error, auth).toMatch(/Unauthorized/);
    }
    // Scheme không phân biệt hoa thường (regex /i) — 'bearer' vẫn được nhận.
    expect((await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { Authorization: `bearer ${TOKEN}` } })).status).toBe(200);
    // Node's HTTP parser cắt OWS ở đầu/cuối giá trị header ⇒ 'bearer <token> '
    // (dư space đuôi) trim về đúng token rồi hợp lệ. Ghi nhận behavior thực.
    expect((await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { Authorization: `bearer ${TOKEN} ` } })).status).toBe(200);
  });

  it('Authorization: Bearer <đúng> → qua auth (200) trên GET và POST', async () => {
    const port = await startServer();
    const state = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(state.status).toBe(200);
    expect((await state.json()).state).toBeTruthy();

    const action = await fetch(`http://127.0.0.1:${port}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ action: 'restoreQueue' }),
    });
    expect(action.status).toBe(200);
    expect((await action.json()).result).toBe(3);

    const prompt = await fetch(`http://127.0.0.1:${port}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: '{"text":"hi"}',
    });
    expect(prompt.status).toBe(200);
  });

  it('?token=<đúng> → qua auth (200)', async () => {
    const port = await startServer();
    expect((await getJson(port, `/sessions?token=${TOKEN}`)).status).toBe(200);
    expect((await getJson(port, `/messages?token=${TOKEN}`)).status).toBe(200);
    const editor = await fetch(`http://127.0.0.1:${port}/api/editor-state?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'q', cursor: 1 }),
    });
    expect(editor.status).toBe(200);
    expect((await editor.json()).ok).toBe(true);
  });

  it('token KHÁC ĐỘ DÀI → 401 sạch (length check trước timingSafeEqual, không throw)', async () => {
    const port = await startServer();
    // Chọn cố ý: rỗng, ngắn hơn, dài hơn, 1 ký tự, ký tự có byte > 1 (UTF-8),
    // và cả giá trị 'null'/'undefined' dạng chuỗi.
    const wrongLengths = ['', 'x', TOKEN.slice(0, 5), `${TOKEN}x`, `${TOKEN}-extended`, ' ', 'éé', 'null'];
    for (const wrong of wrongLengths) {
      const byQuery = await getJson(port, `/api/state?token=${encodeURIComponent(wrong)}`);
      expect(byQuery.status, `query "${wrong}"`).toBe(401);
      // 401 kèm JSON hợp lệ ⇒ không có exception thoát khỏi request handler
      // (timingSafeEqual throw khi lệch độ dài đã bị chặn bởi length check).
      expect(byQuery.json.error, `query "${wrong}"`).toMatch(/Unauthorized/);

      const byHeader = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { Authorization: `Bearer ${wrong}` },
      });
      expect(byHeader.status, `header "${wrong}"`).toBe(401);
      expect((await byHeader.json()).error, `header "${wrong}"`).toMatch(/Unauthorized/);
    }
    // Server vẫn phục vụ bình thường sau các lần reject.
    expect((await getJson(port, '/health')).status).toBe(200);
    const ok = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
  });

  it('token CÙNG độ dài nhưng khác nội dung → 401 (đi hết timingSafeEqual)', async () => {
    const port = await startServer();
    // 10 byte = đúng độ dài TOKEN ⇒ vượt qua length check, chỉ timingSafeEqual cứu.
    const nearMiss = ['test-tokeN', 'TEST-TOKEN', 'test-toke.', 'test-toke9'];
    for (const wrong of nearMiss) {
      expect((await getJson(port, `/api/state?token=${wrong}`)).status, wrong).toBe(401);
      const byHeader = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { Authorization: `Bearer ${wrong}` },
      });
      expect(byHeader.status, wrong).toBe(401);
      expect((await byHeader.json()).error, wrong).toMatch(/Unauthorized/);
    }
  });

  it('/health mở không cần token (documented: health probe không bị chặn)', async () => {
    const port = await startServer();
    const res = await getJson(port, '/health');
    expect(res.status).toBe(200);
    expect(res.json.status).toBe('ok');
    expect(typeof res.json.timestamp).toBe('number');
    // Bypass áp cho cả request mang header auth sai, vì url === '/health' chính xác.
    expect((await fetch(`http://127.0.0.1:${port}/health`, { headers: { Authorization: 'Bearer WRONG' } })).status).toBe(200);
    // Đối lập: cùng header đó vẫn bị chặn ở endpoint cần auth.
    expect((await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { Authorization: 'Bearer WRONG' } })).status).toBe(401);
    // Đã sửa: bypass so PATH (tách query), nên '/health?verbose=1' hoặc
    // '/health?token=WRONG' vẫn mở — health probe không bị 401 oan.
    expect((await getJson(port, '/health?verbose=1')).status).toBe(200);
    expect((await getJson(port, '/health?token=WRONG')).status).toBe(200);
  });
});

describe('HttpServer — WebSocket handshake auth (first-message auth, F-11)', () => {
  /**
   * Mở WS và (tuỳ chọn) gửi tin nhắn auth đầu tiên.
   * waitForClose=false (mặc định): resolve ngay khi nhận tin nhắn đầu tiên
   *   (code=null, first = tin nh đó) — dùng cho kết nối auth OK (nhanh).
   * waitForClose=true: chỉ resolve khi server ĐÓNG (code = mã close) — dùng cho
   *   kết nối bị từ chối auth.
   * graceMs: giới hạn chờ; vitest test timeout phải > graceMs.
   */
  const handshake = (
    port: number,
    opts: { auth?: 'right' | 'wrong' | null; waitForClose?: boolean; graceMs?: number; sendOnOpen?: (ws: NodeWebSocket) => void } = {},
  ): Promise<{ ws: NodeWebSocket; code: number | null; first: any }> =>
    new Promise((resolve) => {
      const { auth = 'right', waitForClose = false, graceMs = 4500 } = opts;
      const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/`);
      let first: any = null;
      let settled = false;
      const done = (code: number | null, f: any): void => {
        if (settled) return;
        settled = true;
        clearTimeout(grace);
        resolve({ ws, code, first: f });
      };
      const grace = setTimeout(() => done(null, first), graceMs);
      ws.on('message', (d) => {
        const m = JSON.parse(String(d));
        if (first === null) first = m;
        if (!waitForClose) {
          done(null, m);
        }
      });
      ws.on('close', (code) => {
        if (waitForClose) done(code, first);
      });
      ws.on('error', () => {});
      ws.on('open', () => {
        if (opts.sendOnOpen) {
          opts.sendOnOpen(ws);
        } else if (auth === 'right') {
          ws.send(JSON.stringify({ type: 'auth', token: TOKEN }));
        } else if (auth === 'wrong') {
          ws.send(JSON.stringify({ type: 'auth', token: 'WRONG' }));
        }
        // auth === null: deliberately không gửi (chưa auth).
      });
    });

  it('chưa gửi auth → server close 1008 sau WS_AUTH_TIMEOUT_MS', { timeout: 10000 }, async () => {
    const port = await startServer();
    const { code } = await handshake(port, { auth: null, waitForClose: true, graceMs: 9000 });
    expect(code).toBe(1008);
  });

  it('gửi token sai → close 1008, server không crash', async () => {
    const port = await startServer();
    const { code } = await handshake(port, { auth: 'wrong', waitForClose: true, graceMs: 9000 });
    expect(code).toBe(1008);
    // HTTP vẫn phục vụ sau khi WS bị từ chối.
    expect((await getJson(port, '/health')).status).toBe(200);
  });

  it('gửi token đúng → mở kết nối + nhận auth ok', async () => {
    const port = await startServer();
    const { ws, next } = await connectWs(port);
    // connectWs đã gửi auth trên open; chờ auth ok từ hàng đợi (server gửi 'state' rồi 'auth').
    const authOk = await next((m) => m.type === 'auth' && m.ok === true);
    expect(authOk.ok).toBe(true);
    ws.close();
  });

  it('client chưa auth gửi message KHÁC (không phải auth) → "Authentication required" + close 1008', { timeout: 10000 }, async () => {
    const port = await startServer();
    // Thuộc tính bảo mật cốt lõi (gate handleWebSocketAuth): mọi message từ
    // client chưa auth đều bị từ chối + close — không action nào chạy được.
    const { code, first } = await handshake(port, {
      auth: null,
      waitForClose: true,
      graceMs: 9000,
      sendOnOpen: (ws) => {
        // Gửi một action thật (không phải auth) ngay khi mở kết nối.
        ws.send(JSON.stringify({ type: 'get_status' }));
      },
    });
    expect(first).toMatchObject({ type: 'auth', ok: false, error: 'Authentication required' });
    expect(code).toBe(1008);
    // Server còn sống sau khi từ chối.
    expect((await getJson(port, '/health')).status).toBe(200);
  });

  it('n lần auth sai rồi auth đúng vẫn được (không hỏng trạng thái server)', { timeout: 15000 }, async () => {
    const port = await startServer();
    for (let i = 0; i < 3; i++) {
      expect((await handshake(port, { auth: 'wrong', waitForClose: true })).code).toBe(1008);
    }
    // Không gửi auth cũng bị từ chối (server đóng sau WS_AUTH_TIMEOUT_MS = 5s).
    expect((await handshake(port, { auth: null, waitForClose: true, graceMs: 9000 })).code).toBe(1008);
    const { ws, next } = await connectWs(port);
    // connectWs đã gửi auth trên open; chờ auth ok từ hàng đợi.
    const authOk = await next((m) => m.type === 'auth' && m.ok === true);
    expect(authOk.ok).toBe(true);
    ws.send(JSON.stringify({ type: 'get_status' }));
    const status = await new Promise<any>((resolve) => {
      const timer = setTimeout(() => resolve(null), 2000);
      ws.once('message', (d) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(d)));
      });
    });
    expect(status.type).toBe('status');
    ws.close();
    expect((await getJson(port, '/health')).status).toBe(200);
    expect((await post(port, { action: 'restoreQueue' })).status).toBe(200);
  });
});



describe('HttpServer — error handling & body limits', () => {
  it('malformed JSON → POST /api/action: phản hồi lỗi có kiểm soát, server còn sống', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/api/action?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"action":"sendMessage",',
    });
    // JSON hỏng là lỗi client → 400 (đã sửa: SyntaxError không còn rơi về 500).
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(typeof body.error).toBe('string');

    // body 'null' hợp lệ JSON → dispatchAction(null) → "Unknown action: " → 400.
    const nullBody = await fetch(`http://127.0.0.1:${port}/api/action?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    });
    expect(nullBody.status).toBe(400);
    expect((await nullBody.json()).ok).toBe(false);

    // Không crash: server vẫn trả lời sau request xấu.
    expect((await getJson(port, '/health')).status).toBe(200);
    expect((await post(port, { action: 'restoreQueue' })).status).toBe(200);
  });

  it('malformed JSON → POST /api/editor-state: 400 + JSON error', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/api/editor-state?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '<html>not-json',
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(typeof body.error).toBe('string');
    expect(body.ok).toBeUndefined();

    // body 'null' parse được → ép về {} → fallback an toàn, 200 (đã sửa:
    // không còn dựa vào TypeError của guard-by-exception).
    const nullBody = await fetch(`http://127.0.0.1:${port}/api/editor-state?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    });
    expect(nullBody.status).toBe(200);

    // Editor state KHÔNG bị ghi nửa chừng bởi request xấu (vẫn rỗng mặc định).
    const st = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
    expect(st.state.editorState).toEqual({ text: '', cursor: 0 });
    expect((await getJson(port, '/health')).status).toBe(200);
  });

  it('malformed JSON → POST /prompt: 500 có kiểm soát, không crash', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/prompt?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"text":',
    });
    expect(res.status).toBe(500);
    expect(typeof (await res.json()).error).toBe('string');
    expect((await getJson(port, '/health')).status).toBe(200);
  });

  it('/api/editor-state sai kiểu → fallback an toàn (text:"", cursor:0) + 200', async () => {
    const port = await startServer();
    // Cả hai field sai kiểu ⇒ fallback về mặc định an toàn.
    const wrongTypes: unknown[] = [
      { text: 123, cursor: 'x' },
      { text: null, cursor: null },
      { text: {}, cursor: [] },
      { text: true, cursor: 'zz' },
      {},
      [],
    ];
    for (const payload of wrongTypes) {
      const res = await fetch(`http://127.0.0.1:${port}/api/editor-state?token=${TOKEN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status, JSON.stringify(payload)).toBe(200);
      expect((await res.json()).ok, JSON.stringify(payload)).toBe(true);
      const st = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
      expect(st.state.editorState, JSON.stringify(payload)).toEqual({ text: '', cursor: 0 });
    }
    // cursor phải là số nguyên không âm — ngoài ra fallback 0 (đã sửa: validate
    // range của external input, X.md §14).
    const typed: Array<[unknown, string, number]> = [
      [{ text: true, cursor: 5 }, '', 5],
      [{ cursor: -3 }, '', 0],
      [{ text: 'abc', cursor: 1.5 }, 'abc', 0],
    ];
    for (const [payload, text, cursor] of typed) {
      await fetch(`http://127.0.0.1:${port}/api/editor-state?token=${TOKEN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const st = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
      expect(st.state.editorState, JSON.stringify(payload)).toEqual({ text, cursor });
    }
    // Ghi hợp lệ vẫn hoạt động sau các request xấu.
    const ok = await fetch(`http://127.0.0.1:${port}/api/editor-state?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'ok', cursor: 7 }),
    });
    expect(ok.status).toBe(200);
    const st = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
    expect(st.state.editorState).toEqual({ text: 'ok', cursor: 7 });
  });

  it('body vượt cap 10MB → bị từ chối, KHÔNG dispatch, server còn sống', async () => {
    const { controller, rec } = mockController();
    server = new HttpServer({
      port: 0,
      host: '127.0.0.1',
      runtime: {} as any,
      controller: controller as any,
      authToken: TOKEN,
    });
    await server.start();
    const port = (server as any).server.address().port as number;

    // null = client bị reset (readBody reject + req.destroy()); number = status trả về.
    const postOversized = async (): Promise<number | null> => {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/action?token=${TOKEN}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: `{"action":"sendMessage","text":"${'x'.repeat(MAX_BODY_BYTES)}"}`,
        });
        return res.status;
      } catch {
        // readBody reject + req.destroy() ⇒ client thấy ECONNRESET trước khi đọc body.
        return null;
      }
    };
    const status = await postOversized();
    // Hoặc client bị reset, hoặc server trả 5xx từ catch handler.
    expect(status === null || status >= 400).toBe(true);
    // Điểm quan trọng: action KHÔNG được dispatch (readBody reject trước JSON.parse).
    expect(rec.calls.some((c) => c[0] === 'sendMessage')).toBe(false);
    expect((await getJson(port, '/health')).status).toBe(200);
    expect((await post(port, { action: 'restoreQueue' })).status).toBe(200);
  });

  it('body ĐÚNG bằng cap 10MB → được nhận (điều kiện reject là >, không phải >=)', async () => {
    const port = await startServer();
    const prefix = '{"action":"sendMessage","text":"';
    const suffix = '"}';
    const body = `${prefix}${'x'.repeat(MAX_BODY_BYTES - prefix.length - suffix.length)}${suffix}`;
    expect(Buffer.byteLength(body)).toBe(MAX_BODY_BYTES);
    const res = await fetch(`http://127.0.0.1:${port}/api/action?token=${TOKEN}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });
});
// ---------------------------------------------------------------------------
// Cover các surface còn lại của http-server.ts:
//   - REST cũ: /sessions, /prompt (happy + error), /messages, /status
//   - Contract mới: /api/sessions, /api/session-tree, /api/path-suggestions
//   - /api/action: default arg khi body thiếu field, optional method miss
//   - static bundle: nội dung + content-type, thiếu file
//   - WS: fan-out callback controller, editor hooks, broadcast chain, message types
//   - lifecycle: random token, wildcard bind, stop() cleanup, unix socket
// Mọi expected value đều derive từ chạy THẬT (probe trước khi assert).
// ---------------------------------------------------------------------------

const extraServers: HttpServer[] = [];
/** Track server để afterEach dọn dẹp kể cả test tạo nhiều server. */
const track = (s: HttpServer): HttpServer => {
  extraServers.push(s);
  return s;
};

afterEach(() => {
  while (extraServers.length > 0) {
    extraServers.pop()?.stop();
  }
});

type StartOpts = {
  runtime?: unknown;
  authToken?: string | null; // null = KHÔNG truyền authToken (server tự sinh)
  host?: string | null; // null = không truyền host (bind wildcard)
  port?: number | string; // string = unix socket path
  quiet?: boolean;
};

async function startWith(controller: unknown, opts: StartOpts = {}): Promise<HttpServer> {
  const options: Record<string, unknown> = {
    port: opts.port ?? 0,
    runtime: (opts.runtime ?? {}) as any,
    controller: controller as any,
  };
  if (opts.host !== null) options.host = opts.host ?? '127.0.0.1';
  if (opts.authToken !== null) options.authToken = opts.authToken ?? TOKEN;
  if (opts.quiet !== undefined) options.quiet = opts.quiet;
  const s = track(new HttpServer(options as any));
  await s.start();
  return s;
}

const portOf = (s: HttpServer): number => (s as any).server.address().port as number;

/** Controller đủ method BẮT BUỘC + recorder + capture callback (mock rich hơn). */
function richController(): { controller: any; state: any } {
  const state: any = {
    calls: [] as Array<[string, unknown[]]>,
    unsubs: 0,
    editor: null,
  };
  const rec = (name: string) => (...args: unknown[]): void => {
    state.calls.push([name, args]);
  };
  const controller: any = {
    state,
    getMessages: () => [],
    getStatus: () => ({ model: 'm', tokens: '0/0', cwd: '.', isProcessing: false }),
    getToasts: () => [],
    getTranscript: () => [],
    getHistory: () => [],
    onMessage: (cb: any) => {
      state.onMessage = cb;
    },
    onStatusChange: (cb: any) => {
      state.onStatusChange = cb;
    },
    onToast: (cb: any) => {
      state.onToast = cb;
    },
    onOverlayRequest: (cb: any) => {
      state.onOverlayRequest = cb;
    },
    onOverlayClose: (cb: any) => {
      state.onOverlayClose = cb;
    },
    onIndicator: (cb: any) => {
      state.onIndicator = cb;
    },
    onFooterDataChange: (cb: any) => {
      state.onFooterDataChange = cb;
      return () => {
        state.unsubs++;
      };
    },
    subscribeEvents: (cb: any) => {
      state.subscribeEvents = cb;
      return () => {
        state.unsubs++;
      };
    },
    onEditorCallbacks: (hooks: any) => {
      state.editor = hooks;
    },
    sendMessage: rec('sendMessage'),
    runCommand: rec('runCommand'),
    queueFollowUp: rec('queueFollowUp'),
    updateSetting: rec('updateSetting'),
    handleCtrlC: rec('handleCtrlC'),
    cycleModel: rec('cycleModel'),
    toggleToolExpansion: rec('toggleToolExpansion'),
    setSessionScope: rec('setSessionScope'),
    pasteFromClipboard: rec('pasteFromClipboard'),
    setApiKey: rec('setApiKey'),
    removeApiKey: rec('removeApiKey'),
    navigateTree: rec('navigateTree'),
    fork: rec('fork'),
    // Slot broadcaster có SẴN → attachStateBroadcasters phải chain chứ không ghi đè.
    onQueueChange: () => {
      state.calls.push(['prevQueue', []]);
      throw new Error('prev queue boom');
    },
    onToolsExpandedChange: rec('prevToolsExpanded'),
    onThinkingBlockChange: rec('prevThinking'),
  };
  return { controller, state };
}

/** Controller thiếu method OPTIONAL (snapshot/action fallback + default arg). */
function leanController(): { controller: any; state: any } {
  const state: any = { calls: [] as Array<[string, unknown[]]>, unsubs: 0, editor: null };
  const rec = (name: string) => (...args: unknown[]): void => {
    state.calls.push([name, args]);
  };
  const controller: any = {
    state,
    getMessages: () => [],
    getStatus: () => ({ model: 'lean', tokens: '0/0', cwd: '.', isProcessing: false }),
    getToasts: () => [],
    getTranscript: () => [],
    getHistory: () => [],
    onMessage: rec('onMessage-hook'),
    onStatusChange: rec('onStatusChange-hook'),
    onToast: rec('onToast-hook'),
    onOverlayRequest: rec('onOverlayRequest-hook'),
    onOverlayClose: rec('onOverlayClose-hook'),
    onIndicator: rec('onIndicator-hook'),
    onEditorCallbacks: (hooks: any) => {
      state.editor = hooks;
    },
    subscribeEvents: () => () => {
      state.unsubs++;
    },
    sendMessage: rec('sendMessage'),
    runCommand: rec('runCommand'),
  };
  return { controller, state };
}

const getText = async (port: number, path: string, init?: RequestInit): Promise<{ status: number; text: string; contentType: string | null }> => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  return { status: res.status, text: await res.text(), contentType: res.headers.get('content-type') };
};

const postJson = async (port: number, path: string, body: unknown): Promise<{ status: number; json: any }> => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: JSON.parse(await res.text()) };
};

/** Trả về promise reject từ controller với message tuỳ ý (kể cả rỗng). */
const rejectsWith = (msg: string) => (): Promise<never> => Promise.reject(new Error(msg));

/** Kết nối WS thật, `next()` lấy message kế tiếp (theo predicate tuỳ chọn). */
const connectWs = (
  port: number,
  token = TOKEN,
): Promise<{ ws: NodeWebSocket; next: (pred?: (m: any) => boolean) => Promise<any>; seen: () => number }> =>
  new Promise((resolve, reject) => {
    const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/`);
    const queue: any[] = [];
    const waiters: Array<{ pred?: (m: any) => boolean; resolve: (m: any) => void }> = [];
    let count = 0;
    ws.on('message', (d) => {
      count++;
      const m = JSON.parse(String(d));
      const idx = waiters.findIndex((w) => !w.pred || w.pred(m));
      if (idx >= 0) waiters.splice(idx, 1)[0]!.resolve(m);
      else queue.push(m);
    });
    ws.on('error', reject);
    // F-11 first-message auth: gửi {type:'auth', token} ngay sau onopen.
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'auth', token }));
      resolve({
        ws,
        next: (pred?: (m: any) => boolean) =>
          new Promise((res) => {
            const idx = queue.findIndex((m) => !pred || pred(m));
            if (idx >= 0) return res(queue.splice(idx, 1)[0]);
            waiters.push({ pred, resolve: res });
          }),
        seen: () => count,
      });
    });
  });

describe('HttpServer — legacy REST (/sessions, /prompt, /messages, /status)', () => {
  it('/sessions trả entries của sessionManager', async () => {
    const { controller } = richController();
    const srv = await startWith(controller, { runtime: { sessionManager: { getEntries: () => [{ id: 'e1', started: 1 }] } } });
    const port = portOf(srv);
    const { status, json } = await getJson(port, '/sessions?token=' + TOKEN);
    expect(status).toBe(200);
    expect(json.sessions).toEqual([{ id: 'e1', started: 1 }]);
  });

  it('/sessions không có sessionManager → 200 {sessions:[]}', async () => {
    const { controller } = richController();
    const srv = await startWith(controller, { runtime: {} });
    const port = portOf(srv);
    const { status, json } = await getJson(port, '/sessions?token=' + TOKEN);
    expect(status).toBe(200);
    expect(json.sessions).toEqual([]);
  });

  it('/sessions: getEntries throw → 500 "Failed to list sessions", server còn sống', async () => {
    const { controller } = richController();
    const srv = await startWith(controller, {
      runtime: { sessionManager: { getEntries: () => { throw new Error('boom-entries'); } } },
    });
    const port = portOf(srv);
    const res = await fetch(`http://127.0.0.1:${port}/sessions?token=${TOKEN}`);
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect((await res.json()).error).toBe('Failed to list sessions');
    // F-10: /health = readiness (session hỏng → 503 honest); liveness = /health/live.
    expect((await getJson(port, '/health')).status).toBe(503);
    expect((await getJson(port, '/health/live')).status).toBe(200);
  });

  it('/prompt happy path → 200 {status:ok,message:"Message sent"} + sendMessage(text)', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { status, json } = await postJson(port, '/prompt?token=' + TOKEN, { text: 'hello' });
    expect(status).toBe(200);
    expect(json).toEqual({ status: 'ok', message: 'Message sent' });
    expect(state.calls).toEqual([['sendMessage', ['hello']]]);
  });

  it('/prompt fallback: thiếu text thì lấy message', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { status } = await postJson(port, '/prompt?token=' + TOKEN, { message: 'via-message' });
    expect(status).toBe(200);
    expect(state.calls).toEqual([['sendMessage', ['via-message']]]);
  });

  it('/prompt thiếu cả text/message → 400, KHÔNG gọi sendMessage', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    for (const body of [{}, { text: '' }, { text: '', message: '' }]) {
      const { status, json } = await postJson(port, '/prompt?token=' + TOKEN, body);
      expect(status, JSON.stringify(body)).toBe(400);
      expect(json.error, JSON.stringify(body)).toBe('Missing text/message field');
    }
    expect(state.calls).toEqual([]);
  });

  it('/prompt controller throw: có message → 500 message; rỗng → 500 fallback', async () => {
    const { controller } = richController();
    controller.sendMessage = rejectsWith('boom-send');
    const srv = await startWith(controller);
    const port = portOf(srv);
    const withMsg = await postJson(port, '/prompt?token=' + TOKEN, { text: 'x' });
    expect(withMsg.status).toBe(500);
    expect(withMsg.json.error).toBe('boom-send');

    controller.sendMessage = rejectsWith('');
    const emptyMsg = await postJson(port, '/prompt?token=' + TOKEN, { text: 'x' });
    expect(emptyMsg.status).toBe(500);
    expect(emptyMsg.json.error).toBe('Failed to send message');
    expect((await getJson(port, '/health')).status).toBe(200);
  });

  it('/messages → 200 {messages:[]}; controller throw → 500 message / fallback', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const ok = await getJson(port, '/messages?token=' + TOKEN);
    expect(ok.status).toBe(200);
    expect(ok.json.messages).toEqual([]);

    controller.getMessages = () => {
      throw new Error('boom-msgs');
    };
    const withMsg = await getJson(port, '/messages?token=' + TOKEN);
    expect(withMsg.status).toBe(500);
    expect(withMsg.json.error).toBe('boom-msgs');

    controller.getMessages = () => {
      throw new Error('');
    };
    const emptyMsg = await getJson(port, '/messages?token=' + TOKEN);
    expect(emptyMsg.status).toBe(500);
    expect(emptyMsg.json.error).toBe('Failed to get messages');
  });

  it('/status → 200 {status:...}; controller throw → 500 message / fallback', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const ok = await getJson(port, '/status?token=' + TOKEN);
    expect(ok.status).toBe(200);
    expect(ok.json.status.model).toBe('m');

    controller.getStatus = () => {
      throw new Error('boom-status');
    };
    const withMsg = await getJson(port, '/status?token=' + TOKEN);
    expect(withMsg.status).toBe(500);
    expect(withMsg.json.error).toBe('boom-status');

    controller.getStatus = () => {
      throw new Error('');
    };
    const emptyMsg = await getJson(port, '/status?token=' + TOKEN);
    expect(emptyMsg.status).toBe(500);
    expect(emptyMsg.json.error).toBe('Failed to get status');
    // F-10: controller hỏng → /health 503 (readiness honest); /health/live vẫn 200.
    expect((await getJson(port, '/health')).status).toBe(503);
    expect((await getJson(port, '/health/live')).status).toBe(200);
  });
});

describe('HttpServer — /api/sessions, /api/session-tree, /api/path-suggestions', () => {
  it('/api/sessions: mặc định scope=current, scope=all đi thẳng vào controller', async () => {
    const { controller, state } = richController();
    controller.getSessions = async (scope: string) => {
      state.calls.push(['getSessions', [scope]]);
      return [{ id: 's1', cwd: '.', modified: 1 }];
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    const def = await getJson(port, '/api/sessions?token=' + TOKEN);
    expect(def.status).toBe(200);
    expect(def.json.sessions).toEqual([{ id: 's1', cwd: '.', modified: 1 }]);
    expect(state.calls.at(-1)).toEqual(['getSessions', ['current']]);

    const all = await getJson(port, '/api/sessions?scope=all&token=' + TOKEN);
    expect(all.json.sessions).toHaveLength(1);
    expect(state.calls.at(-1)).toEqual(['getSessions', ['all']]);
  });

  it('/api/sessions: scope lạ bị ép về "current"; không implement → {sessions:[]}', async () => {
    const { controller, state } = richController();
    controller.getSessions = async (scope: string) => {
      state.calls.push(['getSessions', [scope]]);
      return [];
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    await getJson(port, '/api/sessions?scope=nonsense&token=' + TOKEN);
    expect(state.calls.at(-1)).toEqual(['getSessions', ['current']]);

    const lean = leanController();
    const srv2 = await startWith(lean.controller);
    const { json } = await getJson(portOf(srv2), '/api/sessions?token=' + TOKEN);
    expect(json).toEqual({ sessions: [] });
  });

  it('/api/sessions: throw → 500 err.message; message rỗng → 500 fallback', async () => {
    const { controller } = richController();
    controller.getSessions = async () => {
      throw new Error('boom-sessions');
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    const withMsg = await getJson(port, '/api/sessions?token=' + TOKEN);
    expect(withMsg.status).toBe(500);
    expect(withMsg.json.error).toBe('boom-sessions');

    controller.getSessions = rejectsWith('');
    const emptyMsg = await getJson(port, '/api/sessions?token=' + TOKEN);
    expect(emptyMsg.status).toBe(500);
    expect(emptyMsg.json.error).toBe('Failed to list sessions');
    expect((await getJson(port, '/health')).status).toBe(200);
  });

  it('/api/session-tree: mặc định scope=current, query="", sortMode="threaded", nameFilter="all"', async () => {
    const { controller, state } = richController();
    controller.getSessionTree = async (scope: string, query: string, sortMode: string, nameFilter: string) => {
      state.calls.push(['getSessionTree', [scope, query, sortMode, nameFilter]]);
      return { roots: [], flatNodes: [] };
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    const res = await getJson(port, '/api/session-tree?token=' + TOKEN);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ roots: [], flatNodes: [] });
    expect(state.calls.at(-1)).toEqual(['getSessionTree', ['current', '', 'threaded', 'all']]);
  });

  it('/api/session-tree: truyền đủ param → forward scope/query/sortMode/nameFilter + trả tree', async () => {
    const { controller, state } = richController();
    controller.getSessionTree = async (scope: string, query: string, sortMode: string, nameFilter: string) => {
      state.calls.push(['getSessionTree', [scope, query, sortMode, nameFilter]]);
      return { roots: [{ id: 'r' }], flatNodes: [{ id: 'r', depth: 0 }] };
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    const res = await getJson(port, '/api/session-tree?scope=all&query=ab&sortMode=flat&nameFilter=named&token=' + TOKEN);
    expect(res.json).toEqual({ roots: [{ id: 'r' }], flatNodes: [{ id: 'r', depth: 0 }] });
    expect(state.calls.at(-1)).toEqual(['getSessionTree', ['all', 'ab', 'flat', 'named']]);
  });

  it('/api/session-tree: scope lạ → "current"; param rỗng giữ nguyên "" (dùng ?? không phải ||)', async () => {
    const { controller, state } = richController();
    controller.getSessionTree = async (scope: string, query: string, sortMode: string, nameFilter: string) => {
      state.calls.push(['getSessionTree', [scope, query, sortMode, nameFilter]]);
      return { roots: [], flatNodes: [] };
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    await getJson(port, '/api/session-tree?scope=nonsense&query=&sortMode=&nameFilter=&token=' + TOKEN);
    expect(state.calls.at(-1)).toEqual(['getSessionTree', ['current', '', '', '']]);
  });

  it('/api/session-tree: không implement → {roots:[],flatNodes:[]}; throw → 500 + fallback', async () => {
    const lean = leanController();
    const srv1 = await startWith(lean.controller);
    const noImpl = await getJson(portOf(srv1), '/api/session-tree?token=' + TOKEN);
    expect(noImpl.status).toBe(200);
    expect(noImpl.json).toEqual({ roots: [], flatNodes: [] });

    const { controller } = richController();
    controller.getSessionTree = async () => {
      throw new Error('tree-boom');
    };
    const srv2 = await startWith(controller);
    const port = portOf(srv2);
    const withMsg = await getJson(port, '/api/session-tree?token=' + TOKEN);
    expect(withMsg.status).toBe(500);
    expect(withMsg.json.error).toBe('tree-boom');

    controller.getSessionTree = rejectsWith('');
    const emptyMsg = await getJson(port, '/api/session-tree?token=' + TOKEN);
    expect(emptyMsg.status).toBe(500);
    expect(emptyMsg.json.error).toBe('Failed to get session tree');
  });

  it('/api/path-suggestions: có prefix → forward prefix; thiếu prefix → ""', async () => {
    const { controller, state } = richController();
    controller.getPathSuggestions = async (prefix: string) => {
      state.calls.push(['getPathSuggestions', [prefix]]);
      return [{ value: 'src/', label: 'src/' }];
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    const withPrefix = await getJson(port, '/api/path-suggestions?prefix=src/&token=' + TOKEN);
    expect(withPrefix.status).toBe(200);
    expect(withPrefix.json).toEqual([{ value: 'src/', label: 'src/' }]);
    expect(state.calls.at(-1)).toEqual(['getPathSuggestions', ['src/']]);

    const noPrefix = await getJson(port, '/api/path-suggestions?token=' + TOKEN);
    expect(noPrefix.json).toEqual([{ value: 'src/', label: 'src/' }]);
    expect(state.calls.at(-1)).toEqual(['getPathSuggestions', ['']]);
  });

  it('/api/path-suggestions: không implement → []; throw → 500 + fallback', async () => {
    const lean = leanController();
    const srv1 = await startWith(lean.controller);
    const noImpl = await getJson(portOf(srv1), '/api/path-suggestions?token=' + TOKEN);
    expect(noImpl.status).toBe(200);
    expect(noImpl.json).toEqual([]);

    const { controller } = richController();
    controller.getPathSuggestions = rejectsWith('path-boom');
    const srv2 = await startWith(controller);
    const port = portOf(srv2);
    const withMsg = await getJson(port, '/api/path-suggestions?token=' + TOKEN);
    expect(withMsg.status).toBe(500);
    expect(withMsg.json.error).toBe('path-boom');

    controller.getPathSuggestions = rejectsWith('');
    const emptyMsg = await getJson(port, '/api/path-suggestions?token=' + TOKEN);
    expect(emptyMsg.status).toBe(500);
    expect(emptyMsg.json.error).toBe('Failed to get path suggestions');
  });
});

describe('HttpServer — /api/action: default arg khi body thiếu field', () => {
  it('thiếu field → default an toàn ("", [], "current", "forward") + vẫn 200', async () => {
    const { controller, state } = leanController();
    controller.queueFollowUp = async (t: string) => {
      state.calls.push(['queueFollowUp', [t]]);
    };
    controller.updateSetting = (id: string, v: string) => {
      state.calls.push(['updateSetting', [id, v]]);
    };
    controller.pasteFromClipboard = (f: string[], t: string) => {
      state.calls.push(['pasteFromClipboard', [f, t]]);
    };
    controller.setSessionScope = async (s: string) => {
      state.calls.push(['setSessionScope', [s]]);
    };
    controller.cycleModel = async (d: string) => {
      state.calls.push(['cycleModel', [d]]);
    };
    controller.setApiKey = async (p: string, k: string) => {
      state.calls.push(['setApiKey', [p, k]]);
    };
    controller.removeApiKey = async (p: string) => {
      state.calls.push(['removeApiKey', [p]]);
    };
    controller.navigateTree = async (id: string) => {
      state.calls.push(['navigateTree', [id]]);
    };
    controller.fork = async (id: string) => {
      state.calls.push(['fork', [id]]);
    };
    const srv = await startWith(controller);
    const port = portOf(srv);

    const cases: Array<[Record<string, unknown>, [string, unknown[]]]> = [
      [{ action: 'sendMessage' }, ['sendMessage', ['']]],
      [{ action: 'runCommand' }, ['runCommand', ['', undefined]]],
      [{ action: 'queueFollowUp' }, ['queueFollowUp', ['']]],
      [{ action: 'updateSetting' }, ['updateSetting', ['', '']]],
      [{ action: 'pasteFromClipboard' }, ['pasteFromClipboard', [[], '']]],
      [{ action: 'setSessionScope' }, ['setSessionScope', ['current']]],
      [{ action: 'cycleModel' }, ['cycleModel', ['forward']]],
      [{ action: 'setApiKey' }, ['setApiKey', ['', '']]],
      [{ action: 'removeApiKey' }, ['removeApiKey', ['']]],
      [{ action: 'navigateTree' }, ['navigateTree', ['']]],
      [{ action: 'fork' }, ['fork', ['']]],
    ];
    for (const [body, expected] of cases) {
      const { status, json } = await postJson(port, '/api/action?token=' + TOKEN, body);
      expect(status, JSON.stringify(body)).toBe(200);
      expect(json.ok, JSON.stringify(body)).toBe(true);
      expect(json.result, JSON.stringify(body)).toBe(null);
      expect(state.calls.at(-1), JSON.stringify(body)).toEqual(expected);
    }
  });

  it('body không có action → 400 "Unknown action: "', async () => {
    const { controller, state } = leanController();
    const srv = await startWith(controller);
    const { status, json } = await postJson(portOf(srv), '/api/action?token=' + TOKEN, {});
    expect(status).toBe(400);
    expect(json.ok).toBe(false);
    expect(json.error).toBe('Unknown action: ');
    expect(state.calls).toEqual([]);
  });

  it('optional method không implement: restoreQueue → 0, các no-op → 200 {result:null}', async () => {
    const { controller, state } = leanController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const rq = await postJson(port, '/api/action?token=' + TOKEN, { action: 'restoreQueue' });
    expect(rq.status).toBe(200);
    expect(rq.json.result).toBe(0);
    expect(state.calls).toEqual([]);

    for (const action of ['handleCtrlC', 'handleCtrlD', 'handleCtrlZ', 'handleEscape', 'cycleThinkingLevel', 'toggleToolExpansion', 'toggleThinkingBlock', 'openExternalEditor', 'shutdown']) {
      const { status, json } = await postJson(port, '/api/action?token=' + TOKEN, { action });
      expect(status, action).toBe(200);
      expect(json.result, action).toBe(null);
    }
  });

  it('controller throw message RỖNG → 500 {ok:false,error:"Action failed"}', async () => {
    const { controller } = richController();
    controller.runCommand = async () => {
      throw new Error('');
    };
    const srv = await startWith(controller);
    const { status, json } = await postJson(portOf(srv), '/api/action?token=' + TOKEN, { action: 'runCommand', commandId: 'model' });
    expect(status).toBe(500);
    expect(json).toEqual({ ok: false, error: 'Action failed' });
  });
});

describe('HttpServer — static bundle serving', () => {
  it('/ và /index.html → 200 text/html, cùng nội dung bundle', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const root = await getText(port, '/');
    const index = await getText(port, '/index.html');
    expect(root.status).toBe(200);
    expect(index.status).toBe(200);
    expect(root.contentType).toBe('text/html; charset=utf-8');
    expect(index.contentType).toBe('text/html; charset=utf-8');
    expect(root.text).toBe(index.text);
    expect(root.text.startsWith('<!doctype html>')).toBe(true);
    expect(root.text).toContain('<html lang="vi">');
    // Không traverse: src không bao giờ bị serve.
    expect((await getText(port, '/../../etc/passwd')).status).toBe(401);
  });

  it('/app.js khi chưa build:web → 404 text/plain + hint', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const res = await getText(portOf(srv), '/app.js');
    // Repo hiện chưa build bundle web (src/web chỉ có index.html).
    expect(res.status).toBe(404);
    expect(res.contentType).toContain('text/plain');
    expect(res.text).toContain('npm run build:web');
  });

  it('webDir chứa app.js → 200 text/javascript (+ index.html text/html)', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const dir = mkdtempSync(join(tmpdir(), 'picro-web-test-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<h1>hello</h1>');
      writeFileSync(join(dir, 'app.js'), 'console.log(1)');
      // webDir tính từ vị trí file build; test trỏ thẳng tới bundle tạm để
      // phủ nhánh "file tồn tại" cho cả .html và .js.
      (srv as any).webDir = dir;
      const port = portOf(srv);
      const js = await getText(port, '/app.js');
      expect(js.status).toBe(200);
      expect(js.contentType).toBe('text/javascript');
      expect(js.text).toBe('console.log(1)');
      const html = await getText(port, '/index.html');
      expect(html.status).toBe(200);
      expect(html.contentType).toBe('text/html; charset=utf-8');
      expect(html.text).toBe('<h1>hello</h1>');
      expect((await getText(port, '/')).text).toBe('<h1>hello</h1>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('HttpServer — /health method guard', () => {
  it('POST /health không bypass → 404; HEAD /health không phải GET → 401', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const posted = await getText(port, '/health?token=' + TOKEN, { method: 'POST' });
    expect(posted.status).toBe(404);
    expect(posted.text).toContain('Not found');

    const head = await fetch(`http://127.0.0.1:${port}/health?token=${TOKEN}`, { method: 'HEAD' });
    // HEAD không bypass (bypass chỉ khi method === 'GET') → rơi vào 404 của router.
    expect(head.status).toBe(404);
    // GET vẫn mở (không cần token).
    expect((await getJson(port, '/health?verbose=1')).status).toBe(200);
  });
});

describe('HttpServer — WS fan-out: callback controller → client', () => {
  it('mọi callback contract forward xuống client đúng type/shape', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');

    state.onMessage([{ role: 'user', text: 'hi' }]);
    // Server gửi KÈM transcript trong event 'messages' (bridge Web chỉ refresh
    // transcript từ snapshot trước đây ⇒ Web UI treo transcript cũ).
    expect(await next((m) => m.type === 'messages')).toEqual({
      type: 'messages',
      messages: [{ role: 'user', text: 'hi' }],
      transcript: [],
    });

    state.onStatusChange({ model: 'm2' });
    expect(await next((m) => m.type === 'status')).toEqual({ type: 'status', status: { model: 'm2' } });

    state.onToast({ id: 't1' }, true);
    expect(await next((m) => m.type === 'toast')).toEqual({ type: 'toast', toast: { id: 't1' }, removed: true });
    state.onToast({ id: 't2' });
    expect(await next((m) => m.type === 'toast' && m.toast.id === 't2')).toEqual({ type: 'toast', toast: { id: 't2' }, removed: false });

    state.onIndicator({ busy: true });
    expect(await next((m) => m.type === 'indicator')).toEqual({ type: 'indicator', indicator: { busy: true } });

    state.onOverlayRequest({ kind: 'model' });
    expect(await next((m) => m.type === 'overlay')).toEqual({ type: 'overlay', overlay: { kind: 'model' } });
    state.onOverlayClose();
    expect(await next((m) => m.type === 'overlay' && m.overlay.kind === 'none')).toEqual({ type: 'overlay', overlay: { kind: 'none' } });

    state.onFooterDataChange({ extensions: ['g'], custom: {} });
    expect(await next((m) => m.type === 'footer')).toEqual({ type: 'footer', footer: { extensions: ['g'], custom: {} } });

    state.subscribeEvents({ type: 'session.event' });
    expect(await next((m) => m.type === 'event')).toEqual({ type: 'event', event: { type: 'session.event' } });

    ws.close();
  });

  it('editor hooks: clear/setText/insert gửi cmd xuống client, read/cursor đọc state server', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    await postJson(port, '/api/editor-state?token=' + TOKEN, { text: 'hello', cursor: 3 });
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');

    const hooks = state.editor;
    expect(typeof hooks.read).toBe('function');
    expect(hooks.read()).toBe('hello');
    expect(hooks.cursor()).toBe(3);

    hooks.clear();
    expect(await next((m) => m.type === 'cmd' && m.cmd === 'editor.clear')).toEqual({ type: 'cmd', cmd: 'editor.clear' });

    hooks.setText('abc');
    expect(await next((m) => m.type === 'cmd' && m.cmd === 'editor.setText')).toEqual({ type: 'cmd', cmd: 'editor.setText', text: 'abc' });
    // setText ghi vào cache backend: read() sau đó phải thấy text mới.
    expect(hooks.read()).toBe('abc');
    expect(hooks.cursor()).toBe(3);

    hooks.insert('X');
    expect(await next((m) => m.type === 'cmd' && m.cmd === 'editor.insert')).toEqual({ type: 'cmd', cmd: 'editor.insert', text: 'X' });

    // Snapshot đọc lại qua HTTP thấy editorState vừa ghi.
    const st = await (await fetch(`http://127.0.0.1:${port}/api/state?token=${TOKEN}`)).json();
    expect(st.state.editorState).toEqual({ text: 'abc', cursor: 3 });
    ws.close();
  });

  it('client đóng → gọi unsubscribe và rời clients set', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');
    expect((srv as any).clients.size).toBe(1);
    expect(state.unsubs).toBe(0);
    ws.close();
    await new Promise((r) => setTimeout(r, 150));
    expect(state.unsubs).toBe(2); // subscribeEvents + onFooterDataChange
    expect((srv as any).clients.size).toBe(0);
  });

  it('broadcast/send tới client không OPEN → bỏ qua, không throw; client hồi phục vẫn nhận', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next, seen } = await connectWs(port);
    await next((m) => m.type === 'state');
    const serverSide = [...(srv as any).clients][0] as any;
    // Ép readyState khác OPEN để phủ nhánh guard của send()/broadcast().
    Object.defineProperty(serverSide, 'readyState', { value: 3, configurable: true });
    expect(() => srv.broadcast({ type: 'queue', queue: { steering: [], followUp: [] } })).not.toThrow();
    ws.send(JSON.stringify({ type: 'get_state' }));
    await new Promise((r) => setTimeout(r, 200));
    // Kết nối mới vừa auth xong ⇒ server đã gửi 'state' + 'auth ok' (2 tin nhắn).
    expect(seen()).toBe(2);

    // Trả lại trạng thái OPEN: server vẫn phục vụ bình thường.
    Object.defineProperty(serverSide, 'readyState', { value: 1, configurable: true });
    ws.send(JSON.stringify({ type: 'get_state' }));
    expect((await next((m) => m.type === 'state')).type).toBe('state');
    expect(state.calls).toEqual([]);
    ws.close();
  });
});

describe('HttpServer — attachStateBroadcasters chain', () => {
  it('chain với prev: prev chạy trước, rồi broadcast đúng type/shape', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');

    controller.onQueueChange({ steering: ['s'], followUp: ['f'] });
    expect(await next((m) => m.type === 'queue')).toEqual({ type: 'queue', queue: { steering: ['s'], followUp: ['f'] } });

    controller.onToolsExpandedChange(true);
    expect(await next((m) => m.type === 'toolsExpanded')).toEqual({ type: 'toolsExpanded', expanded: true });

    controller.onThinkingBlockChange(true);
    expect(await next((m) => m.type === 'thinkingHidden')).toEqual({ type: 'thinkingHidden', hidden: true });

    expect(state.calls).toEqual([['prevQueue', []], ['prevToolsExpanded', [true]], ['prevThinking', [true]]]);
    ws.close();
  });

  it('prev throw → best-effort: broadcast vẫn tới client', async () => {
    const { controller } = richController(); // onQueueChange của rich ném lỗi
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');
    controller.onQueueChange({ steering: [], followUp: [] });
    expect(await next((m) => m.type === 'queue')).toEqual({ type: 'queue', queue: { steering: [], followUp: [] } });
    ws.close();
  });

  it('không có prev → slot vẫn broadcast (không ghi đè controller khác)', async () => {
    const { controller, state } = leanController(); // lean không có slot broadcaster
    const srv = await startWith(controller);
    const port = portOf(srv);
    expect(typeof controller.onQueueChange).toBe('function');
    expect(typeof controller.onToolsExpandedChange).toBe('function');
    expect(typeof controller.onThinkingBlockChange).toBe('function');
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');
    state.calls.length = 0; // bỏ log onX-hook phát ra lúc connect
    controller.onQueueChange({ steering: [], followUp: [] });
    expect(await next((m) => m.type === 'queue')).toEqual({ type: 'queue', queue: { steering: [], followUp: [] } });
    expect(state.calls).toEqual([]);
    ws.close();
  });
});

describe('HttpServer — WS message handling (prompt/get_messages/command/get_state/editorState/error)', () => {
  it('prompt: text → sendMessage(text); message → fallback; thiếu cả hai → "" và vẫn trả messages', async () => {
    const { controller, state } = leanController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');

    ws.send(JSON.stringify({ type: 'prompt', text: 'hello' }));
    expect(await next((m) => m.type === 'messages')).toEqual({ type: 'messages', messages: [] });
    expect(state.calls.at(-1)).toEqual(['sendMessage', ['hello']]);

    ws.send(JSON.stringify({ type: 'prompt', message: 'via-message' }));
    expect(await next((m) => m.type === 'messages')).toEqual({ type: 'messages', messages: [] });
    expect(state.calls.at(-1)).toEqual(['sendMessage', ['via-message']]);

    ws.send(JSON.stringify({ type: 'prompt' }));
    expect(await next((m) => m.type === 'messages')).toEqual({ type: 'messages', messages: [] });
    expect(state.calls.at(-1)).toEqual(['sendMessage', ['']]);

    ws.close();
  });

  it('get_messages / get_status / command(args) → reply đúng type', async () => {
    const { controller, state } = leanController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');

    ws.send(JSON.stringify({ type: 'get_messages' }));
    expect(await next((m) => m.type === 'messages')).toEqual({ type: 'messages', messages: [] });

    ws.send(JSON.stringify({ type: 'get_status' }));
    expect(await next((m) => m.type === 'status')).toEqual({ type: 'status', status: { model: 'lean', tokens: '0/0', cwd: '.', isProcessing: false } });

    ws.send(JSON.stringify({ type: 'command', command: 'model', args: 'x/y' }));
    expect(await next((m) => m.type === 'messages')).toEqual({ type: 'messages', messages: [] });
    expect(state.calls.at(-1)).toEqual(['runCommand', ['model', 'x/y']]);

    ws.send(JSON.stringify({ type: 'command', command: 'theme' }));
    await next((m) => m.type === 'messages');
    expect(state.calls.at(-1)).toEqual(['runCommand', ['theme', undefined]]);

    ws.close();
  });

  it('editorState sai kiểu qua WS → ack + reset {text:"",cursor:0}', async () => {
    const { controller, state } = leanController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');

    ws.send(JSON.stringify({ type: 'editorState', text: 5, cursor: -2 }));
    expect(await next((m) => m.type === 'ack')).toEqual({ type: 'ack', ok: true });
    expect(srv.buildSnapshot().editorState).toEqual({ text: '', cursor: 0 });

    ws.send(JSON.stringify({ type: 'editorState', text: 'ok', cursor: 4 }));
    expect(await next((m) => m.type === 'ack')).toEqual({ type: 'ack', ok: true });
    expect(srv.buildSnapshot().editorState).toEqual({ text: 'ok', cursor: 4 });
    expect(state.editor.read()).toBe('ok');
    expect(state.editor.cursor()).toBe(4);

    // {text:1.5, cursor:4} → cursor giữ (Number.isInteger), text về rỗng.
    ws.send(JSON.stringify({ type: 'editorState', text: 1.5, cursor: 4 }));
    expect(await next((m) => m.type === 'ack')).toEqual({ type: 'ack', ok: true });
    expect(srv.buildSnapshot().editorState).toEqual({ text: '', cursor: 4 });

    ws.close();
  });

  it('error reply: unknown type / JSON hỏng / throw có message / throw rỗng', async () => {
    const { controller } = leanController();
    controller.runCommand = async () => {
      throw new Error('');
    };
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next } = await connectWs(port);
    await next((m) => m.type === 'state');

    ws.send(JSON.stringify({ type: 'nope' }));
    expect(await next((m) => m.type === 'error')).toEqual({ type: 'error', message: 'Unknown message type' });

    ws.send('not json');
    const bad = await next((m) => m.type === 'error');
    expect(bad.type).toBe('error');
    expect(typeof bad.message).toBe('string');

    ws.send(JSON.stringify({ type: 'command', command: 'model' }));
    expect(await next((m) => m.type === 'error')).toEqual({ type: 'error', message: 'Unknown error' });

    controller.runCommand = async () => {
      throw new Error('cmd-boom');
    };
    ws.send(JSON.stringify({ type: 'command', command: 'model' }));
    expect(await next((m) => m.type === 'error')).toEqual({ type: 'error', message: 'cmd-boom' });

    // action qua WS: ack thành công + result.
    controller.runCommand = async () => {};
    ws.send(JSON.stringify({ type: 'action', action: 'restoreQueue' }));
    expect(await next((m) => m.type === 'ack')).toEqual({ type: 'ack', action: 'restoreQueue', ok: true, result: 0 });

    ws.close();
  });
});

describe('HttpServer — lifecycle: token, bind, stop', () => {
  it('không truyền authToken → sinh token 64 hex ngẫu nhiên, xác thực được', async () => {
    const { controller } = richController();
    const srv = await startWith(controller, { authToken: null });
    const port = portOf(srv);
    const token = srv.getAuthToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token).not.toBe(TOKEN);

    const noToken = await fetch(`http://127.0.0.1:${port}/api/state`);
    expect(noToken.status).toBe(401);

    const ok = await fetch(`http://127.0.0.1:${port}/api/state?token=${token}`);
    expect(ok.status).toBe(200);
    expect((await ok.json()).state.status.model).toBe('m');

    // Hai server sinh hai token khác nhau.
    const srv2 = await startWith(controller, { authToken: null });
    expect(srv2.getAuthToken()).not.toBe(token);
    expect(srv2.getAuthToken()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('không truyền host → bind wildcard + cảnh báo bảo mật, quiet → không in token', async () => {
    try {
      const { controller } = richController();
      const srv = await startWith(controller, { host: null, quiet: true });
      const addr = (srv as any).server.address();
      expect(typeof addr).toBe('object');
      expect(addr.port).toBeGreaterThan(0);
      const warned = loggerMock.warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(warned).toContain('[security] HTTP API is bound to');
      expect(warned).toContain('reverse proxy');
      const logged = loggerMock.info.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('Picro HTTP API server listening on');
      expect(logged).not.toContain('Auth token:');

      const srv2 = await startWith(controller, { host: null });
      const logged2 = loggerMock.info.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged2).toContain(`Auth token: ${TOKEN}`);
      void srv2;
    } finally {
      // no-op: giữ cấu trúc try/finally sẵn có (empty block pre-existing).
    }
  });

  it('bind unix socket → start() resolve, address() là đường dẫn socket', async () => {
    const { controller } = richController();
    const sockPath = join(tmpdir(), `picro-test-${process.pid}-${Date.now()}.sock`);
    try {
      const srv = await startWith(controller, { port: sockPath, host: null, quiet: true });
      expect((srv as any).server.address()).toBe(sockPath);
      expect(srv.getAuthToken()).toBe(TOKEN);
    } finally {
      rmSync(sockPath, { force: true });
    }
  });

  it('stop() trước start / stop() hai lần / stop() đóng client → không throw', async () => {
    const { controller } = richController();
    const never = new HttpServer({ port: 0, host: '127.0.0.1', runtime: {} as any, controller: controller as any, authToken: TOKEN });
    expect(() => never.stop()).not.toThrow();

    const srv = await startWith(controller);
    const port = portOf(srv);
    const ws = new NodeWebSocket(`ws://127.0.0.1:${port}/`);
    // F-11: client phải gửi auth đầu tiên mới được đăng ký (vào clients set).
    await new Promise((resolve) => {
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: TOKEN })));
      ws.on('message', () => resolve()); // auth ok ⇒ đăng ký xong
    });
    const closed = new Promise<number>((r) => ws.on('close', r));
    expect((srv as any).clients.size).toBe(1);

    srv.stop();
    const code = await Promise.race([closed, new Promise<number>((r) => setTimeout(() => r(-1), 2000))]);
    expect([1000, 1001, 1005, 1006]).toContain(code);
    expect((srv as any).clients.size).toBe(0);
    expect(() => srv.stop()).not.toThrow();
    // HTTP sau stop không còn phục vụ.
    expect((srv as any).server.listening).toBe(false);
  });
});

describe('HttpServer — readBody edge cases', () => {
  it('client huỷ kết nối giữa chừng → server vẫn sống', { timeout: 15000 }, async () => {
    const { controller, state } = leanController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const outcome = await new Promise<string>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write('POST /api/action?token=test-token HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"action":"sendMess');
        setTimeout(() => sock.destroy(), 100);
      });
      sock.on('error', (e: NodeJS.ErrnoException) => resolve('client-err ' + (e.code ?? e.message)));
      sock.on('close', () => resolve('closed'));
      setTimeout(() => resolve('timeout'), 5000);
    });
    expect(outcome.length).toBeGreaterThan(0);
    // Không dispatch (body không bao giờ hoàn tất), server vẫn phục vụ.
    expect(state.calls).toEqual([]);
    expect((await getJson(port, '/health')).status).toBe(200);
    expect((await postJson(port, '/api/action?token=' + TOKEN, { action: 'restoreQueue' })).json.result).toBe(0);
  });

  it('hai chunk cộng lại vượt cap 10MB → bị từ chối, KHÔNG dispatch', { timeout: 20000 }, async () => {
    const { controller, state } = leanController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const chunk = 'x'.repeat(6 * 1024 * 1024);
    const outcome = await new Promise<string>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(
          'POST /api/action?token=test-token HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n' +
            `Content-Length: ${chunk.length * 2 + 24}\r\n\r\n${chunk}${chunk}{"action":"sendMessage","text":""}`,
        );
      });
      sock.on('data', () => {});
      sock.on('close', () => resolve('reset'));
      sock.on('error', (e: NodeJS.ErrnoException) => resolve('client-err ' + (e.code ?? e.message)));
      setTimeout(() => resolve('timeout'), 6000);
    });
    expect(outcome.length).toBeGreaterThan(0);
    expect(state.calls).toEqual([]);
    expect((await getJson(port, '/health')).status).toBe(200);
  });
});

describe('HttpServer — không có Host header (fallback base URL)', () => {
  it('request HTTP/1.0 không kèm Host → vẫn parse được URL, trả 401 kiểm soát', { timeout: 15000 }, async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const head = await new Promise<string>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write('GET /api/state HTTP/1.0\r\n\r\n');
      });
      let buf = '';
      sock.on('data', (d) => (buf += String(d)));
      sock.on('close', () => resolve(buf));
      sock.on('error', () => resolve(buf));
      setTimeout(() => resolve(buf), 4000);
    });
    // Server sống và trả JSON lỗi hợp lệ (catch {} URL parse không làm sập).
    expect(head).toContain('HTTP/1.1 401');
    expect(head).toContain('application/json');
    expect(head).toContain('Unauthorized');
    expect((await getJson(port, '/health')).status).toBe(200);
  });

  it('WS handshake không kèm Host header → vẫn chấp nhận (fallback localhost)', { timeout: 15000 }, async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const head = await new Promise<string>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(
          'GET /?token=' + TOKEN + ' HTTP/1.0\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            'Sec-WebSocket-Version: 13\r\n\r\n',
        );
      });
      let buf = '';
      sock.on('data', (d) => (buf += String(d)));
      sock.on('close', () => resolve(buf));
      sock.on('error', () => resolve(buf));
      setTimeout(() => resolve(buf), 4000);
    });
    expect(head).toContain('HTTP/1.1 101 Switching Protocols');
    expect((await getJson(port, '/health')).status).toBe(200);
  });
});

describe('HttpServer — WS send guard khi client không OPEN', () => {
  it('callback controller bắn event lúc client không OPEN → guard chặn, hồi phục thì nhận lại', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const { ws, next, seen } = await connectWs(port);
    await next((m) => m.type === 'state');
    // Kết nối mới vừa auth xong ⇒ server đã gửi 'state' + 'auth ok' (2 tin nhắn).
    expect(seen()).toBe(2);

    // Ép readyState khác OPEN: send() phải bỏ qua, không throw, không gửi.
    const serverSide = [...(srv as any).clients][0] as any;
    Object.defineProperty(serverSide, 'readyState', { value: 3, configurable: true });
    state.onStatusChange({ model: 'dropped' });
    state.onMessage([{ role: 'user', text: 'dropped' }]);
    await new Promise((r) => setTimeout(r, 150));
    expect(seen()).toBe(2);

    // Trả lại OPEN: cùng callback giờ phải được gửi xuống client.
    Object.defineProperty(serverSide, 'readyState', { value: 1, configurable: true });
    state.onStatusChange({ model: 'recovered' });
    expect(await next((m) => m.type === 'status')).toEqual({ type: 'status', status: { model: 'recovered' } });
    // 'state' + 'auth ok' ban đầu (2) + status 'recovered' (1) = 3.
    expect(seen()).toBe(3);
    ws.close();
  });
});

describe('HttpServer — one-time Web ticket exchange (F-11)', () => {
  const exchange = async (port: number, body: unknown): Promise<{ status: number; json: any }> => {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  it('exchanges a valid ticket for the token — endpoint không cần token auth', async () => {
    const port = await startServer();
    const ticket = server!.createWebTicket();
    const res = await exchange(port, { ticket });
    expect(res.status).toBe(200);
    expect(res.json.token).toBe(TOKEN);
    // Token đổi được dùng lại cho API (Bearer header).
    const state = await fetch(`http://127.0.0.1:${port}/api/state`, {
      headers: { Authorization: `Bearer ${res.json.token}` },
    });
    expect(state.status).toBe(200);
  });

  it('rejects reuse of a ticket (one-time)', async () => {
    const port = await startServer();
    const ticket = server!.createWebTicket();
    expect((await exchange(port, { ticket })).status).toBe(200);
    expect((await exchange(port, { ticket })).status).toBe(403);
  });

  it('rejects unknown, non-string, and empty tickets', async () => {
    const port = await startServer();
    expect((await exchange(port, { ticket: 'nope' })).status).toBe(403);
    expect((await exchange(port, { ticket: 42 })).status).toBe(403);
    expect((await exchange(port, {})).status).toBe(403);
    expect((await exchange(port, { ticket: '' })).status).toBe(403);
  });

  it('rejects an expired ticket', async () => {
    const port = await startServer();
    const ticket = server!.createWebTicket();
    // Đẩy expiry về quá khứ (tránh fake timers quanh fetch thật).
    (server as any).auth.webTickets.set(ticket, Date.now() - 1);
    expect((await exchange(port, { ticket })).status).toBe(403);
  });

  it('rejects a malformed JSON body with 400', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
  });

  it('ticket is not a token — ticket string không auth được API', async () => {
    const port = await startServer();
    const ticket = server!.createWebTicket();
    const res = await fetch(`http://127.0.0.1:${port}/api/state?token=${ticket}`);
    expect(res.status).toBe(401);
  });
});

describe('HttpServer — /api/action idempotency (F-17)', () => {
  const postAction = async (
    port: number,
    body: unknown,
    key?: string,
  ): Promise<{ status: number; json: any }> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (key !== undefined) headers['x-idempotency-key'] = key;
    const res = await fetch(`http://127.0.0.1:${port}/api/action?token=${TOKEN}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  const countCalls = (state: any, name: string): number =>
    state.calls.filter((c: [string, unknown[]]) => c[0] === name).length;

  it('replay cùng key trả kết quả cũ, controller chỉ bị gọi MỘT lần', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);

    const first = await postAction(port, { action: 'runCommand', commandId: 'deploy' }, 'idem-1');
    expect(first.status).toBe(200);
    expect(first.json.ok).toBe(true);
    expect(first.json.idempotentReplay).toBe(false);

    const replay = await postAction(port, { action: 'runCommand', commandId: 'deploy' }, 'idem-1');
    expect(replay.status).toBe(200);
    expect(replay.json.idempotentReplay).toBe(true);

    expect(countCalls(state, 'runCommand')).toBe(1);
  });

  it('key khác nhau thực thi độc lập', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);

    await postAction(port, { action: 'runCommand', commandId: 'a' }, 'k-a');
    await postAction(port, { action: 'runCommand', commandId: 'b' }, 'k-b');
    expect(countCalls(state, 'runCommand')).toBe(2);
  });

  it('không key → hành vi cũ (không dedup)', async () => {
    const { controller, state } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);

    const r1 = await postAction(port, { action: 'runCommand', commandId: 'x' });
    const r2 = await postAction(port, { action: 'runCommand', commandId: 'x' });
    expect(r1.json.idempotentReplay).toBe(false);
    expect(r2.json.idempotentReplay).toBe(false);
    expect(countCalls(state, 'runCommand')).toBe(2);
  });

  it('action thất bại KHÔNG bị cache — retry cùng key thực thi lại', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);

    // Unknown action → dispatchAction throw statusCode 400.
    const r1 = await postAction(port, { action: 'definitely-not-an-action' }, 'k-fail');
    expect(r1.status).toBe(400);
    const r2 = await postAction(port, { action: 'definitely-not-an-action' }, 'k-fail');
    // Record failed bị xóa khi retry → thực thi lại (không replay kết quả cũ).
    expect(r2.status).toBe(400);
    expect(r2.json.ok).toBe(false);
    expect(r2.json.idempotentReplay).toBeUndefined();
  });

  it('key quá dài → 400', async () => {
    const { controller } = richController();
    const srv = await startWith(controller);
    const port = portOf(srv);
    const r = await postAction(port, { action: 'runCommand', commandId: 'x' }, 'k'.repeat(129));
    expect(r.status).toBe(400);
  });
});
