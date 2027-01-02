/**
 * Performance Tracker - Collect CPU and memory metrics over time
 */

// Named constants replacing magic numbers
const DEFAULT_INTERVAL_MS = 5000;
const DEFAULT_MAX_SAMPLES = 1000;
const MICROSECONDS_PER_MS = 1000;
const KILOBYTE = 1024;


/**
 * Performance sample point
 */
export interface PerformanceSample {
  /** Unix timestamp in ms */
  timestamp: number;
  /** CPU user time in ms */
  cpuUserMS: number;
  /** CPU system time in ms */
  cpuSystemMS: number;
  /** Resident set size in bytes */
  rss: number;
  /** Heap used in bytes */
  heapUsed: number;
  /** Event loop delay (if measured) */
  eventLoopDelay?: number;
}

/**
 * Performance tracker configuration
 */
export interface PerformanceTrackerOptions {
  /** Maximum number of samples to keep (default: 1000) */
  maxSamples?: number;
  /** Sampling interval in ms (default: 5000) */
  interval?: number;
  /** Auto-start on construction (default: false) */
  autoStart?: boolean;
}

/**
 * PerformanceTracker collects and stores performance metrics over time.
 * Can be used for profiling and diagnostics.
 */
export class PerformanceTracker {
  private samples: PerformanceSample[] = [];
  private intervalId: any = null;
  /** Previous cumulative CPU reading, used to compute per-interval deltas. */
  private lastCpuUsage: NodeJS.CpuUsage | undefined;
  private _options: Required<Omit<PerformanceTrackerOptions, 'autoStart'>>;

  constructor(options: PerformanceTrackerOptions = {}) {
    this._options = {
      maxSamples: options.maxSamples ?? DEFAULT_MAX_SAMPLES,
      interval: options.interval ?? DEFAULT_INTERVAL_MS,
    };
    // Baseline for delta accounting, so the first sample measures the interval
    // the tracker was alive for instead of the process' entire lifetime.
    this.lastCpuUsage = process.cpuUsage();
    if (options.autoStart) {
      this.start();
    }
  }

  /**
   * Start periodic sampling
   */
  start(): void {
    if (this.intervalId) return;
    this.intervalId = setInterval(() => this.record(), this._options.interval);
  }

  /**
   * Stop periodic sampling
   */
  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /**
   * Record a single sample immediately.
   *
   * process.cpuUsage() returns the CUMULATIVE totals for the whole process, so
   * storing them directly made every sample grow monotonically and the reported
   * averages meaningless (they converged on the process lifetime total, e.g.
   * "avg cpu 826ms" for an idle interval). Passing the previous reading in makes
   * Node return the delta for this interval.
   */
  record(): void {
    const previous = this.lastCpuUsage;
    const usage = process.cpuUsage(previous);
    this.lastCpuUsage = process.cpuUsage();
    const mem = process.memoryUsage();
    const sample: PerformanceSample = {
      timestamp: Date.now(),
      cpuUserMS: usage.user / MICROSECONDS_PER_MS, // Convert µs to ms
      cpuSystemMS: usage.system / MICROSECONDS_PER_MS,
      rss: mem.rss,
      heapUsed: mem.heapUsed,
    };
    this.samples.push(sample);
    if (this.samples.length > this._options.maxSamples) {
      this.samples.shift();
    }
  }

  /**
   * Get all samples (copy)
   */
  getSamples(): PerformanceSample[] {
    return [...this.samples];
  }

  /**
   * Get the most recent sample
   */
  getLastSample(): PerformanceSample | undefined {
    return this.samples[this.samples.length - 1];
  }

  /**
   * Clear all samples.
   *
   * Re-baselines against the current cumulative reading rather than dropping
   * the baseline: leaving it undefined would make the next sample fall back to
   * process.cpuUsage() with no argument, i.e. the process lifetime total.
   */
  clear(): void {
    this.samples = [];
    this.lastCpuUsage = process.cpuUsage();
  }

  /**
   * Get aggregated statistics over all samples
   */
  getStats(): {
    sampleCount: number;
    timeSpanMS: number;
    avgCpuUserMS: number;
    avgCpuSystemMS: number;
    avgRSSMB: number;
    avgHeapUsedMB: number;
    peakRSSMB: number;
    peakHeapUsedMB: number;
  } | null {
    if (this.samples.length === 0) return null;
    const sum = this.samples.reduce((acc, s) => ({
      cpuUser: acc.cpuUser + s.cpuUserMS,
      cpuSystem: acc.cpuSystem + s.cpuSystemMS,
      rss: acc.rss + s.rss,
      heapUsed: acc.heapUsed + s.heapUsed,
    }), { cpuUser: 0, cpuSystem: 0, rss: 0, heapUsed: 0 });
    const n = this.samples.length;
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const peakRSS = Math.max(...this.samples.map(s => s.rss));
    const peakHeap = Math.max(...this.samples.map(s => s.heapUsed));
    return {
      sampleCount: n,
      timeSpanMS: last !== undefined && first !== undefined ? last.timestamp - first.timestamp : 0,
      avgCpuUserMS: sum.cpuUser / n,
      avgCpuSystemMS: sum.cpuSystem / n,
      avgRSSMB: (sum.rss / n) / KILOBYTE / KILOBYTE,
      avgHeapUsedMB: (sum.heapUsed / n) / KILOBYTE / KILOBYTE,
      peakRSSMB: peakRSS / KILOBYTE / KILOBYTE,
      peakHeapUsedMB: peakHeap / KILOBYTE / KILOBYTE,
    };
  }

  /**
   * Destroy the tracker
   */
  destroy(): void {
    this.stop();
    this.clear();
  }
}
