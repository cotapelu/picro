// Web UI transcript flows — end-to-end THẬT: HttpServer (backend) ↔
// HttpControllerBridge (WS/HTTP) ↔ WebApp (DOM, jsdom). Không mock transport:
// chứng minh luồng nghiệp vụ Web thật: gửi tin nhắn → stream vào transcript,
// toast, overlay mở qua WS event, status header cập nhật.
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { HttpServer } from '../../modes/http/http-server.js';
import { InteractiveController } from '../../modes/interactive/interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import { HttpControllerBridge } from '../http-controller-bridge.js';
import { WebApp } from '../WebApp.js';
import { WebSocket as NodeWebSocket } from 'ws';

// Node global WebSocket (undici) xung đột Event với vitest — inject impl `ws`.
const wsFactory = (url: string) => new NodeWebSocket(url) as unknown as WebSocket;

function createMockRuntime() {
  const listeners: Array<(event: unknown) => void> = [];
  const messages: any[] = [];
  const rt = {
    cwd: '/tmp/project',
    session: {
      subscribe(listener: (event: unknown) => void) {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
      messages,
      isStreaming: false,
      thinkingLevel: 'off',
      model: { id: 'gpt-4o', provider: 'openai', reasoning: false, contextWindow: 8000 },
      setModel: async function (this: any, m: any) { this.model = m; },
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      clearQueue: () => ({ steering: [], followUp: [] }),
    },
    settings: { getTheme: () => 'dark' },
    services: { modelRegistry: { getAll: () => [{ id: 'gpt-4o', provider: 'openai', name: 'GPT-4o' }] } },
    sessionManager: { getEntries: () => [], getSessionId: () => 's1', getCwd: () => '/tmp/project' },
    getTree: () => [],
    getLeafId: () => null,
    getUserMessagesForForking: () => [],
    listSessions: async () => [],
    getPathSuggestions: async (_p: string) => [],
    getCwd: () => '/tmp/project',
    prompt: async (text: string) => {
      const msg = { role: 'user', content: text, timestamp: Date.now() };
      messages.push(msg);
      listeners.forEach((l) => l({ type: 'message_start', message: msg, timestamp: Date.now(), round: 1 }));
    },
    getContextUsage: () => ({ tokens: 10, contextWindow: 100000, percent: 1 }),
    getSessionStats: () => ({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, cost: 0.5 }),
    copyToClipboard: async () => {},
    abort: () => {},
    cycleModel: async () => ({ model: undefined }),
    setThinkingLevel: async () => {},
    compact: async () => {},
    newSession: async () => ({ cancelled: false }),
    switchSession: async () => ({ cancelled: false }),
    setAutoCompactionEnabled: async () => {},
    emit: (event: unknown) => listeners.forEach((l) => l(event)),
  } as unknown as AgentSessionRuntimeInterface & { emit: (event: unknown) => void };
  return rt;
}

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

describe('WebApp transcript flows (real server + bridge + DOM)', () => {
  let server: HttpServer | null = null;
  let bridge: HttpControllerBridge | null = null;

  afterEach(() => {
    bridge?.dispose();
    server?.stop();
    bridge = null;
    server = null;
  });

  async function mountWeb() {
    const runtime = createMockRuntime();
    const controller = new InteractiveController({ runtime });
    server = new HttpServer({ port: 0, host: '127.0.0.1', runtime, controller, quiet: true });
    await server.start();
    const port = (server as any).server.address().port as number;
    const token = server.getAuthToken();
    bridge = new HttpControllerBridge({
      baseUrl: `http://127.0.0.1:${port}`,
      token,
      wsFactory,
    } as any);
    await bridge.ready();
    bridge.onOverlayRequest((o) => console.log("DBGY overlayRequest:", JSON.stringify(o)));
    const utils = render(<WebApp bridge={bridge} />);
    return { utils, runtime, controller, bridge };
  }

  it('gửi tin nhắn từ Web → hiện trong transcript DOM (qua HTTP) ', async () => {
    const { utils } = await mountWeb();
    await act(async () => { await bridge!.sendMessage('chao-web-ui'); });
    await settle(600);
    const transcript = utils.getByTestId('web-transcript');
    expect(transcript.textContent).toContain('chao-web-ui');
  });

  it('streaming assistant → text hiện TỪNG BƯỚC trong DOM (qua WS)', async () => {
    const { utils, runtime } = await mountWeb();
    runtime.emit({ type: 'agent_start', timestamp: Date.now(), round: 1 });
    runtime.emit({ type: 'message_start', message: { role: 'assistant', content: [], timestamp: Date.now() }, timestamp: Date.now(), round: 1 });
    await settle(400);
    runtime.emit({ type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text: 'dang-stream-web' }], timestamp: Date.now() }, timestamp: Date.now(), round: 1 });
    await settle(600);
    const transcript = utils.getByTestId('web-transcript');
    expect(transcript.textContent).toContain('dang-stream-web');
    // Indicator working hiện ở header.
    expect(utils.getByTestId('web-indicator').textContent).toMatch(/Working|working/i);
  });

  it('toast từ backend hiện ở Web (qua WS)', async () => {
    const { utils, controller } = await mountWeb();
    await act(async () => { await controller.runCommand('debug'); });
    await settle(600);
    // Toast hết hạn sau 5s theo backend; vừa emit nên phải hiện.
    const toasts = utils.getByTestId('web-toasts');
    expect(toasts.textContent).toMatch(/cwd|debug|picro/i);
  });

  it('overlay /help mở qua WS event → OverlayHost render trong DOM', async () => {
    const { utils, controller } = await mountWeb();
    await act(async () => { await controller.runCommand('help'); });
    await settle(600);
    expect(utils.queryAllByTestId('web-overlay-help').length).toBeGreaterThanOrEqual(1);
  });

  it('status header phản ánh model/cwd từ contract', async () => {
    const { utils } = await mountWeb();
    await settle(300);
    expect(utils.getByTestId('web-model').textContent).toContain('gpt-4o');
  });

  it('gõ vào textarea rồi Enter → bridge.sendMessage(text) (HTTP POST thật)', async () => {
    const { utils, bridge } = await mountWeb();
    await settle(300);
    const input = utils.getByTestId('web-input') as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: 'chao tu web input' } });
    });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await settle(600);
    // Tin nhắn phải xuất hiện trong transcript DOM (đi qua POST + WS event).
    expect(utils.getByTestId('web-transcript').textContent).toContain('chao tu web input');
  });

  it('Alt+Enter xếp hàng thay vì gửi (bridge.queueFollowUp)', async () => {
    const { utils, bridge } = await mountWeb();
    await settle(300);
    const queued: string[] = [];
    const orig = bridge.queueFollowUp.bind(bridge);
    (bridge as any).queueFollowUp = async (t: string) => { queued.push(t); return orig(t); };
    const input = utils.getByTestId('web-input') as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: 'xep hang nhe' } });
    });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', altKey: true });
    });
    await settle(300);
    expect(queued).toEqual(['xep hang nhe']);
  });
});