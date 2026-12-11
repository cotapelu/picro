// Regression: a turn truncated mid-tool-call must not leave a pending '○' row
// hanging forever in the transcript.
//
// Symptom: the user ran "scan toàn bộ code"; the model hit the output token
// limit while streaming a tool call. The transcript showed "○ read …" pending
// forever while the agent silently stopped.
//
// Fix under test:
//   1. message_end with stopReason 'length' closes every pending tool row it
//      created (marked as failed: "model output was cut off").
//   2. `truncated_continue` surfaces an info toast instead of going silent.
//   3. 'error' events read the real `message` field (not just `error`).

import { describe, it, expect, afterEach, vi } from 'vitest';
import { InteractiveController } from './interactive-controller.js';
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

describe('InteractiveController - truncation/error surfacing', () => {
  let controller: InteractiveController | undefined;
  afterEach(() => controller?.dispose());

  it('closes orphan pending tool rows when the turn ends with stopReason=length', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    session.emit({ type: 'agent_start' });
    session.emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    // Model streams a tool call and gets cut off mid-stream — no
    // tool_execution_start ever fires for it.
    session.emit({
      type: 'message_update',
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tool-1', name: 'read', arguments: { path: '/x' } }],
        stopReason: 'length',
      },
    });
    session.emit({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'partial…' }], stopReason: 'length' },
    });

    const tool = controller
      .getTranscript()
      .find((item) => item.id === 'tool-tool-1');
    expect(tool).toBeDefined();
    expect(tool?.toolResult?.isError).toBe(true);
    expect(tool?.toolResult?.content?.[0]?.text).toContain('cut off');
  });

  it('does NOT touch pending tool rows on a normal message_end', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    session.emit({ type: 'agent_start' });
    session.emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    session.emit({
      type: 'message_update',
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tool-2', name: 'read', arguments: { path: '/x' } }],
        stopReason: 'toolUse',
      },
    });
    // Normal end: tool call will be executed, row must stay pending.
    session.emit({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'toolUse' },
    });

    const tool = controller
      .getTranscript()
      .find((item) => item.id === 'tool-tool-2');
    expect(tool).toBeDefined();
    expect(tool?.toolResult).toBeUndefined(); // still pending
  });

  it('shows an info toast when the loop auto-continues after truncation', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    session.emit({ type: 'truncated_continue', round: 3, continuation: 1, max: 3 });

    const toasts = controller.getToasts();
    expect(toasts.some((t) => t.message.includes('tự động tiếp tục'))).toBe(true);
  });

  it('closes orphan tool rows and writes a transcript trace when the stream errors (no message_end)', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    session.emit({ type: 'agent_start' });
    session.emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    session.emit({
      type: 'message_update',
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tool-9', name: 'read', arguments: { path: '/x' } }],
      },
    });
    // Stream dies without any message_end — this is the path that used to leave
    // a permanent pending '○' row with only a 3s toast as a clue.
    session.emit({ type: 'error', message: 'Connection closed by provider' });

    const tool = controller
      .getTranscript()
      .find((item) => item.id === 'tool-tool-9');
    expect(tool).toBeDefined();
    expect(tool?.toolResult?.isError).toBe(true);
    expect(tool?.toolResult?.content?.[0]?.text).toContain('stream error / aborted');

    const systemLine = controller
      .getTranscript()
      .find((item) => item.kind === 'system' && item.text?.includes('Connection closed by provider'));
    expect(systemLine).toBeDefined();
  });

  it('sweeps orphan rows on agent_end even without message_end or error', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    session.emit({ type: 'agent_start' });
    session.emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    session.emit({
      type: 'message_update',
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tool-10', name: 'read', arguments: { path: '/x' } }],
      },
    });
    // No message_end, no error — straight to agent_end.
    session.emit({ type: 'agent_end', messages: [] });

    const tool = controller
      .getTranscript()
      .find((item) => item.id === 'tool-tool-10');
    expect(tool).toBeDefined();
    expect(tool?.toolResult?.isError).toBe(true);
  });

  it('surfaces the real error text from an error event, not a generic placeholder', () => {
    const { runtime, session } = createMockRuntime();
    controller = new InteractiveController({ runtime });

    session.emit({ type: 'error', message: 'model hit the output token limit' });

    const toasts = controller.getToasts();
    expect(toasts.some((t) => t.message.includes('output token limit'))).toBe(true);
    expect(toasts.every((t) => t.message !== 'Lỗi')).toBe(true);
  });
});
