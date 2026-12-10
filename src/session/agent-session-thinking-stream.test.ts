// SPDX-License-Identifier: Apache-2.0
/**
 * Regression: reasoning must stream to the UI, not arrive as one final dump.
 *
 * Reported symptom: on a reasoning model nothing appeared while the model was
 * thinking, and text showed up in a single lump when the turn finished.
 *
 * Root cause: AgentSession.prompt() drove agent.run() / agent.resume(), which
 * execute with isStreaming=false. AgentLoop then calls llmComplete and emits
 * only message:start / message:end — message:update is never emitted at all, so
 * the provider's thinking_delta events had no route to the UI. The controller
 * was already correct; the session simply never streamed.
 *
 * These tests pin both halves of the fix:
 *  1. the loop only emits incremental updates on the streaming path
 *  2. the session must drive that path
 */

import { describe, it, expect, vi } from 'vitest';
import { AgentLoop } from '../agent/agent-loop.js';
import { MessageQueue } from '../agent/message-queue.js';
import { EventEmitter } from '../events/event-emitter.js';
import { ToolExecutor } from '../agent/tool-executor.js';
import type { Model } from '../llm/index.js';
import type { AssistantMessage } from '../llm/types.js';
import { AgentSession } from './agent-session.js';
import { DefaultModelRegistry } from './model-registry.js';
import { SettingsManager } from '../runtime/settings-manager.js';

function model(): Model {
  return {
    id: 'm',
    name: 'm',
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: 'http://x',
    reasoning: true,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1000,
    maxTokens: 100,
  };
}

function assistantMessage(content: any[], stopReason = 'stop'): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'openai',
    model: 'm',
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: stopReason as any,
    timestamp: Date.now(),
  };
}

/**
 * A stream that emits a thinking delta, then finishes. Round 1 asks for a tool
 * so the loop runs a second round; round 2 answers with text and stops.
 *
 * Mirrors the real provider contract in openai-compatible.ts: ONE `output`
 * object is created per request and mutated in place (blocks are pushed into
 * output.content), then handed to every event as `partial`. AgentLoop keeps the
 * reference from the `start` event and re-reads it on each delta, so a mock that
 * builds a fresh object per event hides the accumulated thinking.
 */
function thinkingStream() {
  let rounds = 0;
  return async function* () {
    rounds += 1;
    const partial = assistantMessage([]);
    yield { type: 'start', partial };

    const thinkingBlock = { type: 'thinking', thinking: 'Đang phân tích' };
    partial.content.push(thinkingBlock);
    yield { type: 'thinking_delta', contentIndex: 0, delta: 'Đang phân tích', partial };

    if (rounds === 1) {
      partial.content.push({ type: 'toolCall', id: 'c1', name: 'noop', arguments: {} });
      partial.stopReason = 'toolUse' as any;
      yield { type: 'done', reason: 'toolUse', message: partial };
    } else {
      partial.content.push({ type: 'text', text: 'kết quả' });
      partial.stopReason = 'stop' as any;
      yield { type: 'done', reason: 'stop', message: partial };
    }
  };
}

function createLoop(streamFn: any) {
  const toolExecutor = new ToolExecutor({ timeout: 1000 });
  toolExecutor.register({
    name: 'noop',
    description: 'no-op',
    parameters: { type: 'object', properties: {} },
    handler: async () => 'ok',
  });
  return new AgentLoop(
    { maxRounds: 5, systemPrompt: 'test' } as any,
    new EventEmitter(),
    toolExecutor,
    null,
    { shouldContinue: () => false, formatResults: () => '' } as any,
    async () => ({ content: 'unused', toolCalls: [], stopReason: 'stop' }),
    streamFn,
    [{ name: 'noop', description: 'no-op', parameters: { type: 'object', properties: {} } }] as any,
  );
}

async function drain(gen: AsyncGenerator<any, any>) {
  let next = await gen.next();
  while (!next.done) next = await gen.next();
  return next.value;
}

function collectUpdates(loop: AgentLoop): any[] {
  const updates: any[] = [];
  (loop as any).emitter.on('message:update', (e: any) => updates.push(e));
  return updates;
}

describe('AgentLoop - incremental events require the streaming path', () => {
  it('emits message:update carrying thinking when streaming', async () => {
    const loop = createLoop(thinkingStream());
    const updates = collectUpdates(loop);

    await drain(loop.stream('hi', new MessageQueue(), new MessageQueue()));

    expect(updates.length).toBeGreaterThan(0);
    const sawThinking = updates.some((e) =>
      (e.message?.content ?? []).some((c: any) => c.type === 'thinking' && c.thinking),
    );
    expect(sawThinking).toBe(true);
  });

  it('emits NO message:update on the non-streaming path', async () => {
    const loop = createLoop(thinkingStream());
    const updates = collectUpdates(loop);

    await loop.run('hi', new MessageQueue(), new MessageQueue());

    // The defect itself: run() hands the UI one final dump and nothing between.
    expect(updates).toEqual([]);
  });
});

function createSession(agent: any) {
  return new AgentSession({
    agent,
    sessionManager: {
      getLeafId: () => 'leaf',
      getSessionFile: () => undefined,
      getSessionId: () => 'sid',
      appendMessage: vi.fn(),
      appendModelChange: vi.fn(),
      appendThinkingLevelChange: vi.fn(),
      getBranch: () => [],
      buildSessionContext: () => ({ messages: [] }),
    } as any,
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
    state: { isRunning: false, history: [], messages: [] },
  };
}

describe('AgentSession - must drive the streaming path', () => {
  it('first turn goes through runStream, never run()', async () => {
    const agent = mockAgent();
    const session = createSession(agent);
    (session as any)._model = { provider: 'openai', contextWindow: 10_000 };
    (session as any).waitForRetry = vi.fn().mockResolvedValue(undefined);

    await session.prompt('hello');

    expect(agent.runStream).toHaveBeenCalled();
    expect(agent.run).not.toHaveBeenCalled();
    expect(agent.resume).not.toHaveBeenCalled();
  });

  it('falls back to the non-streaming path when the agent cannot stream', async () => {
    const agent = mockAgent();
    agent.canStream = vi.fn(() => false);
    const session = createSession(agent);
    (session as any)._model = { provider: 'openai', contextWindow: 10_000 };
    (session as any).waitForRetry = vi.fn().mockResolvedValue(undefined);

    await session.prompt('hello');

    // Legacy setLLMProvider injects only llmComplete; must not throw.
    expect(agent.run).toHaveBeenCalled();
    expect(agent.runStream).not.toHaveBeenCalled();
  });

  it('a follow-up turn with history goes through resumeStream, never resume()', async () => {
    const agent = mockAgent();
    agent.state.history = [
      { role: 'user', content: [{ type: 'text', text: 'trước' }], timestamp: Date.now() },
      { role: 'assistant', content: [{ type: 'text', text: 'xong' }], timestamp: Date.now() },
    ];
    const session = createSession(agent);
    (session as any)._model = { provider: 'openai', contextWindow: 10_000 };
    (session as any)._agentState = agent.state;
    (session as any).waitForRetry = vi.fn().mockResolvedValue(undefined);

    await session.prompt('tiếp theo');

    expect(agent.resumeStream).toHaveBeenCalled();
    expect(agent.resume).not.toHaveBeenCalled();
    expect(agent.run).not.toHaveBeenCalled();
    expect(agent.steer).toHaveBeenCalled();
  });
});