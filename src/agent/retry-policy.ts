const RANDOM_STRING_RADIX = 36;
const MS_PER_SECOND = 1000;
// Retry policy for LLM calls (inspired by pi-mono's retry design, rewritten).
//
// Goals (from production incident: agent stopped silently on a provider 429):
//   1. Transient provider failures are retried automatically with growing delays.
//   2. Non-transient failures (quota/billing) fail fast and are reported.
//   3. Retries are abortable and surfaced via `auto_retry_start` events so the
//      UI can show "Retrying (k/N) …" instead of a silent stall.
//   4. Circuit breaker prevents hammering a down provider.
//   5. Deterministic delays — user can predict wait times.
//   6. Request ID correlation for distributed tracing.
//
// Defaults: 6 retries, fixed backoff sequence: 2s, 5s, 10s, 20s, 40s(capped at 30s).
// Tunable via AgentConfig.maxRetries / retryDelayMs.

/**
 * Agent/LLM-level retry budget per call (stream pre-first-token retry in the
 * agent loop). NOT the session-resume budget — see session/defaults.ts
 * (DEFAULT_MAX_RETRIES = 3), and tool-level toolMaxRetries (default 1).
 * 6 attempts with delays 2/4/8/16/30s, tuned for provider 429 storms.
 */
/* eslint-disable complexity */
export const DEFAULT_MAX_RETRIES = 6;
export const DEFAULT_BASE_DELAY_MS = 2000;
export const DEFAULT_MAX_DELAY_MS = 30_000;

/** Circuit breaker defaults. */
export const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 6; // failures before opening
export const DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS = 60_000; // 60s before half-open
export const DEFAULT_CIRCUIT_BREAKER_HALF_OPEN_MAX = 3; // test requests in half-open

export interface RetryDelayOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Jitter factor (0-1). Default 0.5 = ±50% of calculated delay. */
  jitterFactor?: number;
}

export interface CircuitBreakerState {
  failures: number;
  successes: number;
  state: 'closed' | 'open' | 'half-open';
  lastFailureTime: number;
  nextAttemptTime: number;
}

export interface CircuitBreakerOptions {
  threshold?: number; // failures before opening
  timeoutMs?: number; // time before half-open
  halfOpenMax?: number; // max test requests in half-open
}

/** Global circuit breaker registry per provider/endpoint. */
const circuitBreakers = new Map<string, CircuitBreakerState>();

/**
 * Get or create circuit breaker for a key (e.g., provider+model).
 * Thread-safe for single-threaded JS event loop.
 */
export function getCircuitBreaker(key: string, _options?: CircuitBreakerOptions): CircuitBreakerState {
  let cb = circuitBreakers.get(key);
  if (!cb) {
    cb = {
      failures: 0,
      successes: 0,
      state: 'closed',
      lastFailureTime: 0,
      nextAttemptTime: 0,
    };
    circuitBreakers.set(key, cb);
  }
  return cb;
}

/**
 * Check if circuit breaker allows a request.
 * Returns { allowed: boolean, reason?: string, retryAfterMs?: number }
 */
export function checkCircuitBreaker(
  key: string,
  options?: CircuitBreakerOptions,
): { allowed: boolean; reason?: string; retryAfterMs?: number } {
  const cb = getCircuitBreaker(key, options);
  const now = Date.now();
  const halfOpenMax = options?.halfOpenMax ?? DEFAULT_CIRCUIT_BREAKER_HALF_OPEN_MAX;

  switch (cb.state) {
    case 'closed':
      return { allowed: true };

    case 'open':
      if (now >= cb.nextAttemptTime) {
        // Transition to half-open
        cb.state = 'half-open';
        cb.successes = 0;
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: 'circuit_breaker_open',
        retryAfterMs: cb.nextAttemptTime - now,
      };

    case 'half-open':
      if (cb.successes >= halfOpenMax) {
        // Enough successes, close the circuit
        cb.state = 'closed';
        cb.failures = 0;
        return { allowed: true };
      }
      return { allowed: true };

    default:
      return { allowed: true };
  }
}

/**
 * Record a failure for circuit breaker.
 */
export function recordCircuitBreakerFailure(
  key: string,
  options?: CircuitBreakerOptions,
): void {
  const cb = getCircuitBreaker(key, options);
  const threshold = options?.threshold ?? DEFAULT_CIRCUIT_BREAKER_THRESHOLD;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS;

  cb.failures++;
  cb.lastFailureTime = Date.now();

  if (cb.state === 'half-open') {
    // Any failure in half-open reopens the circuit
    cb.state = 'open';
    cb.nextAttemptTime = Date.now() + timeoutMs;
  } else if (cb.state === 'closed' && cb.failures >= threshold) {
    // Open the circuit
    cb.state = 'open';
    cb.nextAttemptTime = Date.now() + timeoutMs;
  }
}

/**
 * Record a success for circuit breaker.
 */
export function recordCircuitBreakerSuccess(key: string, options?: CircuitBreakerOptions): void {
  const cb = getCircuitBreaker(key, options);
  const halfOpenMax = options?.halfOpenMax ?? DEFAULT_CIRCUIT_BREAKER_HALF_OPEN_MAX;

  if (cb.state === 'half-open') {
    cb.successes++;
    if (cb.successes >= halfOpenMax) {
      cb.state = 'closed';
      cb.failures = 0;
    }
  } else if (cb.state === 'closed') {
    // Decay failures on success
    cb.failures = Math.max(0, cb.failures - 1);
  }
}

/**
 * Reset circuit breaker for a key (e.g., on config change).
 */
export function resetCircuitBreaker(key: string): void {
  circuitBreakers.delete(key);
}

/**
 * Fixed backoff sequence for LLM stream retries: 2s, 5s, 10s, 20s, 40s(capped).
 * attempt0 is 0-based (0 = first retry).
 * No jitter — delays are deterministic so the user can predict wait times.
 */
export function retryDelayMs(attempt0: number, opts?: RetryDelayOptions): number {
  const base = opts?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const cap = opts?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;

  // Zero base delay means no waiting at all.
  if (base <= 0) return 0;

  let delay: number;
  if (attempt0 <= 0) {
    delay = base; // 1× base (2s default)
  } else if (attempt0 === 1) {
    delay = base * SECOND_ATTEMPT_FACTOR; // 2.5× base (5s default)
  } else {
    // 5×, 10×, 20× … doubling from 5× onward
    delay = base * 5 * Math.pow(2, attempt0 - 2);
  }

  return Math.max(0, Math.min(delay, cap));
}

/**
 * Parse Retry-After / retry-after-ms headers off an unknown error object
 * (OpenAI SDK errors carry `.headers`). Returns delay in ms or undefined.
 */
function retryAfterMs(err: unknown, maxDelayMs: number): number | undefined {
  const headers = (err as any)?.headers;
  if (!headers) return undefined;
  const get = (name: string): string | undefined => {
    try {
      if (typeof headers.get === "function") return headers.get(name) ?? undefined;
      if (typeof headers === "object") return headers[name] ?? headers[name.toLowerCase()] ?? undefined;
    } catch {
      /* ignore */
    }
    return undefined;
  };
  const fromMs = get("retry-after-ms");
  if (fromMs) {
    const v = Number.parseFloat(fromMs);
    if (Number.isFinite(v)) return Math.min(Math.max(0, v), maxDelayMs);
  }
  const fromHeader = get("retry-after");
  if (fromHeader) {
    const asSeconds = Number.parseFloat(fromHeader);
    if (Number.isFinite(asSeconds)) return Math.min(Math.max(0, asSeconds * MS_PER_SECOND), maxDelayMs);
    const asDate = Date.parse(fromHeader);
    if (!Number.isNaN(asDate)) return Math.min(Math.max(0, asDate - Date.now()), maxDelayMs);
  }
  return undefined;
}

/** Độ dài prefix bỏ qua khi sinh random id (radix 36). */
const RADIX_36_PREFIX_LEN = 2;
const RANDOM_ID_LEN = 10;

/** Các bucket đo latency (ms). */
const SECOND_ATTEMPT_FACTOR = 2.5;
/** Mã HTTP cần retry. */
const HTTP_TIMEOUT = 408;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_INTERNAL_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_GATEWAY_TIMEOUT = 504;
const HTTP_CLOUDFLARE_TIMEOUT = 520;
const HTTP_CLOUDFLARE_TIMEOUT_ALT = 524;

const RETRYABLE_STATUS = new Set([
  HTTP_TIMEOUT,
  HTTP_CONFLICT,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_INTERNAL_ERROR,
  HTTP_BAD_GATEWAY,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_GATEWAY_TIMEOUT,
  HTTP_CLOUDFLARE_TIMEOUT,
  HTTP_CLOUDFLARE_TIMEOUT_ALT,
]);

// Quota / billing / subscription limits: retrying never helps, fail fast.
const NON_RETRYABLE_MESSAGE =
  /insufficient[_ ]?quota|quota.*(exhaust|exceeded)|out[- ]of[- ]?budget|billing|payment required|insufficient balance|credit.*(exhaust|insufficient)|monthly.?limit|usage limit.*(exceed|reach)|free[- ]?tier.*limit|subscription.*usage.*limit/i;

// Transient transport/provider conditions: worth retrying.
// Lưu ý: dùng từ khoá rộng ("busy", "unavailable") vì NON_RETRYABLE được kiểm
// tra TRƯỚC — quota/billing vẫn fail fast; còn thông báo transient dài kiểu
// "The server is busy, please try again later" phải được retry.
const RETRYABLE_MESSAGE =
  /rate.?limit|too many requests|\b429\b|overloaded|busy|high demand|unavailable|service.?unavailable|server.?error|internal.?error|bad gateway|gateway.?(timeout|error)|connection.?(reset|refused|closed|lost|aborted|dropped)|network.?(error|failure)|upstream.*(error|failed|unavailable)|fetch failed|socket hang up|econnreset|econnrefused|etimedout|enetunreach|econnaborted|eai_again|resource[_ ]?exhausted|stream (closed|failed|interrupted)|timed.?out/i;

function errorMessage(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err;
  return String((err as any)?.message ?? (err as any)?.error ?? err);
}

/**
 * True if this error looks like a transient provider/transport failure that is
 * worth retrying. Quota/billing failures and 4xx client errors are not.
 */
export function isRetryableLLMError(err: unknown): boolean {
  // Explicit aborts are never retried.
  const name = String((err as any)?.name ?? "");
  if (name === "AbortError") return false;

  const msg = errorMessage(err);
  if (NON_RETRYABLE_MESSAGE.test(msg)) return false;

  // Explicit HTTP status when present (OpenAI SDK APIError carries .status).
  const status = (err as any)?.status;
  if (typeof status === "number") return RETRYABLE_STATUS.has(status);

  // Explicit x-should-retry header if the provider sent one.
  const shouldRetry = (err as any)?.headers?.get?.("x-should-retry");
  if (shouldRetry === "true") return true;
  if (shouldRetry === "false") return false;

  const code = String((err as any)?.code ?? "").toUpperCase();
  if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENETUNREACH|ECONNABORTED|EAI_AGAIN)$/.test(code)) {
    return true;
  }
  return RETRYABLE_MESSAGE.test(msg);
}

/** Delay before the given (1-based) retry attempt, honoring Retry-After and circuit breaker. */
export function retryDelayFor(
  attempt: number,
  err: unknown,
  opts?: RetryDelayOptions & { circuitBreakerKey?: string; circuitBreakerOptions?: CircuitBreakerOptions },
): number {
  const cap = opts?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;

  // NOTE: circuit breaker state is reported via checkCircuitBreaker() callers.
  // We deliberately do NOT sleep on circuit breaker retryAfterMs here — the
  // decision to wait or retry is left to the caller / user.

  const fromHeader = retryAfterMs(err, cap);
  if (fromHeader !== undefined) return fromHeader;

  return retryDelayMs(attempt - 1, opts);
}

/** Abortable sleep; rejects with AbortError if the signal fires. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const e = new Error("Aborted");
      e.name = "AbortError";
      reject(e);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      const e = new Error("Aborted");
      e.name = "AbortError";
      reject(e);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Generate a correlation ID for request tracing.
 * Format: req_<timestamp>_<random>
 */
export function generateRequestId(): string {
  return `req_${Date.now()}_${Math.random().toString(RANDOM_STRING_RADIX).slice(RADIX_36_PREFIX_LEN, RANDOM_ID_LEN)}`;
}

/**
 * Marker prefix embedded in the final (exhausted) stream-level retry error.
 * The session layer checks it to avoid a redundant session-level retry of a
 * turn that already burned its stream-level retry budget.
 *
 * NOTE: historical magic string — kept as a shared constant so the producer
 * (agent-loop) and consumer (agent-session) cannot drift apart.
 */
export const STREAM_RETRY_EXHAUSTED_MARKER = '[STREAM_RETRY_EXHAUSTED]';

export function withStreamRetryExhaustedMarker(message: string): string {
  return `${STREAM_RETRY_EXHAUSTED_MARKER} ${message}`;
}

export function isStreamRetryExhaustedMessage(message?: string | null): boolean {
  return !!message && message.startsWith(STREAM_RETRY_EXHAUSTED_MARKER);
}

export function stripStreamRetryMarker(message: string): string {
  const prefix = `${STREAM_RETRY_EXHAUSTED_MARKER} `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

/**
 * Metrics callback type for retry events.
 * Implement to push to Prometheus, DataDog, etc.
 */

// Re-export: public API metrics (consumers import từ retry-policy.js).
export {
  noopRetryMetrics,
  PrometheusMetrics,
  createPrometheusRetryMetrics,
  globalRetryMetrics,
} from "./retry-metrics.js";
export type { RetryMetrics } from "./retry-metrics.js";
