import { describe, it, expect, vi } from 'vitest';
import { AgentSession } from './agent-session.js';

describe('AgentSession more unit', () => {
  it('sessionId returns sessionManager.getSessionId()', () => {
    const sessionManager = {
      getLeafId: vi.fn(),
      getSessionId: vi.fn().mockReturnValue('test-session-id'),
    } as any;
    const agentSession = new AgentSession({
      agent: { subscribe: () => () => {} } as any,
      sessionManager,
      settingsManager: { getCompactionEnabled: vi.fn(), setCompactionEnabled: vi.fn() } as any,
      cwd: '/test',
      resourceLoader: {} as any,
      modelRegistry: {} as any,
    });
    expect(agentSession.sessionId).toBe('test-session-id');
  });

  it('retryAttempt returns 0 initially', () => {
    const agentSession = new AgentSession({
      agent: { subscribe: () => () => {} } as any,
      sessionManager: { getLeafId: vi.fn() } as any,
      settingsManager: { getCompactionEnabled: vi.fn(), setCompactionEnabled: vi.fn() } as any,
      cwd: '/test',
      resourceLoader: {} as any,
      modelRegistry: {} as any,
    });
    expect(agentSession.retryAttempt).toBe(0);
  });

  it('isCompacting false initially', () => {
    const agentSession = new AgentSession({
      agent: { subscribe: () => () => {} } as any,
      sessionManager: { getLeafId: vi.fn() } as any,
      settingsManager: { getCompactionEnabled: vi.fn(), setCompactionEnabled: vi.fn() } as any,
      cwd: '/test',
      resourceLoader: {} as any,
      modelRegistry: {} as any,
    });
    expect(agentSession.isCompacting).toBe(false);
  });

  it('sessionName returns sessionManager.getSessionName()', () => {
    const sessionManager = {
      getLeafId: vi.fn(),
      getSessionName: vi.fn().mockReturnValue('My Session'),
    } as any;
    const agentSession = new AgentSession({
      agent: { subscribe: () => () => {} } as any,
      sessionManager,
      settingsManager: { getCompactionEnabled: vi.fn(), setCompactionEnabled: vi.fn() } as any,
      cwd: '/test',
      resourceLoader: {} as any,
      modelRegistry: {} as any,
    });
    expect(agentSession.sessionName).toBe('My Session');
  });
});
