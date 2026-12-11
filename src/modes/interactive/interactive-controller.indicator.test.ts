// Regression: the shared status row must reflect the runtime phase.
// agent_start -> working; message_update with a leading thinking block ->
// reasoning; message_update with text/toolCall afterwards -> back to working;
// agent_end -> none. Compaction and retry keep their own kinds.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { InteractiveController } from './interactive-controller.js';
import type { IndicatorState } from '../../tui/ink/controller-bridge.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';

type Listener = (event: unknown) => void;

function createMockRuntime() {
  const listeners = new Set<Listener>();
  const session = {
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (event: any) => {
      for (const listener of [...listeners]) listener(event);
    },
    messages: [],
    isStreaming: false,
    model: { id: 'gemini-pro', provider: 'google' },
  };
  const runtime: any = {
    get session() {
      return session;
    },
    cwd: '/test/cwd',
    services: { modelRegistry: { getAll: () => [] } },
    sessionManager: {
      getEntries: () => [],
      getSessionId: () => 'test-session-123',
      getCwd: () => '/test/cwd',
      getSessionName: () => undefined,
    },
    settings: {
      getDefaultProvider: () => 'google',
      getDefaultModel: () => 'gemini-pro',
      getDefaultThinkingLevel: () => 'off',
      getTheme: () => 'dark',
      getDisabledTools: () => [],
      getHideThinkingBlock: () => false,
    },
    setThinkingLevel: async () => {},
  };
  return { runtime, session };
}

describe('InteractiveController - runtime status row', () => {
  let controller: InteractiveController | undefined;
  afterEach(() => controller?.dispose());

  it('transitions working -> reasoning -> working -> none across a turn', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });
    const states: IndicatorState[] = [];
    controller.onIndicator((s) => states.push(s));

    session.emit({ type: 'agent_start' });
    expect(states.at(-1)).toEqual({ kind: 'working', message: 'Working' });

    // Assistant starts reasoning: content holds a thinking block only.
    session.emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Hmm…' }] },
    });
    expect(states.at(-1)?.kind).toBe('reasoning');

    // First text block arrives: no longer reasoning.
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Hmm…' }, { type: 'text', text: 'Answer' }] },
    });
    expect(states.at(-1)).toEqual({ kind: 'working', message: 'Working' });

    // Tool call block keeps working (not reasoning).
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'bash', arguments: {} }] },
    });
    expect(states.at(-1)).toEqual({ kind: 'working', message: 'Working' });

    session.emit({ type: 'agent_end' });
    expect(states.at(-1)).toEqual({ kind: 'none' });
  });

  it('keeps reasoning across consecutive thinking updates without re-emitting', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });
    const states: IndicatorState[] = [];
    controller.onIndicator((s) => states.push(s));

    session.emit({ type: 'agent_start' });
    session.emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'a' }] },
    });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'ab' }] },
    });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'abc' }] },
    });
    expect(states.filter((s) => s.kind === 'reasoning')).toHaveLength(1);
  });

  it('switches back to reasoning when thinking resumes after text (interleaved blocks)', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });
    const states: IndicatorState[] = [];
    controller.onIndicator((s) => states.push(s));

    session.emit({ type: 'agent_start' });
    session.emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    session.emit({
      type: 'message_update',
      message: { role: 'assistant', content: [{ type: 'text', text: 'part' }] },
    });
    expect(states.at(-1)?.kind).toBe('working');
    session.emit({
      type: 'message_update',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'part' },
          { type: 'thinking', thinking: 'still thinking' },
        ],
      },
    });
    expect(states.at(-1)?.kind).toBe('reasoning');
  });
});
