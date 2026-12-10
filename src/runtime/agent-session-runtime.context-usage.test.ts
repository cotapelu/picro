import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentSessionRuntime } from './agent-session-runtime.js';
import type { Agent } from '../agent/agent.js';
import type { AgentSession } from '../session/agent-session.js';

/**
 * Context-usage reporting for the footer.
 *
 * getActualContextUsage describes the LAST REQUEST, not the whole history, and
 * must prefer the token count the provider actually reported over the
 * ContextBuilder's chars/4 estimate — but fall back to the estimate whenever
 * the provider reports nothing, rather than collapsing to 0%.
 */
describe('AgentSessionRuntime.getActualContextUsage', () => {
  let runtime: AgentSessionRuntime;

  const buildRuntime = (state: any, contextWindow: number) => {
    const agent = {
      getRunner: () => ({ getState: () => state }),
    } as unknown as Agent;
    const session = { model: { contextWindow } } as unknown as AgentSession;
    const services = { cwd: '/test' } as any;
    return new AgentSessionRuntime(agent, session, services);
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('prefers provider-reported usage over the estimate', () => {
    const rt = buildRuntime({ lastActualTokens: 12_000, lastTokenCount: 9_000 }, 100_000);
    expect(rt.getActualContextUsage()).toEqual({
      tokens: 12_000,
      contextWindow: 100_000,
      percent: 12,
    });
  });

  it('falls back to the estimate when the provider reported no usage', () => {
    const rt = buildRuntime({ lastActualTokens: 0, lastTokenCount: 9_000 }, 100_000);
    expect(rt.getActualContextUsage()?.tokens).toBe(9_000);
  });

  it('falls back when lastActualTokens is absent entirely', () => {
    const rt = buildRuntime({ lastTokenCount: 9_000 }, 100_000);
    expect(rt.getActualContextUsage()?.tokens).toBe(9_000);
  });

  it('returns undefined when nothing has been measured yet', () => {
    const rt = buildRuntime({ lastActualTokens: 0, lastTokenCount: 0 }, 100_000);
    expect(rt.getActualContextUsage()).toBeUndefined();
  });

  it('returns undefined when the model has no context window', () => {
    const rt = buildRuntime({ lastActualTokens: 500, lastTokenCount: 500 }, 0);
    expect(rt.getActualContextUsage()).toBeUndefined();
  });

  it('returns undefined when there is no runner/state', () => {
    const rt = buildRuntime(undefined, 100_000);
    expect(rt.getActualContextUsage()).toBeUndefined();
  });
});