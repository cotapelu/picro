// Retry policy for LLM calls (inspired by pi-mono's retry design, rewritten).
//
// Goals (from production incident: agent stopped silently on a provider 429):
//   1. Transient provider failures are retried automatically with growing delays.
//   2. Non-transient failures (quota/billing) fail fast and are reported.
//   3. Retries are abortable and surfaced via `auto_retry_start` events so the
//      UI can show "Retrying (k/N) …" instead of a silent stall.
//   4. Circuit breaker prevents hammering a down provider.
//   5. Jitter prevents thundering herd.
//   6. Request ID correlation for distributed tracing.
//
// Defaults: 5 retries, base delay 2s, delay = base * 2^n * (0.5 + random()), capped at 30s
// (2s, 4s, 8s, 16s, 30s). Tunable via AgentConfig.maxRetries / retryDelayMs.

/** 5 retries after the initial attempt; delays 2/4/8/16/30s. */
export const DEFAULT_MAX_RETRIES = 5;
export const DEFAULT_BASE_DELAY_MS = 2000;
export const DEFAULT_MAX_DELAY_MS = 30_000;

/** Circuit breaker defaults. */
export const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 5; // failures before opening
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
export function getCircuitBreaker(key: string, options?: CircuitBreakerOptions): CircuitBreakerState {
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
  const threshold = options?.threshold ?? DEFAULT_CIRCUIT_BREAKER_THRESHOLD;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS;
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

/** Exponential backoff with jitter: base * 2^attempt * (1 - jitterFactor + random() * 2 * jitterFactor), capped. attempt is 0-based. */
export function retryDelayMs(attempt0: number, opts?: RetryDelayOptions): number {
  const base = opts?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const cap = opts?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const jitterFactor = opts?.jitterFactor ?? 0.5;

  const exp = base * 2 ** Math.max(0, Math.floor(attempt0));
  const baseDelay = Number.isSafeInteger(exp) ? exp : Number.MAX_SAFE_INTEGER;
  const cappedDelay = Math.min(baseDelay, cap);

  // Apply jitter: random factor in [1 - jitterFactor, 1 + jitterFactor]
  const jitter = 1 - jitterFactor + Math.random() * 2 * jitterFactor;
  const finalDelay = Math.floor(cappedDelay * jitter);

  return Math.max(0, Math.min(finalDelay, cap));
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
    if (Number.isFinite(asSeconds)) return Math.min(Math.max(0, asSeconds * 1000), maxDelayMs);
    const asDate = Date.parse(fromHeader);
    if (!Number.isNaN(asDate)) return Math.min(Math.max(0, asDate - Date.now()), maxDelayMs);
  }
  return undefined;
}

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 520, 524]);

// Quota / billing / subscription limits: retrying never helps, fail fast.
const NON_RETRYABLE_MESSAGE =
  /insufficient[_ ]?quota|quota.*(exhaust|exceeded)|out[- ]of[- ]?budget|billing|payment required|insufficient balance|credit.*(exhaust|insufficient)|monthly.?limit|usage limit.*(exceed|reach)|free[- ]?tier.*limit|subscription.*usage.*limit/i;

// Transient transport/provider conditions: worth retrying.
const RETRYABLE_MESSAGE =
  /rate.?limit|too many requests|\b429\b|overloaded|server[_ ]?busy|currently experiencing high demand|temporarily unavailable|service unavailable|server.?error|internal.?error|bad gateway|gateway.?(timeout|error)|connection.?(reset|refused|closed|lost|aborted|dropped)|network.?(error|failure)|upstream.*(error|failed|unavailable)|fetch failed|socket hang up|econnreset|econnrefused|etimedout|enetunreach|econnaborted|eai_again|resource[_ ]?exhausted|stream (closed|failed|interrupted)|timed.?out/i;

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

  // Check circuit breaker first
  if (opts?.circuitBreakerKey) {
    const cbResult = checkCircuitBreaker(opts.circuitBreakerKey, opts.circuitBreakerOptions);
    if (!cbResult.allowed && cbResult.retryAfterMs !== undefined) {
      return Math.min(cbResult.retryAfterMs, cap);
    }
  }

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
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Metrics callback type for retry events.
 * Implement to push to Prometheus, DataDog, etc.
 */
export interface RetryMetrics {
  /** Called when a retry attempt starts. */
  onRetryStart?: (data: {
    requestId: string;
    attempt: number;
    maxAttempts: number;
    delayMs: number;
    errorMessage: string;
    circuitBreakerKey?: string;
  }) => void;

  /** Called when a retry succeeds. */
  onRetrySuccess?: (data: {
    requestId: string;
    totalAttempts: number;
    totalDelayMs: number;
  }) => void;

  /** Called when retries exhausted. */
  onRetryExhausted?: (data: {
    requestId: string;
    totalAttempts: number;
    totalDelayMs: number;
    finalError: string;
  }) => void;

  /** Called when circuit breaker opens. */
  onCircuitOpen?: (data: {
    circuitBreakerKey: string;
    failureCount: number;
  }) => void;

  /** Called when circuit breaker closes. */
  onCircuitClose?: (data: {
    circuitBreakerKey: string;
  }) => void;
}

/** No-op metrics by default. */
export const noopRetryMetrics: RetryMetrics = {};

/**
 * Execute a function with retry policy, circuit breaker, and metrics.
 * This is the high-level API combining all retry features.
 */
export async function executeWithRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    jitterFactor?: number;
    circuitBreakerKey?: string;
    circuitBreakerOptions?: CircuitBreakerOptions;
    requestId?: string;
    metrics?: RetryMetrics;
    signal?: AbortSignal;
    isRetryable?: (err: unknown) => boolean;
  } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const jitterFactor = options.jitterFactor ?? 0.5;
  const circuitBreakerKey = options.circuitBreakerKey;
  const circuitBreakerOptions = options.circuitBreakerOptions;
  const requestId = options.requestId ?? generateRequestId();
  const metrics = options.metrics ?? noopRetryMetrics;
  const signal = options.signal;
  const isRetryable = options.isRetryable ?? isRetryableLLMError;

  let lastError: Error | unknown;
  let totalDelayMs = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }

    // Check circuit breaker before each attempt (except first)
    if (attempt > 0 && circuitBreakerKey) {
      const cbResult = checkCircuitBreaker(circuitBreakerKey, circuitBreakerOptions);
      if (!cbResult.allowed) {
        const waitMs = cbResult.retryAfterMs ?? maxDelayMs;
        metrics.onRetryStart?.({
          requestId,
          attempt,
          maxAttempts: maxRetries,
          delayMs: waitMs,
          errorMessage: `Circuit breaker open: ${cbResult.reason}`,
          circuitBreakerKey,
        });
        await abortableSleep(waitMs, signal);
        continue;
      }
    }

    try {
      const result = await fn(attempt);
      if (attempt > 0) {
        metrics.onRetrySuccess?.({ requestId, totalAttempts: attempt + 1, totalDelayMs });
      }
      if (circuitBreakerKey) {
        recordCircuitBreakerSuccess(circuitBreakerKey, circuitBreakerOptions);
      }
      return result;
    } catch (err: any) {
      lastError = err;

      // Convert AbortError to standard abort
      if (err?.name === 'AbortError') {
        const e = new Error('Aborted');
        e.name = 'AbortError';
        throw e;
      }

      if (attempt === maxRetries) break;
      if (!isRetryable(err)) break;
      if (signal?.aborted) {
        const e = new Error('Aborted');
        e.name = 'AbortError';
        throw e;
      }

      // Record failure for circuit breaker
      if (circuitBreakerKey) {
        recordCircuitBreakerFailure(circuitBreakerKey, circuitBreakerOptions);
      }

      const delay = retryDelayFor(attempt + 1, err, {
        baseDelayMs,
        maxDelayMs,
        jitterFactor,
        circuitBreakerKey,
        circuitBreakerOptions,
      });
      totalDelayMs += delay;

      metrics.onRetryStart?.({
        requestId,
        attempt: attempt + 1,
        maxAttempts: maxRetries,
        delayMs: delay,
        errorMessage: String(err?.message ?? err),
        circuitBreakerKey,
      });

      await abortableSleep(delay, signal);
    }
  }

  metrics.onRetryExhausted?.({
    requestId,
    totalAttempts: maxRetries + 1,
    totalDelayMs,
    finalError: lastError instanceof Error ? lastError.message : String(lastError),
  });

  throw lastError;
}

// ============================================================================
// Prometheus Metrics
// ============================================================================

/**
 * Simple Prometheus-compatible metrics collector.
 * Provides counters, histograms, and gauges with text format export.
 */
export class PrometheusMetrics {
  private counters: Map<string, { value: number; labels: Record<string, string>; help: string }> = new Map();
  private histograms: Map<string, { values: number[]; labels: Record<string, string>; help: string; buckets: number[] }> = new Map();
  private gauges: Map<string, { value: number; labels: Record<string, string>; help: string }> = new Map();

  /** Default histogram buckets for latency (ms) */
  private static readonly DEFAULT_BUCKETS = [10, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000];

  /** Increment a counter */
  incCounter(name: string, labels: Record<string, string> = {}, value = 1, help = ''): void {
    const key = this.metricKey(name, labels);
    const existing = this.counters.get(key);
    if (existing) {
      existing.value += value;
    } else {
      this.counters.set(key, { value, labels: { ...labels }, help });
    }
  }

  /** Observe a histogram value */
  observeHistogram(name: string, value: number, labels: Record<string, string> = {}, help = '', buckets = PrometheusMetrics.DEFAULT_BUCKETS): void {
    const key = this.metricKey(name, labels);
    const existing = this.histograms.get(key);
    if (existing) {
      existing.values.push(value);
    } else {
      this.histograms.set(key, { values: [value], labels: { ...labels }, help, buckets });
    }
  }

  /** Set a gauge value */
  setGauge(name: string, value: number, labels: Record<string, string> = {}, help = ''): void {
    const key = this.metricKey(name, labels);
    this.gauges.set(key, { value, labels: { ...labels }, help });
  }

  /** Get all metrics in Prometheus text format */
  toTextFormat(): string {
    const lines: string[] = [];

    // Counters
    for (const [key, { value, labels, help }] of this.counters) {
      if (help) lines.push(`# HELP ${key} ${help}`);
      lines.push(`# TYPE ${key} counter`);
      lines.push(`${this.formatMetricLine(key, labels)} ${value}`);
    }

    // Histograms
    for (const [key, { values, labels, help, buckets }] of this.histograms) {
      if (help) lines.push(`# HELP ${key} ${help}`);
      lines.push(`# TYPE ${key} histogram`);

      const bucketCounts = new Map<number, number>();
      for (const bucket of buckets) {
        bucketCounts.set(bucket, 0);
      }
      for (const v of values) {
        for (const bucket of buckets) {
          if (v <= bucket) {
            bucketCounts.set(bucket, (bucketCounts.get(bucket) ?? 0) + 1);
          }
        }
      }
      for (const [bucket, count] of bucketCounts) {
        const bucketLabels = { ...labels, le: bucket.toString() };
        lines.push(`${this.formatMetricLine(key + '_bucket', bucketLabels)} ${count}`);
      }
      lines.push(`${this.formatMetricLine(key + '_bucket', { ...labels, le: '+Inf' })} ${values.length}`);
      lines.push(`${this.formatMetricLine(key + '_sum', labels)} ${values.reduce((a, b) => a + b, 0)}`);
      lines.push(`${this.formatMetricLine(key + '_count', labels)} ${values.length}`);
    }

    // Gauges
    for (const [key, { value, labels, help }] of this.gauges) {
      if (help) lines.push(`# HELP ${key} ${help}`);
      lines.push(`# TYPE ${key} gauge`);
      lines.push(`${this.formatMetricLine(key, labels)} ${value}`);
    }

    return lines.join('\n') + '\n';
  }

  private metricKey(name: string, labels: Record<string, string>): string {
    // Sanitize name for Prometheus
    return name.replace(/[^a-zA-Z0-9_:]/g, '_');
  }

  private formatMetricLine(name: string, labels: Record<string, string>): string {
    const labelStr = Object.entries(labels)
      .map(([k, v]) => `${k}="${v.replace(/"/g, '\"')}"`)
      .join(',');
    return labelStr ? `${name}{${labelStr}}` : name;
  }

  /** Clear all metrics */
  clear(): void {
    this.counters.clear();
    this.histograms.clear();
    this.gauges.clear();
  }
}

/**
 * Create RetryMetrics that record to PrometheusMetrics.
 * Use this to integrate retry metrics with your Prometheus exporter.
 */
export function createPrometheusRetryMetrics(prom: PrometheusMetrics, defaultLabels: Record<string, string> = {}): RetryMetrics {
  return {
    onRetryStart: (data) => {
      const labels = { ...defaultLabels, attempt: data.attempt.toString(), circuit_breaker_key: data.circuitBreakerKey ?? 'none' };
      prom.incCounter('agent_retry_attempts_total', labels, 1, 'Total number of retry attempts');
      prom.observeHistogram('agent_retry_delay_ms', data.delayMs, labels, 'Delay before retry attempt in milliseconds');
    },
    onRetrySuccess: (data) => {
      const labels = { ...defaultLabels };
      prom.incCounter('agent_retry_success_total', labels, 1, 'Total number of successful retries');
      prom.observeHistogram('agent_retry_total_delay_ms', data.totalDelayMs, labels, 'Total delay for successful retry in milliseconds');
      prom.observeHistogram('agent_retry_total_attempts', data.totalAttempts, labels, 'Total attempts for successful retry');
    },
    onRetryExhausted: (data) => {
      const labels = { ...defaultLabels, final_error: data.finalError.slice(0, 100) };
      prom.incCounter('agent_retry_exhausted_total', labels, 1, 'Total number of exhausted retries');
      prom.observeHistogram('agent_retry_exhausted_total_delay_ms', data.totalDelayMs, labels, 'Total delay before retry exhaustion in milliseconds');
      prom.observeHistogram('agent_retry_exhausted_total_attempts', data.totalAttempts, labels, 'Total attempts before retry exhaustion');
    },
    onCircuitOpen: (data) => {
      const labels = { ...defaultLabels, circuit_breaker_key: data.circuitBreakerKey };
      prom.incCounter('agent_circuit_breaker_open_total', labels, 1, 'Total number of circuit breaker openings');
      prom.setGauge('agent_circuit_breaker_failures', data.failureCount, labels, 'Current failure count for circuit breaker');
    },
    onCircuitClose: (data) => {
      const labels = { ...defaultLabels, circuit_breaker_key: data.circuitBreakerKey };
      prom.incCounter('agent_circuit_breaker_close_total', labels, 1, 'Total number of circuit breaker closings');
      prom.setGauge('agent_circuit_breaker_failures', 0, labels, 'Current failure count for circuit breaker');
    },
  };
}

/**
 * Global Prometheus metrics instance for retry system.
 * Import and use to expose /metrics endpoint.
 */
export const globalRetryMetrics = new PrometheusMetrics();

/**
 * Default retry metrics with global labels.
 * Call createPrometheusRetryMetrics(globalRetryMetrics, { service: 'picro' }) to get instrumented metrics.
 */
export const defaultPrometheusRetryMetrics = createPrometheusRetryMetrics(globalRetryMetrics);

/**
 * Metric names for reference (for dashboard/alerting).
 */
export const RETRY_METRIC_NAMES = {
  RETRY_ATTEMPTS_TOTAL: 'agent_retry_attempts_total',
  RETRY_DELAY_MS: 'agent_retry_delay_ms',
  RETRY_SUCCESS_TOTAL: 'agent_retry_success_total',
  RETRY_TOTAL_DELAY_MS: 'agent_retry_total_delay_ms',
  RETRY_TOTAL_ATTEMPTS: 'agent_retry_total_attempts',
  RETRY_EXHAUSTED_TOTAL: 'agent_retry_exhausted_total',
  RETRY_EXHAUSTED_TOTAL_DELAY_MS: 'agent_retry_exhausted_total_delay_ms',
  RETRY_EXHAUSTED_TOTAL_ATTEMPTS: 'agent_retry_exhausted_total_attempts',
  CIRCUIT_BREAKER_OPEN_TOTAL: 'agent_circuit_breaker_open_total',
  CIRCUIT_BREAKER_CLOSE_TOTAL: 'agent_circuit_breaker_close_total',
  CIRCUIT_BREAKER_FAILURES: 'agent_circuit_breaker_failures',
} as const;