// SPDX-License-Identifier: Apache-2.0
/**
 * Regression: streamed turns must be persisted to the session file.
 *
 * The loop emits two payload shapes for the same event: non-streaming runs put
 * the turn in `event.turn`, streaming runs put it in `event.message`. The
 * persistence block in AgentSession._processAgentEvent read only event.turn, so
 * every turn produced by the streaming path was written nowhere. Observable
 * effect: a session ran three turns against a model and the session jsonl
 * contained zero assistant entries for them — the history was invisible to
 * /sessions, /resume and every later turn's context.
 */

import { describe, it, expect, vi } from 'vitest';
import { AgentSession } from './agent-session.js';
import { DefaultModelRegistry } from './model-registry.js';
import { SettingsManager } from '../runtime/settings-manager.js';

function createSession(sessionManager: any) {
  return new AgentSession({
    agent: mockAgent(),
    sessionManager,
    settingsManager: SettingsManager.inMemory({}),
    cwd: '/test',
    resourceLoader: {
      getAgentsFiles: () => undefined,
      getSkills: () => undefined,
      getAppendSystemPrompt: () => [],
      getExtensions: () => ({ runtime: { flagValues: new Map() }, extensions: [], errors: [] }),
    },
    modelRegistry: {
      hasConfiguredAuth: () => true,
    } as unknown as DefaultModelRegistry,
  } as any);
}

function mockAgent() {
  return {
    subscribe: vi.fn(() => () => {}),
    registerTool: vi.fn(),
    clearAllQueues: vi.fn(),
    abort: vi.fn(),
    setModel: vi.fn(),
    getToolNames: vi.fn(() => []),
    steer: vi.fn(),
    followUp: vi.fn(),
    getConfig: vi.fn(() => ({})),
    run: vi.fn(),
    runStream: vi.fn(async function* () { /* no events */ }),
    resume: vi.fn(),
    resumeStream: vi.fn(async function* () { /* no events */ }),
    canStream: () => true,
    state: { isRunning: false, history: [], messages: [] },
  };
}

function baseSessionManager() {
  return {
    getLeafId: () => 'leaf',
    getSessionFile: () => undefined,
    getSessionId: () => 'sid',
    appendMessage: vi.fn(),
    appendModelChange: vi.fn(),
    appendThinkingLevelChange: vi.fn(),
    getBranch: () => [],
    buildSessionContext: () => ({ messages: [] }),
  };
}

const assistantTurn = () => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'kết quả' }],
  stopReason: 'stop',
  timestamp: Date.now(),
});

/** Feed a raw loop event through the session exactly like the agent bridge does. */
function feed(session: AgentSession, event: any) {
  (session as any)._processAgentEvent(event);
}

describe('AgentSession persistence accepts both event shapes', () => {
  it('persists a turn delivered as event.message (streaming path)', () => {
    const sessionManager = baseSessionManager();
    const session = createSession(sessionManager);

    feed(session, {
      type: 'message:end',
      timestamp: Date.now(),
      message: assistantTurn(),   // streaming shape: no `turn`
    });

    expect(sessionManager.appendMessage).toHaveBeenCalledTimes(1);
    expect(sessionManager.appendMessage.mock.calls[0][0].content[0].text).toBe('kết quả');
  });

  it('still persists a turn delivered as event.turn (non-streaming path)', () => {
    const sessionManager = baseSessionManager();
    const session = createSession(sessionManager);

    feed(session, {
      type: 'message:end',
      timestamp: Date.now(),
      turn: assistantTurn(),      // non-streaming shape
    });

    expect(sessionManager.appendMessage).toHaveBeenCalledTimes(1);
  });

  it('records the assistant message for auto-retry bookkeeping in both shapes', () => {
    const sessionManager = baseSessionManager();
    const session = createSession(sessionManager);

    feed(session, { type: 'message:end', timestamp: Date.now(), message: assistantTurn() });
    expect((session as any)._lastAssistantMessage?.content[0].text).toBe('kết quả');
  });

  it('does not persist a message_end that carries neither field', () => {
    const sessionManager = baseSessionManager();
    const session = createSession(sessionManager);

    feed(session, { type: 'message:end', timestamp: Date.now() });

    expect(sessionManager.appendMessage).not.toHaveBeenCalled();
  });
});