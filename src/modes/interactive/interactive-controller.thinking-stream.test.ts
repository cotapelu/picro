// Regression: reasoning/thinking must reach the TUI while it streams.
//
// AgentSession re-emits the LLM stream as underscore session events
// (message_start / message_update / message_end) whose `.message` is the
// partial AssistantTurn. For reasoning models the `thinking` block arrives
// BEFORE any `text` block. The App (ink) re-renders ONLY when the controller
// fires `onMessage` (App.refresh() -> getTranscript()). The old code stored
// thinking in `thinkingById` without emitting, and `updateMessage`
// early-returned while text stayed "". So during a pure-thinking phase the
// view was never notified: the reasoning block never showed up on screen.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { InteractiveController } from './interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';

type Listener = (event: any) => void;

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

describe('InteractiveController - reasoning(thinking) stream to view', () => {
  let controller: InteractiveController;

  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    controller?.dispose();
  });

  const assistantItem = () =>
    controller.getTranscript().find((item) => item.kind === 'assistant');

  const assistantStream = (event: any, thinking: string) => ({
    type: event,
    message: { role: 'assistant', content: [{ type: 'thinking', thinking }] },
  });

  it('notifies the view while thinking streams, before any text', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    let notifications = 0;
    controller.onMessage(() => {
      notifications++;
    });

    // Open the assistant bubble; capture how many notifications that alone causes.
    session.emit({ type: 'message_start', message: { role: 'assistant' } });
    const baseline = notifications;

    // First reasoning chunk. There is no text yet, but the view MUST be told,
    // otherwise the thinking block never appears while streaming.
    session.emit(assistantStream('message_update', 'Đang phân tích vấn đề'));
    expect(notifications).toBeGreaterThan(baseline);
    expect(assistantItem()?.thinking).toBe('Đang phân tích vấn đề');

    // Growing reasoning keeps notifying (a live stream, not one final dump).
    const afterFirst = notifications;
    session.emit(assistantStream('message_update', 'Đang phân tích vấn đề ... thêm nữa'));
    expect(notifications).toBeGreaterThan(afterFirst);
    expect(assistantItem()?.thinking).toBe('Đang phân tích vấn đề ... thêm nữa');
  });

  it('surfaces thinking even when the turn ends with no text (reasoning-only)', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    let notifications = 0;
    controller.onMessage(() => {
      notifications++;
    });

    session.emit({ type: 'message_start', message: { role: 'assistant' } });
    const baseline = notifications;
    // Stream ends without any `text` block ever appearing.
    session.emit(assistantStream('message_end', 'chỉ suy nghĩ, không ra text'));

    expect(assistantItem()?.thinking).toBe('chỉ suy nghĩ, không ra text');
    expect(notifications).toBeGreaterThan(baseline);
  });
});