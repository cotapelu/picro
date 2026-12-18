/**
 * Resilience Patterns
 * ORDER.md §10: 7 Resilience Controls
 *
 * Modules (each ≤200 lines):
 *   retry.ts        - 1. Retry: exp backoff + jitter
 *   timeout.ts      - 2. Timeout: all I/O
 *   circuit-breaker.ts - 3. Circuit Breaker: closed/open/half-open
 *   bulkhead.ts     - 4. Bulkhead: isolate pools
 *   fallback.ts     - 5. Fallback: cache/default/degraded
 *   graceful-shutdown.ts - 7. Graceful Shutdown
 *   resilience.ts   - Composed wrapper (withResilience)
 *   idempotency.ts  - Idempotency keys (ORDER.md §8)
 *   health.ts       - Health checks (src/observability/health.ts)
 */

import { withRetry, type RetryOptions } from './retry.js';
import { withTimeout, TimeoutError, type TimeoutOptions } from './timeout.js';
import { CircuitBreaker, type CircuitBreakerOptions, type CircuitState } from './circuit-breaker.js';
import { Bulkhead, BulkheadRejectedError, BulkheadTimeoutError, type BulkheadOptions } from './bulkhead.js';
import { withFallback, type FallbackOptions } from './fallback.js';
import {
  registerShutdownHandler,
  gracefulShutdown,
  setupGracefulShutdown,
  type ShutdownHandler,
} from './graceful-shutdown.js';
import { withResilience, type ResilienceOptions } from './resilience.js';

// Re-export idempotency (ORDER.md §8)
import {
  InMemoryIdempotencyStore,
  generateIdempotencyKey,
  generateOperationId,
  withIdempotency,
  createIdempotencyMiddleware,
  type IdempotencyRecord,
  type IdempotencyStore,
  type IdempotencyOptions,
  type IdempotencyResult,
} from './idempotency.js';

// Public named exports
export {
  withRetry,
  withTimeout,
  TimeoutError,
  CircuitBreaker,
  Bulkhead,
  BulkheadRejectedError,
  BulkheadTimeoutError,
  withFallback,
  registerShutdownHandler,
  gracefulShutdown,
  setupGracefulShutdown,
  withResilience,
  InMemoryIdempotencyStore,
  generateIdempotencyKey,
  generateOperationId,
  withIdempotency,
  createIdempotencyMiddleware,
};
export type {
  RetryOptions,
  TimeoutOptions,
  CircuitBreakerOptions,
  CircuitState,
  BulkheadOptions,
  FallbackOptions,
  ShutdownHandler,
  ResilienceOptions,
  IdempotencyRecord,
  IdempotencyStore,
  IdempotencyOptions,
  IdempotencyResult,
};

export default {
  withRetry,
  withTimeout,
  TimeoutError,
  CircuitBreaker,
  Bulkhead,
  BulkheadRejectedError,
  BulkheadTimeoutError,
  withFallback,
  registerShutdownHandler,
  gracefulShutdown,
  setupGracefulShutdown,
  withResilience,
};
