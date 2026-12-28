/**
 * Behavioural tests for src/agent/retry-policy.ts
 *
 * Covered surface:
 *  - retry budget defaults + exponential backoff with jitter bounds/cap
 *  - Retry-After header parsing (ms, seconds, HTTP-date, clamped, malformed)
 *  - circuit breaker lifecycle: closed -> open -> half-open -> closed
 *  - retryable vs non-retryable error classification
 *  - abortable sleep, request-id generation, stream-retry markers
 *  - Prometheus metrics collection + retry metrics adapter
 *
 * Randomness (Math.random) is either injected (vi.spyOn) so boundaries are
 * asserted exactly, or checked with statistical bounds over many samples.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  // defaults
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_CIRCUIT_BREAKER_THRESHOLD,
  DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS,
  DEFAULT_CIRCUIT_BREAKER_HALF_OPEN_MAX,
  // circuit breaker
  getCircuitBreaker,
  checkCircuitBreaker,
  recordCircuitBreakerFailure,
  recordCircuitBreakerSuccess,
  resetCircuitBreaker,
  type CircuitBreakerOptions,
  // delays
  retryDelayMs,
  retryDelayFor,
  type RetryDelayOptions,
  // errors
  isRetryableLLMError,
  // sleep / ids / markers
  abortableSleep,
  generateRequestId,
  STREAM_RETRY_EXHAUSTED_MARKER,
  withStreamRetryExhaustedMarker,
  isStreamRetryExhaustedMessage,
  stripStreamRetryMarker,
  // metrics
  noopRetryMetrics,
  PrometheusMetrics,
  createPrometheusRetryMetrics,
  globalRetryMetrics,
} from './retry-policy.js';

/** Headers-like stub mimicking a WHATWG Headers object (case-insensitive get). */
function headersLike(map: Record<string, string>): { get: (name: string) => string | undefined } {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) lower[k.toLowerCase()] = v;
  return { get: (name: string) => lower[name.toLowerCase()] };
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

describe('retry-policy defaults', () => {
  it('documents the retry budget defaults', () => {
    expect(DEFAULT_MAX_RETRIES).toBe(5);
    expect(DEFAULT_BASE_DELAY_MS).toBe(2000);
    expect(DEFAULT_MAX_DELAY_MS).toBe(30_000);
  });

  it('documents the circuit breaker defaults', () => {
    expect(DEFAULT_CIRCUIT_BREAKER_THRESHOLD).toBe(5);
    expect(DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS).toBe(60_000);
    expect(DEFAULT_CIRCUIT_BREAKER_HALF_OPEN_MAX).toBe(3);
  });

  it('noopRetryMetrics has no callbacks installed', () => {
    expect(noopRetryMetrics).toEqual({});
    expect(noopRetryMetrics.onRetryStart).toBeUndefined();
    expect(noopRetryMetrics.onCircuitOpen).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Exponential backoff with jitter
// ---------------------------------------------------------------------------

describe('retryDelayMs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('grows exponentially by attempt (jitter disabled for determinism)', () => {
    const opts: RetryDelayOptions = { jitterFactor: 0 };
    expect(retryDelayMs(0, opts)).toBe(2000); // 2s
    expect(retryDelayMs(1, opts)).toBe(4000); // 4s
    expect(retryDelayMs(2, opts)).toBe(8000); // 8s
    expect(retryDelayMs(3, opts)).toBe(16000); // 16s
  });

  it('uses the documented defaults when no options are given', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // jitter factor exactly 1.0
    expect(retryDelayMs(0)).toBe(DEFAULT_BASE_DELAY_MS);
    expect(retryDelayMs(4, { jitterFactor: 0.5 })).toBe(DEFAULT_MAX_DELAY_MS); // 32000 capped to 30s
  });

  it('caps the backoff at maxDelayMs (max-retry cutoff for the delay curve)', () => {
    const opts: RetryDelayOptions = { jitterFactor: 0, maxDelayMs: 5000 };
    expect(retryDelayMs(0, opts)).toBe(2000);
    expect(retryDelayMs(1, opts)).toBe(4000);
    expect(retryDelayMs(2, opts)).toBe(5000); // 8000 -> capped
    expect(retryDelayMs(50, opts)).toBe(5000); // stays capped, never grows again
  });

  it('treats a negative or fractional attempt as its floored 0-based index', () => {
    const opts: RetryDelayOptions = { jitterFactor: 0 };
    expect(retryDelayMs(-7, opts)).toBe(2000); // clamped to attempt 0
    expect(retryDelayMs(0.9, opts)).toBe(2000); // floor(0.9) = 0
    expect(retryDelayMs(2.7, opts)).toBe(8000); // floor(2.7) = 2
  });

  it('returns 0 for a zero base delay', () => {
    expect(retryDelayMs(3, { baseDelayMs: 0, jitterFactor: 0 })).toBe(0);
  });

  it('clamps to maxDelayMs = 0', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1); // jitter factor 1.5
    expect(retryDelayMs(1, { maxDelayMs: 0 })).toBe(0);
  });

  it('falls back to MAX_SAFE_INTEGER for astronomically large attempts, then caps', () => {
    const opts: RetryDelayOptions = { jitterFactor: 0, maxDelayMs: 30_000 };
    // 2000 * 2^1000 is not a safe integer -> baseDelay = MAX_SAFE_INTEGER -> capped
    expect(retryDelayMs(1000, opts)).toBe(30_000);
  });

  it('honours a non-integer cap and floors the final delay', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.25); // factor = 1 - 0.5 + 0.25 = 0.75
    // 333 * 0.75 = 249.75 -> floor 249 (cap never reached)
    expect(retryDelayMs(0, { baseDelayMs: 333, jitterFactor: 0.5, maxDelayMs: 10_000 })).toBe(249);
  });

  it('clamps upward jitter to the cap', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1); // factor = 1 + jitterFactor = 1.5
    // 25000 * 1.5 = 37500 -> min(37500, 26000) = 26000
    expect(retryDelayMs(0, { baseDelayMs: 25_000, maxDelayMs: 26_000 })).toBe(26_000);
  });

  describe('jitter bounds', () => {
    it('produces the exact lower bound when random() = 0', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      // factor = 1 - 0.5 = 0.5 -> 2000 * 0.5
      expect(retryDelayMs(0)).toBe(1000);
      expect(retryDelayMs(1, { baseDelayMs: 1000 })).toBe(1000); // 2000 * 0.5
    });

    it('produces the exact upper bound when random() = 1', () => {
      vi.spyOn(Math, 'random').mockReturnValue(1);
      // factor = 1 + 0.5 = 1.5
      expect(retryDelayMs(0)).toBe(3000);
      expect(retryDelayMs(0, { baseDelayMs: 1000, jitterFactor: 0.25 })).toBe(1250); // 1000 * 1.25
    });

    it('produces the un-jittered delay when random() = 0.5', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      expect(retryDelayMs(0, { baseDelayMs: 1234 })).toBe(1234);
      expect(retryDelayMs(0, { baseDelayMs: 1234, jitterFactor: 0 })).toBe(1234);
    });

    it('scales the band with jitterFactor', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      // factor = 1 - 0.1 = 0.9
      expect(retryDelayMs(0, { baseDelayMs: 1000, jitterFactor: 0.1 })).toBe(900);
      vi.restoreAllMocks();
      vi.spyOn(Math, 'random').mockReturnValue(1);
      // factor = 1 + 0.1 = 1.1
      expect(retryDelayMs(0, { baseDelayMs: 1000, jitterFactor: 0.1 })).toBe(1100);
    });

    it('may collapse the delay to 0 when jitterFactor exceeds 1 (band crosses zero)', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0); // factor = 1 - 1.5 = -0.5
      expect(retryDelayMs(0, { baseDelayMs: 1000, jitterFactor: 1.5 })).toBe(0);
    });

    it('stays within [base*(1-j), base*(1+j)] over many unseeded samples', () => {
      const base = 1000;
      const jitterFactor = 0.5;
      let min = Infinity;
      let max = -Infinity;
      for (let attempt = 0; attempt < 300; attempt++) {
        const d = retryDelayMs(0, { baseDelayMs: base, jitterFactor });
        min = Math.min(min, d);
        max = Math.max(max, d);
      }
      expect(min).toBeGreaterThanOrEqual(500); // base * (1 - j)
      expect(max).toBeLessThanOrEqual(1500); // base * (1 + j)
      // Band is wide: a degenerate implementation returning a constant would fail this.
      expect(max - min).toBeGreaterThan(200);
    });

    it('never exceeds the cap over many unseeded samples', () => {
      for (let i = 0; i < 300; i++) {
        const d = retryDelayMs(6, { baseDelayMs: 1000, maxDelayMs: 4000 });
        expect(d).toBeLessThanOrEqual(4000);
        expect(d).toBeGreaterThanOrEqual(0);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Circuit breaker
// ---------------------------------------------------------------------------

describe('circuit breaker', () => {
  const key = (name: string) => `test-cb:${name}`;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const k of [key('fresh'), key('open'), key('halfopen'), key('custom'), key('reset'), key('decay'), key('openstate')]) {
      resetCircuitBreaker(k);
    }
  });

  it('creates a fresh breaker in the closed state', () => {
    const cb = getCircuitBreaker(key('fresh'));
    expect(cb).toEqual({
      failures: 0,
      successes: 0,
      state: 'closed',
      lastFailureTime: 0,
      nextAttemptTime: 0,
    });
  });

  it('returns the same state object for the same key (options do not partition it)', () => {
    const a = getCircuitBreaker(key('fresh'));
    recordCircuitBreakerFailure(key('fresh'));
    const b = getCircuitBreaker(key('fresh'), { threshold: 1 });
    expect(b).toBe(a);
    expect(b.failures).toBe(1);
  });

  it('allows requests while closed', () => {
    expect(checkCircuitBreaker(key('fresh'))).toEqual({ allowed: true });
  });

  it('counts failures and stays closed until the threshold is reached', () => {
    for (let i = 1; i <= DEFAULT_CIRCUIT_BREAKER_THRESHOLD - 1; i++) {
      recordCircuitBreakerFailure(key('fresh'));
      expect(getCircuitBreaker(key('fresh')).state).toBe('closed');
      expect(checkCircuitBreaker(key('fresh')).allowed).toBe(true);
    }
    expect(getCircuitBreaker(key('fresh')).failures).toBe(4);
  });

  it('opens after threshold failures and reports retryAfterMs', () => {
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) {
      recordCircuitBreakerFailure(key('fresh'));
    }
    const cb = getCircuitBreaker(key('fresh'));
    expect(cb.state).toBe('open');
    expect(cb.failures).toBe(5);
    expect(cb.lastFailureTime).toBe(Date.now());
    expect(cb.nextAttemptTime).toBe(Date.now() + DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS);

    const result = checkCircuitBreaker(key('fresh'));
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('circuit_breaker_open');
    expect(result.retryAfterMs).toBe(DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS);
  });

  it('shrinks retryAfterMs as the open window elapses', () => {
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('fresh'));
    vi.advanceTimersByTime(10_000);
    const result = checkCircuitBreaker(key('fresh'));
    expect(result.allowed).toBe(false);
    expect(result.retryAfterMs).toBe(50_000);
  });

  it('does not open an already-open circuit earlier than the timeout', () => {
    for (let i = 0; i < 2; i++) recordCircuitBreakerFailure(key('custom'), { threshold: 2 });
    // extra failures in the open state must not push nextAttemptTime further out
    const before = getCircuitBreaker(key('custom')).nextAttemptTime;
    recordCircuitBreakerFailure(key('custom'), { threshold: 2 });
    expect(getCircuitBreaker(key('custom')).nextAttemptTime).toBe(before);
    expect(getCircuitBreaker(key('custom')).failures).toBe(3);
  });

  it('honours a custom threshold', () => {
    const options: CircuitBreakerOptions = { threshold: 2 };
    recordCircuitBreakerFailure(key('custom'), options);
    expect(getCircuitBreaker(key('custom')).state).toBe('closed');
    recordCircuitBreakerFailure(key('custom'), options);
    expect(getCircuitBreaker(key('custom')).state).toBe('open');
    expect(checkCircuitBreaker(key('custom'), options).allowed).toBe(false);
  });

  it('transitions to half-open once the timeout elapses and resets successes', () => {
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('halfopen'));
    vi.advanceTimersByTime(DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS);

    expect(checkCircuitBreaker(key('halfopen')).allowed).toBe(true);
    expect(getCircuitBreaker(key('halfopen')).state).toBe('half-open');
    expect(getCircuitBreaker(key('halfopen')).successes).toBe(0);
  });

  it('closes again after halfOpenMax successful test requests', () => {
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('halfopen'));
    vi.advanceTimersByTime(DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS);
    checkCircuitBreaker(key('halfopen')); // -> half-open

    recordCircuitBreakerSuccess(key('halfopen'));
    expect(getCircuitBreaker(key('halfopen')).state).toBe('half-open');
    recordCircuitBreakerSuccess(key('halfopen'));
    expect(getCircuitBreaker(key('halfopen')).state).toBe('half-open');
    recordCircuitBreakerSuccess(key('halfopen'));

    const cb = getCircuitBreaker(key('halfopen'));
    expect(cb.state).toBe('closed');
    expect(cb.successes).toBe(DEFAULT_CIRCUIT_BREAKER_HALF_OPEN_MAX);
    expect(cb.failures).toBe(0); // failure history wiped on close
  });

  it('closes from inside checkCircuitBreaker when enough successes already happened', () => {
    const options: CircuitBreakerOptions = { timeoutMs: 1000 };
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('halfopen'), options);
    vi.advanceTimersByTime(1000);
    checkCircuitBreaker(key('halfopen'), options); // -> half-open
    recordCircuitBreakerSuccess(key('halfopen'), options); // successes = 1 < 3 -> still half-open
    expect(getCircuitBreaker(key('halfopen')).state).toBe('half-open');

    // Inspect with a tighter halfOpenMax: the previously accrued success now qualifies.
    const result = checkCircuitBreaker(key('halfopen'), { halfOpenMax: 1 });
    expect(result.allowed).toBe(true);
    const cb = getCircuitBreaker(key('halfopen'));
    expect(cb.state).toBe('closed');
    expect(cb.failures).toBe(0);
  });

  it('reopens immediately when a half-open test request fails', () => {
    const options: CircuitBreakerOptions = { timeoutMs: 1000 };
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('halfopen'), options);
    vi.advanceTimersByTime(1000);
    checkCircuitBreaker(key('halfopen'), options); // -> half-open
    recordCircuitBreakerSuccess(key('halfopen'), options); // successes = 1

    recordCircuitBreakerFailure(key('halfopen'), options); // any failure reopens
    let cb = getCircuitBreaker(key('halfopen'));
    expect(cb.state).toBe('open');
    expect(cb.nextAttemptTime).toBe(Date.now() + 1000);
    expect(checkCircuitBreaker(key('halfopen'), options).allowed).toBe(false);

    // Second half-open window: successes were reset to 0 by the transition.
    vi.advanceTimersByTime(1000);
    checkCircuitBreaker(key('halfopen'), options); // -> half-open again
    cb = getCircuitBreaker(key('halfopen'));
    expect(cb.state).toBe('half-open');
    expect(cb.successes).toBe(0);
  });

  it('decays the failure counter on success while closed and never below zero', () => {
    recordCircuitBreakerFailure(key('decay'));
    recordCircuitBreakerFailure(key('decay'));
    recordCircuitBreakerFailure(key('decay'));
    expect(getCircuitBreaker(key('decay')).failures).toBe(3);

    recordCircuitBreakerSuccess(key('decay'));
    expect(getCircuitBreaker(key('decay')).failures).toBe(2);

    recordCircuitBreakerSuccess(key('decay'));
    recordCircuitBreakerSuccess(key('decay'));
    expect(getCircuitBreaker(key('decay')).failures).toBe(0);

    recordCircuitBreakerSuccess(key('decay')); // floor at 0
    expect(getCircuitBreaker(key('decay')).failures).toBe(0);
    expect(getCircuitBreaker(key('decay')).state).toBe('closed');
  });

  it('ignores successes while the circuit is open', () => {
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('openstate'));
    const before = { ...getCircuitBreaker(key('openstate')) };

    recordCircuitBreakerSuccess(key('openstate'));

    expect(getCircuitBreaker(key('openstate'))).toEqual(before);
  });

  it('can open again after being closed', () => {
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('decay'));
    vi.advanceTimersByTime(DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS);
    checkCircuitBreaker(key('decay')); // half-open
    recordCircuitBreakerSuccess(key('decay'));
    recordCircuitBreakerSuccess(key('decay'));
    recordCircuitBreakerSuccess(key('decay')); // closed, failures reset to 0
    expect(getCircuitBreaker(key('decay')).state).toBe('closed');

    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('decay'));
    expect(getCircuitBreaker(key('decay')).state).toBe('open');
    expect(getCircuitBreaker(key('decay')).failures).toBe(5);
  });

  it('allows test requests while half-open below the success budget', () => {
    const options: CircuitBreakerOptions = { timeoutMs: 1000 };
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('halfopen'), options);
    vi.advanceTimersByTime(1000);
    checkCircuitBreaker(key('halfopen'), options); // -> half-open, successes = 0

    expect(checkCircuitBreaker(key('halfopen'), options)).toEqual({ allowed: true });
    expect(getCircuitBreaker(key('halfopen')).state).toBe('half-open');
    expect(getCircuitBreaker(key('halfopen')).successes).toBe(0);

    recordCircuitBreakerSuccess(key('halfopen'), options); // successes = 1 < 3
    expect(checkCircuitBreaker(key('halfopen'), options)).toEqual({ allowed: true });
    expect(getCircuitBreaker(key('halfopen')).state).toBe('half-open');
  });

  it('allows traffic for an unknown circuit state (defensive default)', () => {
    getCircuitBreaker(key('reset'));
    const cb = getCircuitBreaker(key('reset')) as unknown as { state: string };
    cb.state = 'not-a-real-state';
    expect(checkCircuitBreaker(key('reset'))).toEqual({ allowed: true });
  });

  it('resetCircuitBreaker clears the state for a key', () => {
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key('reset'));
    expect(getCircuitBreaker(key('reset')).state).toBe('open');

    resetCircuitBreaker(key('reset'));

    const fresh = getCircuitBreaker(key('reset'));
    expect(fresh.state).toBe('closed');
    expect(fresh.failures).toBe(0);
    expect(checkCircuitBreaker(key('reset')).allowed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// retryDelayFor (Retry-After + circuit breaker + backoff precedence)
// ---------------------------------------------------------------------------

describe('retryDelayFor', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
    resetCircuitBreaker('test-delay-for:open');
  });

  it('maps the 1-based attempt onto the 0-based backoff curve', () => {
    const opts: RetryDelayOptions = { jitterFactor: 0 };
    expect(retryDelayFor(1, undefined, opts)).toBe(2000);
    expect(retryDelayFor(2, undefined, opts)).toBe(4000);
    expect(retryDelayFor(3, undefined, opts)).toBe(8000);
  });

  it('treats attempt 0 as attempt 0 of the curve', () => {
    expect(retryDelayFor(0, undefined, { jitterFactor: 0 })).toBe(2000);
  });

  it('honours retry-after-ms (integer)', () => {
    const err = { headers: headersLike({ 'retry-after-ms': '1500' }) };
    expect(retryDelayFor(5, err)).toBe(1500);
  });

  it('honours retry-after-ms = 0', () => {
    const err = { headers: headersLike({ 'retry-after-ms': '0' }) };
    expect(retryDelayFor(5, err)).toBe(0);
  });

  it('honours retry-after-ms decimals', () => {
    const err = { headers: headersLike({ 'retry-after-ms': '12.75' }) };
    // Header values are not floored, unlike the jittered backoff path.
    expect(retryDelayFor(5, err)).toBe(12.75);
  });

  it('clamps retry-after-ms to maxDelayMs', () => {
    const err = { headers: headersLike({ 'retry-after-ms': '999999' }) };
    expect(retryDelayFor(5, err, { maxDelayMs: 5000 })).toBe(5000);
    expect(retryDelayFor(5, err)).toBe(DEFAULT_MAX_DELAY_MS);
  });

  it('clamps a negative retry-after-ms to 0', () => {
    const err = { headers: headersLike({ 'retry-after-ms': '-50' }) };
    expect(retryDelayFor(5, err)).toBe(0);
  });

  it('falls back to retry-after when retry-after-ms is not numeric', () => {
    const err = { headers: headersLike({ 'retry-after-ms': 'soon', 'retry-after': '2' }) };
    expect(retryDelayFor(5, err)).toBe(2000);
  });

  it('honours retry-after in seconds', () => {
    expect(retryDelayFor(5, { headers: headersLike({ 'retry-after': '3' }) })).toBe(3000);
    expect(retryDelayFor(5, { headers: headersLike({ 'retry-after': '0.5' }) })).toBe(500);
  });

  it('clamps retry-after seconds to the cap', () => {
    expect(retryDelayFor(5, { headers: headersLike({ 'retry-after': '3600' }) }, { maxDelayMs: 10_000 })).toBe(10_000);
  });

  it('interprets retry-after as an HTTP date', () => {
    const err = { headers: headersLike({ 'retry-after': 'Thu, 01 Jan 2026 00:00:30 GMT' }) };
    expect(retryDelayFor(5, err)).toBe(30_000); // clamped to DEFAULT_MAX_DELAY_MS
    expect(retryDelayFor(5, err, { maxDelayMs: 60_000 })).toBe(30_000);
  });

  it('clamps an HTTP date in the past to 0', () => {
    const err = { headers: headersLike({ 'retry-after': 'Wed, 31 Dec 2025 23:59:00 GMT' }) };
    expect(retryDelayFor(5, err)).toBe(0);
  });

  it('ignores an unparseable retry-after and falls back to backoff', () => {
    const err = { headers: headersLike({ 'retry-after': 'whenever' }) };
    expect(retryDelayFor(1, err, { jitterFactor: 0 })).toBe(2000);
  });

  it('ignores a null retry-after-ms value', () => {
    const headers = { get: (name: string) => (name === 'retry-after-ms' ? null : undefined) };
    expect(retryDelayFor(1, { headers }, { jitterFactor: 0 })).toBe(2000);
  });

  it('supports plain-object headers (case-sensitive for camel-case keys)', () => {
    expect(retryDelayFor(1, { headers: { 'retry-after-ms': '1234' } })).toBe(1234);
    // Mixed-case key is neither an exact hit nor a lowercase hit -> ignored.
    expect(retryDelayFor(1, { headers: { 'Retry-After-Ms': '1234' } }, { jitterFactor: 0 })).toBe(2000);
  });

  it('ignores a non-object headers value', () => {
    expect(retryDelayFor(1, { headers: 'nope' }, { jitterFactor: 0 })).toBe(2000);
    expect(retryDelayFor(1, { headers: 42 }, { jitterFactor: 0 })).toBe(2000);
  });

  it('survives a headers.get that throws', () => {
    const err = {
      headers: {
        get() {
          throw new Error('boom');
        },
      },
    };
    expect(retryDelayFor(1, err, { jitterFactor: 0 })).toBe(2000);
  });

  it('falls back to backoff when the error carries no headers', () => {
    expect(retryDelayFor(1, new Error('fetch failed'), { jitterFactor: 0 })).toBe(2000);
    expect(retryDelayFor(1, undefined, { jitterFactor: 0 })).toBe(2000);
    expect(retryDelayFor(1, null, { jitterFactor: 0 })).toBe(2000);
    expect(retryDelayFor(1, 'rate limited', { jitterFactor: 0 })).toBe(2000);
  });

  it('returns the circuit breaker wait when the circuit is open (beats Retry-After)', () => {
    const key = 'test-delay-for:open';
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key);

    const err = { headers: headersLike({ 'retry-after-ms': '1000' }) };
    // Circuit window (60s) beats the provider hint (1s) but is still capped.
    expect(retryDelayFor(1, err, { circuitBreakerKey: key })).toBe(DEFAULT_MAX_DELAY_MS);
    expect(retryDelayFor(1, err, { circuitBreakerKey: key, maxDelayMs: 5000 })).toBe(5000);
    expect(retryDelayFor(1, err, { circuitBreakerKey: key, maxDelayMs: 120_000 })).toBe(
      DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS,
    );
  });

  it('uses backoff when the circuit is closed', () => {
    const key = 'test-delay-for:closed';
    expect(retryDelayFor(1, undefined, { circuitBreakerKey: key, jitterFactor: 0 })).toBe(2000);
    resetCircuitBreaker(key);
  });

  it('uses backoff when the open circuit window already elapsed', () => {
    const key = 'test-delay-for:open';
    for (let i = 0; i < DEFAULT_CIRCUIT_BREAKER_THRESHOLD; i++) recordCircuitBreakerFailure(key);
    vi.advanceTimersByTime(DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS);
    // checkCircuitBreaker inside retryDelayFor half-opens the circuit -> allowed.
    expect(retryDelayFor(1, undefined, { circuitBreakerKey: key, jitterFactor: 0 })).toBe(2000);
    expect(getCircuitBreaker(key).state).toBe('half-open');
  });
});

// ---------------------------------------------------------------------------
// Retryable error classification
// ---------------------------------------------------------------------------

describe('isRetryableLLMError', () => {
  it('never retries explicit aborts', () => {
    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    expect(isRetryableLLMError(abort)).toBe(false);
    // An abort with a retryable-looking message is still not retried.
    expect(isRetryableLLMError({ name: 'AbortError', message: 'rate limit exceeded', status: 429 })).toBe(false);
  });

  it('classifies retryable HTTP statuses', () => {
    for (const status of [408, 409, 429, 500, 502, 503, 504, 520, 524]) {
      expect(isRetryableLLMError({ status, message: `HTTP ${status}` })).toBe(true);
    }
  });

  it('does not classify 4xx client errors as retryable', () => {
    for (const status of [400, 401, 403, 404, 405, 409 + 100, 422, 501]) {
      expect(isRetryableLLMError({ status, message: `HTTP ${status}` })).toBe(false);
    }
  });

  it('lets the explicit status win over the message text', () => {
    expect(isRetryableLLMError({ status: 503, message: 'bad gateway' })).toBe(true);
    expect(isRetryableLLMError({ status: 400, message: 'gateway timeout, please retry' })).toBe(false);
  });

  it('lets quota/billing statuses win over a retryable status', () => {
    expect(isRetryableLLMError({ status: 429, message: 'You exceeded your current quota (insufficient_quota)' })).toBe(false);
    expect(isRetryableLLMError({ status: 500, message: 'Billing hard limit reached' })).toBe(false);
  });

  it('honours the x-should-retry header', () => {
    expect(isRetryableLLMError({ headers: { get: (n: string) => (n === 'x-should-retry' ? 'true' : undefined) }, message: 'weird' })).toBe(true);
    expect(isRetryableLLMError({ headers: { get: (n: string) => (n === 'x-should-retry' ? 'false' : undefined) }, message: 'fetch failed' })).toBe(false);
  });

  it('ignores unknown x-should-retry values', () => {
    const err = { headers: { get: (n: string) => (n === 'x-should-retry' ? 'maybe' : undefined) }, message: 'fetch failed' };
    expect(isRetryableLLMError(err)).toBe(true); // falls through to the message match
  });

  it('ignores x-should-retry when the status already decided', () => {
    const err = { status: 400, headers: { get: () => 'true' }, message: 'bad request' };
    expect(isRetryableLLMError(err)).toBe(false);
  });

  it('retries well-known network error codes', () => {
    for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENETUNREACH', 'ECONNABORTED', 'EAI_AGAIN']) {
      expect(isRetryableLLMError({ code, message: 'network hiccup' })).toBe(true);
      expect(isRetryableLLMError({ code: code.toLowerCase(), message: 'network hiccup' })).toBe(true);
    }
  });

  it('does not retry unrelated error codes', () => {
    expect(isRetryableLLMError({ code: 'ENOENT', message: 'no such file' })).toBe(false);
    expect(isRetryableLLMError({ code: 68, message: 'no such file' })).toBe(false);
  });

  it('matches transient provider/transport messages', () => {
    const messages = [
      'Rate limit reached',
      'Too Many Requests',
      'You hit a 429 rate limit',
      'Engine overloaded',
      'Server busy',
      'Currently experiencing high demand',
      'Temporarily unavailable',
      'Service unavailable',
      'Internal server error',
      'Bad gateway',
      'Gateway timeout',
      'Gateway timeout error',
      'Connection reset by peer',
      'Connection refused',
      'Connection closed',
      'Connection lost',
      'Connection aborted',
      'Connection dropped',
      'Network error',
      'Network failure',
      'Upstream error',
      'Upstream failed',
      'Upstream unavailable',
      'fetch failed',
      'socket hang up',
      'ECONNRESET',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'ENETUNREACH',
      'ECONNABORTED',
      'EAI_AGAIN',
      'Resource exhausted',
      'Stream closed unexpectedly',
      'Stream failed',
      'Stream interrupted',
      'The request timed out',
      'Request timed-out',
    ];
    for (const message of messages) {
      expect(isRetryableLLMError(new Error(message)), message).toBe(true);
    }
  });

  it('does not match messages that merely mention retry', () => {
    expect(isRetryableLLMError(new Error('Bad request: retries are not allowed'))).toBe(false);
    expect(isRetryableLLMError(new Error('Invalid API key'))).toBe(false);
    expect(isRetryableLLMError(new Error('model not found'))).toBe(false);
  });

  // Đã sửa: regex nhận diện mọi cách diễn đạt transient phổ biến
  // ("busy", "unavailable") — NON_RETRYABLE vẫn được kiểm tra TRƯỚC nên
  // quota/billing vẫn fail fast.
  it('classifies common "server is busy" phrasings as retryable', () => {
    expect(isRetryableLLMError(new Error('The server is busy, please try again later'))).toBe(true);
    expect(isRetryableLLMError(new Error('Service is unavailable'))).toBe(true);
    expect(isRetryableLLMError(new Error('server busy'))).toBe(true);
    expect(isRetryableLLMError(new Error('service unavailable'))).toBe(true);
  });

  it('fails fast on quota/billing style failures', () => {
    const messages = [
      'insufficient_quota',
      'insufficient quota',
      'quota exhausted',
      'You exceeded your quota',
      'out-of-budget',
      'out of budget',
      'Billing hard limit reached',
      'payment required',
      'insufficient balance',
      'credit exhausted',
      'credit insufficient',
      'monthly limit reached',
      'usage limit exceeded',
      'usage limit reached',
      'free-tier limit reached',
      'subscription usage limit reached',
    ];
    for (const message of messages) {
      expect(isRetryableLLMError(new Error(message)), message).toBe(false);
    }
  });

  it('reads .error as a fallback source of the message', () => {
    expect(isRetryableLLMError({ error: 'rate limit exceeded' })).toBe(true);
    expect(isRetryableLLMError({ error: 'insufficient quota' })).toBe(false);
  });

  it('accepts plain string errors', () => {
    expect(isRetryableLLMError('fetch failed')).toBe(true);
    expect(isRetryableLLMError('boom')).toBe(false);
  });

  it('returns false for missing/empty/unusable errors', () => {
    expect(isRetryableLLMError(undefined)).toBe(false);
    expect(isRetryableLLMError(null)).toBe(false);
    expect(isRetryableLLMError(false)).toBe(false);
    expect(isRetryableLLMError({})).toBe(false);
    expect(isRetryableLLMError(new Error(''))).toBe(false);
    // Arrays/objects stringify via String(), so their contents can leak into
    // the message match. Documenting the actual behaviour.
    expect(isRetryableLLMError(['rate limit'])).toBe(true); // String([...]) === 'rate limit'
    expect(isRetryableLLMError(['boom'])).toBe(false);
    // A bare numeric status is only retried when its literal text matches.
    expect(isRetryableLLMError(429)).toBe(true);
    expect(isRetryableLLMError(500)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Abortable sleep
// ---------------------------------------------------------------------------

describe('abortableSleep', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves after the requested delay', async () => {
    let done = false;
    const promise = abortableSleep(1000).then(() => {
      done = true;
    });
    expect(done).toBe(false);
    vi.advanceTimersByTime(999);
    expect(done).toBe(false);
    vi.advanceTimersByTime(1);
    await promise;
    expect(done).toBe(true);
  });

  it('treats a negative delay as 0', async () => {
    const promise = abortableSleep(-500);
    vi.advanceTimersByTime(0);
    await expect(promise).resolves.toBeUndefined();
  });

  it('resolves on the next tick when no signal is provided', async () => {
    const promise = abortableSleep(0);
    vi.advanceTimersByTime(0);
    await expect(promise).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with AbortError when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const promise = abortableSleep(1000, controller.signal);
    await expect(promise).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    expect(vi.getTimerCount()).toBe(0); // no timer was armed
  });

  it('rejects with AbortError when aborted mid-flight and clears the timer', async () => {
    const controller = new AbortController();
    const promise = abortableSleep(1000, controller.signal);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0); // pending timer cleared
    // Advancing time must not resurrect the callback.
    vi.advanceTimersByTime(5000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans up the abort listener once it resolves', async () => {
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const promise = abortableSleep(50, controller.signal);
    vi.advanceTimersByTime(50);
    await promise;
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    // Late aborts after resolution are harmless.
    controller.abort();
    await expect(abortableSleep(10, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

// ---------------------------------------------------------------------------
// Request ids + stream retry markers
// ---------------------------------------------------------------------------

describe('request ids and stream retry markers', () => {
  it('generates a correlatable request id', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const id = generateRequestId();
    expect(id).toMatch(/^req_1767225600000_[a-z0-9]{1,8}$/);
    vi.useRealTimers();
  });

  it('generates unique ids for repeated calls', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) ids.add(generateRequestId());
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id.startsWith('req_')).toBe(true);
      expect(id.split('_').length).toBeGreaterThanOrEqual(3);
    }
  });

  it('exposes the exhaustion marker as a shared constant', () => {
    expect(STREAM_RETRY_EXHAUSTED_MARKER).toBe('[STREAM_RETRY_EXHAUSTED]');
  });

  it('prefixes a message with the exhaustion marker', () => {
    expect(withStreamRetryExhaustedMarker('429 Too Many Requests')).toBe(
      '[STREAM_RETRY_EXHAUSTED] 429 Too Many Requests',
    );
  });

  it('detects exhausted messages', () => {
    expect(isStreamRetryExhaustedMessage(withStreamRetryExhaustedMarker('boom'))).toBe(true);
    expect(isStreamRetryExhaustedMessage(STREAM_RETRY_EXHAUSTED_MARKER)).toBe(true); // no trailing space
    expect(isStreamRetryExhaustedMessage('')).toBe(false);
    expect(isStreamRetryExhaustedMessage(undefined)).toBe(false);
    expect(isStreamRetryExhaustedMessage(null)).toBe(false);
    expect(isStreamRetryExhaustedMessage(' plain message')).toBe(false);
    expect(isStreamRetryExhaustedMessage('wrapped [STREAM_RETRY_EXHAUSTED] error')).toBe(false);
    expect(isStreamRetryExhaustedMessage('[stream_retry_exhausted] boom')).toBe(false);
    expect(isStreamRetryExhaustedMessage('  [STREAM_RETRY_EXHAUSTED] boom')).toBe(false);
  });

  it('strips the marker prefix only when present', () => {
    const original = 'upstream 503 after 5 attempts';
    expect(stripStreamRetryMarker(withStreamRetryExhaustedMarker(original))).toBe(original);
    expect(stripStreamRetryMarker(original)).toBe(original);
    expect(stripStreamRetryMarker(STREAM_RETRY_EXHAUSTED_MARKER)).toBe(STREAM_RETRY_EXHAUSTED_MARKER);
    expect(stripStreamRetryMarker(`${STREAM_RETRY_EXHAUSTED_MARKER} `)).toBe('');
    expect(stripStreamRetryMarker('')).toBe('');
  });

  it('round-trips marker -> strip for a batch of messages', () => {
    for (const message of ['a', '', 'multi\nline', '  leading spaces', '[STREAM_RETRY_EXHAUSTED] nested']) {
      expect(stripStreamRetryMarker(withStreamRetryExhaustedMarker(message))).toBe(message);
    }
  });
});

// ---------------------------------------------------------------------------
// Prometheus metrics
// ---------------------------------------------------------------------------

describe('PrometheusMetrics', () => {
  let prom: PrometheusMetrics;

  beforeEach(() => {
    prom = new PrometheusMetrics();
  });

  it('starts empty and renders an empty document', () => {
    expect(prom.toTextFormat()).toBe('\n');
  });

  it('increments counters and accumulates values', () => {
    prom.incCounter('agent_retry_attempts_total');
    prom.incCounter('agent_retry_attempts_total');
    prom.incCounter('agent_retry_attempts_total', {}, 3);
    expect(prom.toTextFormat()).toContain('agent_retry_attempts_total 5');
  });

  // Đã sửa: metricKey() bao gồm labels ⇒ mỗi label set là một series riêng.
  it('keeps label sets that share a metric name separate', () => {
    prom.incCounter('retries', { attempt: '1' });
    prom.incCounter('retries', { attempt: '2' });
    const text = prom.toTextFormat();
    expect(text).toContain('retries{attempt="1"} 1');
    expect(text).toContain('retries{attempt="2"} 1');
    expect(text.split('\n').filter((l) => l.startsWith('retries{'))).toHaveLength(2);
  });

  it('keeps gauges that share a metric name separate', () => {
    prom.setGauge('size', 1, { provider: 'a' });
    prom.setGauge('size', 5, { provider: 'b' });
    const text = prom.toTextFormat();
    expect(text).toContain('size{provider="a"} 1');
    expect(text).toContain('size{provider="b"} 5');
  });

  it('emits HELP and TYPE lines and keeps the first help text', () => {
    prom.incCounter('agent_retry_attempts_total', {}, 1, 'Total number of retry attempts');
    prom.incCounter('agent_retry_attempts_total', {}, 1, 'different help');
    const text = prom.toTextFormat();
    expect(text).toContain('# HELP agent_retry_attempts_total Total number of retry attempts');
    expect(text).toContain('# TYPE agent_retry_attempts_total counter');
    expect(text).not.toContain('different help');
  });

  it('sanitizes metric names', () => {
    prom.incCounter('my-weird.name with spaces');
    expect(prom.toTextFormat()).toContain('my_weird_name_with_spaces 1');
  });

  it('observes histograms with buckets, +Inf, sum and count', () => {
    prom.observeHistogram('latency_ms', 10, {}, 'latency', [10, 50, 100]);
    prom.observeHistogram('latency_ms', 60);
    prom.observeHistogram('latency_ms', 150);
    const text = prom.toTextFormat();
    // 10 <= 10; 60 and 150 fall in the 100 bucket and +Inf
    expect(text).toContain('latency_ms_bucket{le="10"} 1');
    expect(text).toContain('latency_ms_bucket{le="50"} 1');
    expect(text).toContain('latency_ms_bucket{le="100"} 2');
    expect(text).toContain('latency_ms_bucket{le="+Inf"} 3');
    expect(text).toContain('latency_ms_sum 220');
    expect(text).toContain('latency_ms_count 3');
    expect(text).toContain('# TYPE latency_ms histogram');
  });

  it('uses default latency buckets when none are provided', () => {
    prom.observeHistogram('latency_ms', 5);
    prom.observeHistogram('latency_ms', 30_000);
    const text = prom.toTextFormat();
    expect(text).toContain('latency_ms_bucket{le="10"} 1');
    expect(text).toContain('latency_ms_bucket{le="30000"} 2');
    expect(text).toContain('latency_ms_count 2');
  });

  it('keeps the bucket layout of the first observation', () => {
    prom.observeHistogram('latency_ms', 1, {}, '', [1, 10]);
    prom.observeHistogram('latency_ms', 5, {}, '', [1, 2, 5, 10]);
    const text = prom.toTextFormat();
    // The buckets passed with the second observation are ignored: 1 <= 1 and 5 <= 10.
    expect(text).toContain('latency_ms_bucket{le="1"} 1');
    expect(text).toContain('latency_ms_bucket{le="10"} 2');
    expect(text).not.toContain('latency_ms_bucket{le="5"}');
    expect(text).not.toContain('latency_ms_bucket{le="2"}');
    expect(text).toContain('latency_ms_sum 6');
  });

  it('defaults maxHistogramValues to 1000', () => {
    const prom = new PrometheusMetrics();
    expect((prom as any).maxHistogramValues).toBe(1000);
  });

  it('caps histogram series at maxValues via reservoir sampling', () => {
    const prom = new PrometheusMetrics(3);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    for (let i = 1; i <= 100; i++) {
      prom.observeHistogram('h', i);
    }
    const entry = Array.from((prom as any).histograms.entries()).find(([k]) => k === 'h')?.[1];
    expect(entry!.values.length).toBeLessThanOrEqual(3);
    expect(entry!.count).toBe(100);
    vi.restoreAllMocks();
  });

  it('keeps count correct after histogram cap', () => {
    const prom = new PrometheusMetrics(2);
    for (let i = 1; i <= 50; i++) {
      prom.observeHistogram('h', i);
    }
    expect(prom.toTextFormat()).toContain('h_count 50');
    expect((prom as any).histograms.get('h')!.values.length).toBeLessThanOrEqual(2);
  });

  it('sets and overwrites gauges', () => {
    prom.setGauge('agent_circuit_breaker_failures', 5);
    expect(prom.toTextFormat()).toContain('agent_circuit_breaker_failures 5');
    prom.setGauge('agent_circuit_breaker_failures', 0);
    expect(prom.toTextFormat()).toContain('agent_circuit_breaker_failures 0');
    expect(prom.toTextFormat()).toContain('# TYPE agent_circuit_breaker_failures gauge');
  });

  it('renders labels in the value line', () => {
    prom.setGauge('gauge', 1, { provider: 'openai' });
    expect(prom.toTextFormat()).toContain('gauge{provider="openai"} 1');
    prom.incCounter('counter', { a: '1', b: '2' });
    expect(prom.toTextFormat()).toContain('counter{a="1",b="2"} 1');
  });

  it('escapes quotes inside label values', () => {
    // Đã sửa: escape `"` thành `\"` để giữ text format hợp lệ.
    prom.setGauge('gauge', 1, { label: 'a"b' });
    expect(prom.toTextFormat()).toContain('gauge{label="a\\"b"} 1');
  });

  it('clears all metrics', () => {
    prom.incCounter('c');
    prom.observeHistogram('h', 1);
    prom.setGauge('g', 1);
    expect(prom.toTextFormat()).not.toBe('\n');
    prom.clear();
    expect(prom.toTextFormat()).toBe('\n');
  });
});

describe('createPrometheusRetryMetrics', () => {
  let prom: PrometheusMetrics;
  let metrics: ReturnType<typeof createPrometheusRetryMetrics>;

  beforeEach(() => {
    prom = new PrometheusMetrics();
    metrics = createPrometheusRetryMetrics(prom, { provider: 'openai' });
  });

  it('records retry starts with attempt and circuit breaker labels', () => {
    metrics.onRetryStart!({
      requestId: 'req_1',
      attempt: 2,
      maxAttempts: 5,
      delayMs: 2000,
      errorMessage: '429',
      circuitBreakerKey: 'openai:gpt-4',
    });
    const text = prom.toTextFormat();
    expect(text).toContain('agent_retry_attempts_total{provider="openai",attempt="2",circuit_breaker_key="openai:gpt-4"} 1');
    expect(text).toContain('agent_retry_delay_ms_count{provider="openai",attempt="2",circuit_breaker_key="openai:gpt-4"} 1');
    expect(text).toContain('agent_retry_delay_ms_sum{provider="openai",attempt="2",circuit_breaker_key="openai:gpt-4"} 2000');
    expect(text).toContain('Total number of retry attempts');
  });

  it('defaults the circuit breaker label to none', () => {
    metrics.onRetryStart!({ requestId: 'req_1', attempt: 1, maxAttempts: 5, delayMs: 10, errorMessage: 'x' });
    expect(prom.toTextFormat()).toContain('circuit_breaker_key="none"');
  });

  it('records successful retries', () => {
    metrics.onRetrySuccess!({ requestId: 'req_1', totalAttempts: 3, totalDelayMs: 6000 });
    const text = prom.toTextFormat();
    expect(text).toContain('agent_retry_success_total{provider="openai"} 1');
    expect(text).toContain('agent_retry_total_delay_ms_sum{provider="openai"} 6000');
    expect(text).toContain('agent_retry_total_attempts_sum{provider="openai"} 3');
    expect(text).toContain('agent_retry_total_attempts_count{provider="openai"} 1');
  });

  it('records exhausted retries and truncates the final error label', () => {
    metrics.onRetryExhausted!({
      requestId: 'req_1',
      totalAttempts: 5,
      totalDelayMs: 60_000,
      finalError: 'y'.repeat(250),
    });
    const text = prom.toTextFormat();
    const err = 'y'.repeat(100);
    expect(text).toContain('agent_retry_exhausted_total{provider="openai",final_error="' + err + '"} 1');
    expect(text).toContain('agent_retry_exhausted_total_delay_ms_sum{provider="openai",final_error="' + err + '"} 60000');
    expect(text).toContain('agent_retry_exhausted_total_attempts_sum{provider="openai",final_error="' + err + '"} 5');
  });

  it('records circuit breaker open/close with the failure gauge', () => {
    metrics.onCircuitOpen!({ circuitBreakerKey: 'openai:gpt-4', failureCount: 5 });
    metrics.onCircuitClose!({ circuitBreakerKey: 'openai:gpt-4' });
    const text = prom.toTextFormat();
    expect(text).toContain('agent_circuit_breaker_open_total{provider="openai",circuit_breaker_key="openai:gpt-4"} 1');
    expect(text).toContain('agent_circuit_breaker_close_total{provider="openai",circuit_breaker_key="openai:gpt-4"} 1');
    // The close gauge overwrites the open gauge (same label set).
    expect(text).toContain('agent_circuit_breaker_failures{provider="openai",circuit_breaker_key="openai:gpt-4"} 0');
  });

  it('keeps per-attempt series separate across multiple events', () => {
    metrics.onRetryStart!({ requestId: 'req_1', attempt: 1, maxAttempts: 5, delayMs: 100, errorMessage: 'x' });
    metrics.onRetryStart!({ requestId: 'req_1', attempt: 2, maxAttempts: 5, delayMs: 200, errorMessage: 'x' });
    // Đã sửa: mỗi attempt là một series riêng, không cộng dồn vào nhau.
    const text = prom.toTextFormat();
    expect(text).toContain('agent_retry_attempts_total{provider="openai",attempt="1",circuit_breaker_key="none"} 1');
    expect(text).toContain('agent_retry_attempts_total{provider="openai",attempt="2",circuit_breaker_key="none"} 1');
    expect(text).toContain('agent_retry_delay_ms_sum{provider="openai",attempt="1",circuit_breaker_key="none"} 100');
    expect(text).toContain('agent_retry_delay_ms_sum{provider="openai",attempt="2",circuit_breaker_key="none"} 200');
  });

  it('exposes a shared global metrics instance', () => {
    expect(globalRetryMetrics).toBeInstanceOf(PrometheusMetrics);
  });
});