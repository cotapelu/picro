// HttpControllerBridge — integration test thật: HttpServer (backend) ↔ bridge (Web UI).
// Chứng minh Rào cản 1 (snapshot + realtime), action dispatch, và event forwarding
// đi qua HTTP/WS đúng như contract — không mock transport.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { HttpServer } from '../modes/http/http-server.js';
import { InteractiveController } from '../modes/interactive/interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../runtime/index.js';
import { HttpControllerBridge } from './http-controller-bridge.js';
import { WebSocket as NodeWebSocket } from 'ws';

// Node global WebSocket (undici) xung đột Event với vitest — inject impl `ws`.
const wsFactory = (url: string) => new NodeWebSocket(url) as unknown as WebSocket;

function createMockRuntime(): AgentSessionRuntimeInterface {
  const listeners: Array<(event: unknown) => void> = [];
  const messages: any[] = [];
  return {
    session: {
      subscribe(listener: (event: unknown) => void) {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
      messages,
      isStreaming: false,
      thinkingLevel: 'off',
      setThinkingLevel: async () => {},
      prompt: async (text: string) => {
        const msg = { role: 'user', content: text, timestamp: Date.now() };
        messages.push(msg);
        listeners.forEach((l) =>
          l({ type: 'message_start', message: msg, timestamp: Date.now(), round: 1 }),
        );
      },
      compact: async () => {},
      newSession: async () => ({ cancelled: false }),
      switchSession: async () => ({ cancelled: false }),
      cycleModel: async () => ({ model: undefined }),
      setModel: async () => {},
      setAutoCompactionEnabled: async () => {},
      getContextUsage: () => ({ tokens: 0, contextWindow: 100000, percent: 0 }),
      getTools: () => [],
      getActiveTools: () => [],
      setActiveTools: async () => {},
      getToolDefinition: () => undefined,
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      clearQueue: () => ({ steering: [], followUp: [] }),
      abort: () => {},
      model: { id: 'test-model', provider: 'google' },
    } as any,
    authStorage: {
      getProviders: () => ['google'],
      setApiKey: async () => {},
      removeApiKey: async () => {},
    } as any,
    settings: {
      getDefaultProvider: () => 'google',
      getDefaultModel: () => 'test-model',
      getDefaultThinkingLevel: () => 'off',
      getTheme: () => 'dark',
      getDisabledTools: () => [],
      setTheme: async () => {},
      setToolDisabled: async () => {},
      getMermaidRenderingMode: () => 'off',
    } as any,
    cwd: process.cwd(),
    listSessions: async () => [],
  } as any;
}

describe('HttpControllerBridge (end-to-end transport)', () => {
  let server: HttpServer | null = null;
  let bridge: HttpControllerBridge | null = null;

  afterEach(() => {
    bridge?.dispose();
    bridge = null;
    server?.stop();
    server = null;
  });

  it('ready() nạp snapshot; sendMessage đi qua HTTP và event về realtime qua WS', async () => {
    const runtime = createMockRuntime();
    const controller = new InteractiveController({ runtime });
    const authToken = 'test-token-abc';
    server = new HttpServer({ port: 0, host: '127.0.0.1', runtime, controller, authToken });
    await server.start();
    const port = (server as any).server.address().port as number;

    bridge = new HttpControllerBridge({
      baseUrl: `http://127.0.0.1:${port}`,
      token: authToken,
      wsFactory,
    });
    await bridge.ready();

    // Snapshot (Rào cản 1): getX() đồng bộ từ cache.
    const status = bridge.getStatus();
    expect(status).toHaveProperty('model');
    expect(bridge.getTranscript()).toEqual(expect.any(Array));

    // Realtime: đăng ký TRƯỚC khi gửi, rồi gửi message qua HTTP action.
    const received: string[][] = [];
    bridge.onMessage((messages) => received.push(messages.map((m) => m.content)));
    await bridge.sendMessage('xin chào');

    // Chờ event đi vòng qua WS (controller → server → bridge).
    await vi.waitUntil(() => received.length > 0, { timeout: 3000 });
    expect(received[0]).toContain('xin chào');
    expect(bridge.getMessages().map((m) => m.content)).toContain('xin chào');
  });

  it('từ chối token sai (401) và WS handshake sai token', async () => {
    const runtime = createMockRuntime();
    const controller = new InteractiveController({ runtime });
    server = new HttpServer({ port: 0, host: '127.0.0.1', runtime, controller, authToken: 'right-token' });
    await server.start();
    const port = (server as any).server.address().port as number;

    const res = await fetch(`http://127.0.0.1:${port}/api/state?token=wrong-token`);
    expect(res.status).toBe(401);

    // Bridge với token sai: ready() phải throw.
    const bad = new HttpControllerBridge({
      baseUrl: `http://127.0.0.1:${port}`,
      token: 'wrong-token',
      wsFactory,
    });
    await expect(bad.ready()).rejects.toThrow();
  });

  it('getSessions trả danh sách từ backend (JSON-serializable)', async () => {
    const runtime = createMockRuntime();
    (runtime as any).listSessions = async () => [
      { id: 's1', path: '/tmp/s1.jsonl', cwd: process.cwd(), modified: new Date(), name: 'phiên 1' },
    ];
    const controller = new InteractiveController({ runtime });
    server = new HttpServer({ port: 0, host: '127.0.0.1', runtime, controller, authToken: 'tok' });
    await server.start();
    const port = (server as any).server.address().port as number;

    bridge = new HttpControllerBridge({ baseUrl: `http://127.0.0.1:${port}`, token: 'tok', wsFactory });
    await bridge.ready();
    const sessions = await bridge.getSessions('current');
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe('s1');
    // Rào cản phụ: modified đã là number (ms), không còn Date.
    expect(typeof sessions[0].modified).toBe('number');
  });
});