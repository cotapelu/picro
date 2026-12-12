// SPDX-License-Identifier: Apache-2.0
/**
 * Regression: a provider failure BEFORE any content reaches the UI (e.g. HTTP
 * 429 "status code (no body)" from the gateway) must be retried automatically
 * instead of killing the run silently.
 *
 * Retry policy (defaults): 5 retries, base delay 2s, delay = base * 2^n,
 * capped at 30s. Tests override the delays to stay fast.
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
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 8_000,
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

const successStream = () =>
  (async function* () {
    const partial = assistantMessage([]);
    yield { type: 'start', partial };
    partial.content.push({ type: 'text', text: 'xin chào' } as any);
    yield { type: 'text_delta', delta: 'xin chào', partial };
    partial.stopReason = 'stop' as any;
    yield { type: 'done', reason: 'stop', message: partial };
  })();

const errorStream = (errorMessage: string, status = 429) =>
  (async function* () {
    yield {
      type: 'error',
      reason: 'error',
      error: { errorMessage, status, stopReason: 'error' },
    };
  })();

function createLoop(streamFn: any, overrides: any = {}) {
  const toolExecutor = new ToolExecutor({ timeout: 1000 });
  return new AgentLoop(
    {
      maxRounds: 3,
      systemPrompt: 'test',
      maxRetries: 5,
      retryDelayMs: 1,
      maxRetryDelayMs: 2,
      ...overrides,
    } as any,
    new EventEmitter(),
    toolExecutor,
    null,
    { shouldContinue: () => false, formatResults: () => '' } as any,
    async () => ({ content: 'unused', toolCalls: [], stopReason: 'stop' }),
    streamFn,
    [],
  );
}

function collectEvents(loop: AgentLoop, type: string): any[] {
  const out: any[] = [];
  (loop as any).emitter.on(type, (e: any) => out.push(e));
  return out;
}

async function runToEnd(loop: AgentLoop) {
  const gen = loop.stream('hi', new MessageQueue(), new MessageQueue());
  // drain generator to completion
  let next = await gen.next();
  while (!next.done) next = await gen.next();
  return next.value;
}

describe('AgentLoop - retry of transient provider failures', () => {
  it('retries when the stream fails BEFORE any content (429 with no body)', async () => {
    let calls = 0;
    const streamFn = async () => {
      calls++;
      if (calls === 1) return errorStream('429 status code (no body)', 429);
      return successStream();
    };
    const loop = createLoop(streamFn);
    const retries = collectEvents(loop, 'auto_retry_start');

    const result = await runToEnd(loop);

    expect(calls).toBe(2);
    expect(result.success).toBe(true);
    expect(retries).toHaveLength(1);
    expect(retries[0].maxAttempts).toBe(5);
  });

  it('retries when the stream THROWS before producing anything (connection refused)', async () => {
    let calls = 0;
    const streamFn = async () => {
      calls++;
      if (calls === 1) {
        const err: any = new Error('connect ECONNREFUSED 127.0.0.1:443');
        err.code = 'ECONNREFUSED';
        throw err;
      }
      return successStream();
    };
    const loop = createLoop(streamFn);
    const retries = collectEvents(loop, 'auto_retry_start');

    const result = await runToEnd(loop);

    expect(calls).toBe(2);
    expect(result.success).toBe(true);
    expect(retries).toHaveLength(1);
  });

  it('gives up after the configured retry budget and reports the error', async () => {
    let calls = 0;
    const streamFn = async () => {
      calls++;
      return errorStream('429 status code (no body)', 429);
    };
    const loop = createLoop(streamFn);
    const retries = collectEvents(loop, 'auto_retry_start');
    const errors = collectEvents(loop, 'error');

    const result = await runToEnd(loop);

    expect(calls).toBe(6); // 1 initial + 5 retries
    expect(retries).toHaveLength(5);
    expect(result.success).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
    expect(String(errors[0].message)).toMatch(/429/);
  }, 10_000);

  it('does NOT retry once content has started streaming (no duplicate output)', async () => {
    let calls = 0;
    const streamFn = async () => {
      calls++;
      return (async function* () {
        const partial = assistantMessage([]);
        yield { type: 'start', partial };
        partial.content.push({ type: 'text', text: 'partial…' } as any);
        yield { type: 'text_delta', delta: 'partial…', partial };
        yield {
          type: 'error',
          reason: 'error',
          error: { errorMessage: '429 status code (no body)', status: 429, stopReason: 'error' },
        };
      })();
    };
    const loop = createLoop(streamFn);
    const retries = collectEvents(loop, 'auto_retry_start');

    const result = await runToEnd(loop);

    expect(calls).toBe(1);
    expect(retries).toHaveLength(0);
    expect(result.success).toBe(false);
  });

  it('does NOT retry non-retryable errors (400 bad request)', async () => {
    let calls = 0;
    const streamFn = async () => {
      calls++;
      return errorStream('400 status code (bad request)', 400);
    };
    const loop = createLoop(streamFn);
    const retries = collectEvents(loop, 'auto_retry_start');

    const result = await runToEnd(loop);

    expect(calls).toBe(1);
    expect(retries).toHaveLength(0);
    expect(result.success).toBe(false);
  });
});
