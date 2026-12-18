/**
 * Composed Resilience Wrapper
 * ORDER.md §10: Compose retry, timeout, circuit breaker, bulkhead, fallback
 *
 * Wrap order (outermost -> innermost):
 *   fallback > bulkhead > circuit breaker > timeout > retry > fn
 * Timeout wraps retry so each individual attempt is bounded by the same
 * timeout window. For per-attempt timeout, nest withTimeout inside retry.
 */

import { CircuitBreaker } from './circuit-breaker.js';
import { Bulkhead } from './bulkhead.js';
import { withFallback, type FallbackOptions } from './fallback.js';
import { withRetry, type RetryOptions } from './retry.js';
import { withTimeout, type TimeoutOptions } from './timeout.js';

export interface ResilienceOptions<T> {
  retry?: RetryOptions;
  timeout?: TimeoutOptions;
  circuitBreaker?: CircuitBreaker;
  bulkhead?: Bulkhead;
  fallback?: FallbackOptions<T>;
}

export async function withResilience<T>(
  fn: () => Promise<T>,
  options: ResilienceOptions<T> = {}
): Promise<T> {
  let innerFn = fn;

  // Wrap with fallback (outermost)
  if (options.fallback) {
    const fallbackFn = innerFn;
    const fallback = options.fallback;
    innerFn = () => withFallback(fallbackFn, fallback);
  }

  // Wrap with bulkhead
  if (options.bulkhead) {
    const bulkheadFn = innerFn;
    const bulkhead = options.bulkhead;
    innerFn = () => bulkhead.execute(bulkheadFn);
  }

  // Wrap with circuit breaker
  if (options.circuitBreaker) {
    const cbFn = innerFn;
    const circuitBreaker = options.circuitBreaker;
    innerFn = () => circuitBreaker.execute(cbFn);
  }

  // Wrap with timeout
  if (options.timeout) {
    const timeoutFn = innerFn;
    const timeout = options.timeout;
    innerFn = () => withTimeout(timeoutFn(), timeout);
  }

  // Wrap with retry (innermost)
  if (options.retry) {
    const retryFn = innerFn;
    const retry = options.retry;
    innerFn = () => withRetry(retryFn, retry);
  }

  return innerFn();
}

export type {
  RetryOptions,
  TimeoutOptions,
  FallbackOptions,
};
