// retry-metrics - Prometheus retry metrics (tách từ retry-policy.ts —
// Iteration 110, file-level max-lines). Re-export qua retry-policy.js giữ contract.

const LATENCY_10MS = 10;
const LATENCY_50MS = 50;
const LATENCY_100MS = 100;
const LATENCY_200MS = 200;
const LATENCY_500MS = 500;
const LATENCY_1S = 1000;
const DEFAULT_MAX_HISTOGRAM_VALUES = 1000;
const LATENCY_2S = 2000;
const LATENCY_5S = 5000;
const LATENCY_10S = 10000;
const LATENCY_30S = 30000;
const LATENCY_60S = 60000;

/** Hệ số nhân delay cho lần thử thứ hai. */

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

// ============================================================================
// Prometheus Metrics
// ============================================================================

/**
 * Simple Prometheus-compatible metrics collector.
 * Provides counters, histograms, and gauges with text format export.
 */
type HistogramEntry = {
  name: string;
  values: number[];
  labels: Record<string, string>;
  help: string;
  buckets: number[];
  maxValues: number;
  count: number;
};

export class PrometheusMetrics {
  private counters: Map<string, { name: string; value: number; labels: Record<string, string>; help: string }> = new Map();
  private histograms: Map<string, HistogramEntry> = new Map();
  private gauges: Map<string, { name: string; value: number; labels: Record<string, string>; help: string }> = new Map();

  /** Default histogram buckets for latency (ms) */
  private static readonly DEFAULT_BUCKETS = [
    LATENCY_10MS,
    LATENCY_50MS,
    LATENCY_100MS,
    LATENCY_200MS,
    LATENCY_500MS,
    LATENCY_1S,
    LATENCY_2S,
    LATENCY_5S,
    LATENCY_10S,
    LATENCY_30S,
    LATENCY_60S,
  ];

  /** Max samples per histogram series (reservoir cap to bound memory). */
  private readonly maxHistogramValues: number;

  constructor(maxHistogramValues = DEFAULT_MAX_HISTOGRAM_VALUES) {
    this.maxHistogramValues = maxHistogramValues;
  }

  /** Increment a counter */
  incCounter(name: string, labels: Record<string, string> = {}, value = 1, help = ''): void {
    const key = this.metricKey(name, labels);
    const existing = this.counters.get(key);
    if (existing) {
      existing.value += value;
    } else {
      this.counters.set(key, { name, value, labels: { ...labels }, help });
    }
  }

  /** Observe a histogram value */
  observeHistogram(name: string, value: number, labels: Record<string, string> = {}, help = '', buckets = PrometheusMetrics.DEFAULT_BUCKETS): void {
    const key = this.metricKey(name, labels);
    const existing = this.histograms.get(key);
    if (existing) {
      this.observeHistogramReservoir(existing, value);
    } else {
      this.histograms.set(key, { name, values: [value], labels: { ...labels }, help, buckets, maxValues: this.maxHistogramValues, count: 1 });
    }
  }

  private observeHistogramReservoir(entry: HistogramEntry, value: number): void {
    entry.count += 1;
    const n = entry.count;
    const { values, maxValues } = entry;
    if (values.length < maxValues) {
      values.push(value);
      return;
    }
    // Reservoir sampling (Algorithm R): keep each value with prob maxValues/n,
    // replacing a uniformly chosen existing sample.
    const j = Math.floor(Math.random() * n);
    if (j < maxValues) {
      values[j] = value;
    }
  }

  /** Set a gauge value */
  setGauge(name: string, value: number, labels: Record<string, string> = {}, help = ''): void {
    const key = this.metricKey(name, labels);
    this.gauges.set(key, { name, value, labels: { ...labels }, help });
  }

  /** Get all metrics in Prometheus text format */
  toTextFormat(): string {
    const lines: string[] = [];

    // Counters
    for (const { name, value, labels, help } of this.counters.values()) {
      const line = this.formatMetricLine(name, labels);
      if (help) lines.push(`# HELP ${line} ${help}`);
      lines.push(`# TYPE ${line} counter`);
      lines.push(`${line} ${value}`);
    }

    // Histograms
    for (const { name, values, labels, help, buckets, count } of this.histograms.values()) {
      const line = this.formatMetricLine(name, labels);
      if (help) lines.push(`# HELP ${line} ${help}`);
      lines.push(`# TYPE ${line} histogram`);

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
        lines.push(`${this.formatMetricLine(`${name}_bucket`, bucketLabels)} ${count}`);
      }
      lines.push(`${this.formatMetricLine(`${name}_bucket`, { ...labels, le: '+Inf' })} ${count}`);
      lines.push(`${this.formatMetricLine(`${name}_sum`, labels)} ${values.reduce((a, b) => a + b, 0)}`);
      lines.push(`${this.formatMetricLine(`${name}_count`, labels)} ${count}`);
    }

    // Gauges
    for (const { name, value, labels, help } of this.gauges.values()) {
      const line = this.formatMetricLine(name, labels);
      if (help) lines.push(`# HELP ${line} ${help}`);
      lines.push(`# TYPE ${line} gauge`);
      lines.push(`${line} ${value}`);
    }

    return `${lines.join('\n')}\n`;
  }

  /**
   * Key nội bộ cho Map — PHẢI bao gồm labels, nếu không các series cùng tên
   * metric nhưng khác labels bị gộp vào một entry (bug cũ: chỉ dùng name).
   */
  private metricKey(name: string, labels: Record<string, string>): string {
    const base = name.replace(/[^a-zA-Z0-9_:]/g, '_');
    const labelPart = Object.entries(labels)
      .map(([k, v]) => `${k.replace(/[^a-zA-Z0-9_]/g, '_')}="${v.replace(/"/g, '\\"')}"`)
      .join(',');
    return labelPart ? `${base}{${labelPart}}` : base;
  }

  private formatMetricLine(name: string, labels: Record<string, string>): string {
    // Sanitize tên metric ở output (trước đây tên đã sanitized sẵn vì in từ map key).
    const base = name.replace(/[^a-zA-Z0-9_:]/g, '_');
    const labelStr = Object.entries(labels)
      .map(([k, v]) => `${k}="${v.replace(/"/g, '\\"')}"`)
      .join(',');
    return labelStr ? `${base}{${labelStr}}` : base;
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

