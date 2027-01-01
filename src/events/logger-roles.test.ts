// The console logger must read the message payload on both paths.
// Logger đã chuyển sang observability/logger (no-console refactor) — test mock
// logger theo pattern vi.hoisted + vi.mock (giống create-proxy-stream.test.ts).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { loggerMock } = vi.hoisted(() => ({
  loggerMock: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../observability/logger.js', () => ({
  getLogger: () => loggerMock,
}));

import { createConsoleLogger } from './event-emitter.js';
import type { AgentEvent } from './events.js';

beforeEach(() => {
  loggerMock.info.mockClear();
});

describe('createConsoleLogger', () => {
  it('logs the role on the non-streaming path (turn payload)', async () => {
    const emitter = createConsoleLogger();
    await emitter.emit({
      type: 'message:start',
      timestamp: Date.now(),
      round: 1,
      turn: { role: 'user' },
    } as unknown as AgentEvent);
    const lines = loggerMock.info.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('Message start: user');
  });

  it('logs the role on the streaming path (message payload)', async () => {
    const emitter = createConsoleLogger();
    await emitter.emit({
      type: 'message:start',
      timestamp: Date.now(),
      round: 1,
      message: { role: 'assistant' },
    } as unknown as AgentEvent);
    await emitter.emit({
      type: 'message:end',
      timestamp: Date.now(),
      round: 1,
      message: { role: 'assistant' },
    } as unknown as AgentEvent);
    const lines = loggerMock.info.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('Message start: assistant');
    expect(lines).toContain('Message end: assistant');
  });
});