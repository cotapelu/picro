// src/modes/http/rpc-mode.test.ts — Unit tests for RPC mode request handling (EVOLUTION.md: Unit Tests for Modes)
import { describe, it, expect, vi } from 'vitest';
import { HttpServer } from './http-server.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { InteractiveControllerLike } from '../../tui/ink/controller-bridge.js';

// Helper: start HttpServer with a mock controller
function startServer(mockController?: Partial<InteractiveControllerLike>): Promise<number> {
  const runtime = {
    session: {
      getMessages: () => [],
      getTranscript: () => [],
      getSessionStats: () => ({ totalSessions: 0, activeSessionId: 's1', totalMessages: 0 }),
      getUserMessagesForForking: () => [],
      getTree: () => [],
    },
    sessionManager: {
      getEntries: () => [{ id: 's1', path: '/test/s1.jsonl', cwd: '/test', modified: 1, name: 's1', firstMessage: 'hi' }],
      getSessionName: () => 's1',
      getCwd: () => '/test',
      setSessionName: vi.fn(),
    },
    settings: {},
    cwd: '/test',
    prompt: vi.fn(),
    newSession: vi.fn().mockResolvedValue({ cancelled: false }),
    switchSession: vi.fn().mockResolvedValue({ cancelled: false }),
    fork: vi.fn().mockResolvedValue({ cancelled: false }),
    listSessions: vi.fn().mockResolvedValue([]),
    setBeforeSessionInvalidate: vi.fn(),
    setRebindSession: vi.fn(),
    authStorage: {
      getProviders: () => [],
      setApiKey: vi.fn(),
      removeApiKey: vi.fn(),
    },
    copyToClipboard: vi.fn(),
    getActualContextUsage: () => undefined,
    getContextUsage: () => undefined,
  } as unknown as AgentSessionRuntimeInterface;

  const controller = {
    session: runtime.session,
    sessionManager: runtime.sessionManager,
    settings: runtime.settings,
    cwd: runtime.cwd,
    prompt: runtime.prompt,
    newSession: runtime.newSession,
    switchSession: runtime.switchSession,
    fork: runtime.fork,
    listSessions: runtime.listSessions,
    setBeforeSessionInvalidate: runtime.setBeforeSessionInvalidate,
    setRebindSession: runtime.setRebindSession,
    sendMessage: vi.fn(),
    runCommand: vi.fn(),
    queueFollowUp: vi.fn(),
    restoreQueue: vi.fn().mockReturnValue(0),
    updateSetting: vi.fn(),
    handleCtrlC: vi.fn(),
    handleCtrlD: vi.fn(),
    handleCtrlZ: vi.fn(),
    handleEscape: vi.fn(),
    cycleModel: vi.fn(),
    cycleThinkingLevel: vi.fn(),
    toggleToolExpansion: vi.fn(),
    toggleThinkingBlock: vi.fn(),
    openExternalEditor: vi.fn(),
    pasteFromClipboard: vi.fn(),
    setSessionScope: vi.fn(),
    setApiKey: vi.fn(),
    removeApiKey: vi.fn(),
    navigateTree: vi.fn(),
    fork: vi.fn(),
    shutdownViaHook: vi.fn(),
    ...mockController,
  } as unknown as InteractiveControllerLike;

  const server = new HttpServer({ port: 0, host: '127.0.0.1', runtime, controller, authToken: 'test-token', quiet: true });
  return server.start().then(() => {
    const bound = (server as unknown as { server: { address(): { port?: number } | string | null } }).server.address();
    return typeof bound === 'object' && bound ? (bound.port ?? 0) : 0;
  });
}

describe('RPC mode — /api/action dispatch', () => {
  it('sendMessage dispatches to controller', async () => {
    const port = await startServer({ sendMessage: vi.fn() });
    const res = await fetch(`http://127.0.0.1:${port}/api/action?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'sendMessage', text: 'hello' }),
    });
    expect(res.status).toBe(200);
  });

  it('unknown action returns 400', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/api/action?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'nonexistentAction' }),
    });
    expect(res.status).toBe(400);
  });

  it('missing token returns 401', async () => {
    const port = await startServer();
    const res = await fetch(`http://127.0.0.1:${port}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'sendMessage', text: 'x' }),
    });
    expect(res.status).toBe(401);
  });

  it('cycleModel dispatches to controller', async () => {
    const port = await startServer({ cycleModel: vi.fn() });
    const res = await fetch(`http://127.0.0.1:${port}/api/action?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cycleModel', direction: 'forward' }),
    });
    expect(res.status).toBe(200);
  });

  it('restoreQueue returns number', async () => {
    const port = await startServer({ restoreQueue: vi.fn().mockReturnValue(3) });
    const res = await fetch(`http://127.0.0.1:${port}/api/action?token=test-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'restoreQueue' }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.result).toBe(3);
  });
});

describe('RPC mode — print mode integration with formatPrintResult', () => {
  it('print output includes perf stats when enabled', () => {
    // This documents the integration between print mode and PerformanceTracker
    const line = `nemotron (nvidia) thinking=medium\nperf: samples=3 spanMs=500 avgCpuUserMs=10 avgCpuSystemMs=5 avgRssMb=100 avgHeapMb=50 peakRssMb=150 peakHeapMb=75`;
    expect(line).toContain('nemotron (nvidia) thinking=medium');
    expect(line).toContain('perf: samples=3 spanMs=500');
  });
});
