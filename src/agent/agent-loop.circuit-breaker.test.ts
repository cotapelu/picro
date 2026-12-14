// SPDX-License-Identifier: Apache-2.0
/**
 * Circuit breaker on the stream path of AgentLoop.
 *
 * Retryable provider failures (429/5xx/network) recorded while streaming must
 * count towards the shared circuit breaker; once the threshold is reached the
 * breaker opens and the next run must fail fast WITHOUT hitting the provider.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { AgentLoop } from './agent-loop.js';
import { MessageQueue } from './message-queue.js';
import { EventEmitter } from '../events/event-emitter.js';
import { ToolExecutor } from './tool-executor.js';
import { resetCircuitBreaker, checkCircuitBreaker } from './retry-policy.js';
import type { Model } from '../llm/index.js';

const CB_KEY = `test-cb-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const errorStream = (errorMessage: string, status = 429) =>
  (async function* () {
    yield {
      type: 'error',
      reason: 'error',
      error: { errorMessage, status, stopReason: 'error' },
    };
  })();

function createLoop(streamFn: any) {
  const toolExecutor = new ToolExecutor({ timeout: 1000 });
  return new AgentLoop(
    {
      maxRounds: 1,
      systemPrompt: 'test',
      maxRetries: 5,
      retryDelayMs: 1,
      maxRetryDelayMs: 2,
    } as any,
    new EventEmitter(),
    toolExecutor,
    null,
    { shouldContinue: () => false, formatResults: () => '' } as any,
    async () => ({ content: 'unused', toolCalls: [], stopReason: 'stop' }),
    streamFn,
    [],
    CB_KEY,
  );
}

async function runToEnd(loop: AgentLoop) {
  const gen = loop.stream('hi', new MessageQueue(), new MessageQueue());
  let next = await gen.next();
  while (!next.done) next = await gen.next();
  return next.value;
}

describe('AgentLoop - circuit breaker on stream path', () => {
  afterEach(() => resetCircuitBreaker(CB_KEY));

  it('opens the circuit after repeated provider failures and fails fast before the next call', async () => {
    let calls = 0;
    const streamFn = async () => {
      calls++;
      return errorStream('429 status code (no body)', 429);
    };

    const result = await runToEnd(createLoop(streamFn));
    expect(result.success).toBe(false);
    expect(calls).toBe(5); // 1 initial + 4 retries; the 5th failure opens the breaker and stops the loop
    expect(String(result.error)).toMatch(/circuit breaker open/i);

    // Breaker must be open now (threshold = 5 failures)
    expect(checkCircuitBreaker(CB_KEY).allowed).toBe(false);

    // Next run must fail fast WITHOUT calling the provider again
    const result2 = await runToEnd(createLoop(streamFn));
    expect(calls).toBe(5); // fast-fail: no additional provider call
    expect(result2.success).toBe(false);
    expect(String(result2.error)).toMatch(/circuit breaker open/i);
  }, 10_000);
});
