// SPDX-License-Identifier: Apache-2.0
/**
 * Regression: a turn truncated by the output-token limit must not end silently.
 *
 * Symptom: the agent ran a couple of turns and then simply returned to the
 * prompt — no final answer, no error, nothing. It looked like it stopped for
 * no reason.
 *
 * Cause: with a high thinking level the model spends its whole output budget on
 * reasoning (observed: R39k reasoning tokens, 811 tokens of real output). When
 * the budget runs out mid-reasoning, finish_reason is 'length' and no toolCall
 * block ever completes, so toolCalls is empty and shouldContinue() is false.
 * The turn already handled `length && toolCalls.length > 0` by failing the tool
 * calls and retrying, but the empty-toolCalls case fell through: the loop
 * emitted agent:end with success=true and the controller, which ignores that
 * result, showed nothing at all.
 */

import { describe, it, expect } from 'vitest';
import { AgentLoop } from './agent-loop.js';
import { MessageQueue } from './message-queue.js';
import { EventEmitter } from '../events/event-emitter.js';
import { ToolExecutor } from './tool-executor.js';
import type { Model } from '../llm/index.js';
import type { AssistantMessage } from '../llm/types.js';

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
    contextWindow: 200_000,
    maxTokens: 65_536,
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

function createLoop(streamFn: any) {
  const toolExecutor = new ToolExecutor({ timeout: 1000 });
  return new AgentLoop(
    { maxRounds: 5, systemPrompt: 'test' } as any,
    new EventEmitter(),
    toolExecutor,
    null,
    { shouldContinue: () => false, formatResults: () => '' } as any,
    async () => ({ content: 'unused', toolCalls: [], stopReason: 'stop' }),
    streamFn,
    [] as any,
  );
}

/** A stream whose only turn ends with finish_reason 'length' and text only. */
function truncatedStream() {
  return async function* () {
    const partial = assistantMessage([]);
    yield { type: 'start', partial };
    partial.content.push({ type: 'thinking', thinking: 'suý nghĩ rất dài...' });
    yield { type: 'thinking_delta', contentIndex: 0, delta: 'suý nghĩ rất dài...', partial };
    partial.content.push({ type: 'text', text: 'câu trả lời bị cắt' });
    partial.stopReason = 'length' as any;
    yield { type: 'done', reason: 'length', message: partial };
  };
}

function collectEvents(loop: AgentLoop, type: string): any[] {
  const out: any[] = [];
  (loop as any).emitter.on(type, (e: any) => out.push(e));
  return out;
}

async function runToEnd(loop: AgentLoop) {
  const gen = loop.stream('hi', new MessageQueue(), new MessageQueue());
  let next = await gen.next();
  while (!next.done) next = await gen.next();
  return next.value;
}

describe('AgentLoop - truncated turns are reported, not silent', () => {
  it('marks a length-truncated turn as failed and explains why', async () => {
    const loop = createLoop(truncatedStream());
    const result = await runToEnd(loop);

    // success=true is what hid the truncation from the user
    expect(result.success).toBe(false);
    expect(result.stopReason).toBe('length');
    expect(typeof result.error).toBe('string');
    expect(result.error).toMatch(/token|length|truncat/i);
  });

  it('emits an error event so the UI can surface it', async () => {
    const loop = createLoop(truncatedStream());
    const errors = collectEvents(loop, 'error');

    await runToEnd(loop);

    expect(errors.length).toBeGreaterThan(0);
    const message = String(errors[0].message ?? errors[0].error ?? '');
    expect(message).toMatch(/token|length|truncat/i);
  });

  it('emits agent:end so the UI leaves the processing state', async () => {
    const loop = createLoop(truncatedStream());
    const ends = collectEvents(loop, 'agent:end');

    await runToEnd(loop);

    expect(ends.length).toBe(1);
  });

  it('still fails the tool calls when truncation happens mid-tool-call (existing behaviour)', async () => {
    const streamFn = async function* () {
      const partial = assistantMessage([]);
      yield { type: 'start', partial };
      // A toolCall block with no arguments survives the filter, so toolCalls is
      // non-empty and the pre-existing handling must still run.
      partial.content.push({ type: 'toolCall', id: 'c1', name: 'noop', arguments: undefined });
      partial.stopReason = 'length' as any;
      yield { type: 'done', reason: 'length', message: partial };
    };
    const loop = createLoop(streamFn);
    const errors = collectEvents(loop, 'error');

    // No tool registered, so nothing to execute; the turn must still terminate
    // and report the truncation.
    const result = await runToEnd(loop);
    expect(result.success).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
  });
});