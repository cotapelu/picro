/**
 * Prometheus Metrics Collector
 * ORDER.md §11: Metrics (Prometheus)
 * Histogram buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
 */

// Prometheus standard histogram buckets (ORDER.md §11)
const BUCKET_5MS_S = 0.005;
const BUCKET_10MS_S = 0.01;
const BUCKET_25MS_S = 0.025;
const BUCKET_50MS_S = 0.05;
const BUCKET_100MS_S = 0.1;
const BUCKET_250MS_S = 0.25;
const BUCKET_500MS_S = 0.5;
const BUCKET_2_5S = 2.5;

const HISTOGRAM_BUCKETS = [
  BUCKET_5MS_S, BUCKET_10MS_S, BUCKET_25MS_S, BUCKET_50MS_S, BUCKET_100MS_S,
  BUCKET_250MS_S, BUCKET_500MS_S, 1, BUCKET_2_5S, 5, 10,
];
 

interface MetricDef {
  name: string;
  help: string;
  type: 'counter' | 'gauge' | 'histogram' | 'summary';
  labels: string[];
}

interface MetricSample {
  name: string;
  labels: Record<string, string>;
  value: number;
  timestamp: number;
}

const metrics = new Map<string, MetricDef>();
const samples: MetricSample[] = [];

function sanitizeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_:]/g, '_');
}

function sanitizeLabelValue(value: string): string {
  return value.replace(/"/g, '\\"');
}

function labelStr(labels: Record<string, string>): string {
  const entries = Object.entries(labels)
    .map(([k, v]) => `${k}="${sanitizeLabelValue(v)}"`)
    .join(',');
  return entries ? `{${entries}}` : '';
}

export function createCounter(
  name: string,
  help: string,
  labels: string[] = []
): () => void {
  const metricName = sanitizeName(name);
  metrics.set(metricName, { name: metricName, help, type: 'counter', labels });
  return () => incrementCounter(metricName);
}

export function createGauge(
  name: string,
  help: string,
  labels: string[] = []
): (value: number) => void {
  const metricName = sanitizeName(name);
  metrics.set(metricName, { name: metricName, help, type: 'gauge', labels });
  return (value: number) => setGauge(metricName, value);
}

export function createHistogram(
  name: string,
  help: string,
  labels: string[] = [],
  buckets: number[] = HISTOGRAM_BUCKETS
): (value: number, labelValues?: Record<string, string>) => void {
  const metricName = sanitizeName(name);
  metrics.set(metricName, { name: metricName, help, type: 'histogram', labels });
  return (value: number, labelValues?: Record<string, string>) =>
    observeHistogram(metricName, value, labelValues, buckets);
}

export function incrementCounter(
  name: string,
  labelValues: Record<string, string> = {},
  value: number = 1
): void {
  const metricName = sanitizeName(name);
  samples.push({
    name: metricName,
    labels: labelValues,
    value,
    timestamp: Date.now(),
  });
}

export function setGauge(
  name: string,
  value: number,
  labelValues: Record<string, string> = {}
): void {
  const metricName = sanitizeName(name);
  samples.push({
    name: metricName,
    labels: labelValues,
    value,
    timestamp: Date.now(),
  });
}

export function observeHistogram(
  name: string,
  value: number,
  labelValues: Record<string, string> = {},
  buckets: number[] = HISTOGRAM_BUCKETS
): void {
  const metricName = sanitizeName(name);
  const baseLabels = labelValues;

  // Count value into each bucket where value <= le
  for (const le of buckets) {
    if (value <= le) {
      samples.push({
        name: `${metricName}_bucket`,
        labels: { ...baseLabels, le: String(le) },
        value: 1,
        timestamp: Date.now(),
      });
    }
  }
  // +Inf bucket always counts
  samples.push({
    name: `${metricName}_bucket`,
    labels: { ...baseLabels, le: '+Inf' },
    value: 1,
    timestamp: Date.now(),
  });

  // Sum and count
  samples.push({
    name: `${metricName}_sum`,
    labels: baseLabels,
    value,
    timestamp: Date.now(),
  });
  samples.push({
    name: `${metricName}_count`,
    labels: baseLabels,
    value: 1,
    timestamp: Date.now(),
  });
}

/** Render all metrics in Prometheus text format. */
export function renderMetrics(): string {
  const lines: string[] = [];
  const emittedDefs = new Set<string>();

  // Group samples by metric base name + labels for deduplicated output
  // We iterate over metric definitions so HELP/TYPE appear once per metric.
  for (const [name, def] of metrics) {
    if (emittedDefs.has(name)) continue;
    emittedDefs.add(name);

    lines.push(`# HELP ${def.name} ${def.help}`);
    lines.push(`# TYPE ${def.name} ${def.type}`);

    // Collect all samples belonging to this metric definition
    const prefix = def.type === 'histogram' ? `${name}_` : `${name}`;
    const relevant = samples.filter((s) =>
      s.name === name ||
      s.name.startsWith(prefix)
    );

    // Deduplicate identical (name, labels) samples — keep latest timestamp
    const latestByKey = new Map<string, MetricSample>();
    for (const s of relevant) {
      const key = `${s.name}|${JSON.stringify(s.labels)}`;
      const existing = latestByKey.get(key);
      if (!existing || s.timestamp > existing.timestamp) {
        latestByKey.set(key, s);
      }
    }

    // Sort by name then labels for stable output
    const sorted = Array.from(latestByKey.values()).sort((a, b) => {
      if (a.name !== b.name) return a.name < b.name ? -1 : 1;
      const ka = JSON.stringify(a.labels);
      const kb = JSON.stringify(b.labels);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

    for (const s of sorted) {
      lines.push(`${s.name}${labelStr(s.labels)} ${s.value} ${s.timestamp}`);
    }
  }

  return lines.join('\n') + (lines.length > 0 ? '\n' : '');
}

/** Clear all recorded samples (for testing) */
export function clearMetrics(): void {
  samples.length = 0;
}

/** Get metrics as JSON for debugging */
export function getMetricsJson(): MetricSample[] {
  return [...samples];
}

/** Standard HTTP metrics (ORDER.md §11) */
export const httpRequestsTotal = createCounter(
  'http_requests_total',
  'Total number of HTTP requests',
  ['method', 'path', 'status']
);

export const httpRequestDurationSeconds = createHistogram(
  'http_request_duration_seconds',
  'HTTP request duration in seconds',
  ['method', 'path', 'status']
);

export const errorsTotal = createCounter(
  'errors_total',
  'Total number of errors',
  ['type', 'component']
);

/** Business metrics placeholder - extend per domain */
export function createBusinessCounter(name: string, help: string): () => void {
  return createCounter(`business_${name}`, help, ['operation', 'result']);
}

export default {
  createCounter,
  createGauge,
  createHistogram,
  incrementCounter,
  setGauge,
  observeHistogram,
  renderMetrics,
  clearMetrics,
  getMetricsJson,
  httpRequestsTotal,
  httpRequestDurationSeconds,
  errorsTotal,
  createBusinessCounter,
};
