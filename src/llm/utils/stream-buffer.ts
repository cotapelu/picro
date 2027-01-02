/**
 * Stream buffering utilities
 * Optimizes streaming for providers with high-frequency small chunks
 * Reduces UI re-renders by coalescing rapid chunks
 */

// Default buffer configuration values
const DEFAULT_MIN_CHUNK_SIZE = 8;
const DEFAULT_MAX_DELAY_MS = 50;
const DEFAULT_ACCUMULATION_MS = 16;
const DEFAULT_MIN_BUFFER_COUNT = 3;
const DEFAULT_AVG_LATENCY_MS = 50;
const FAST_LATENCY_THRESHOLD_MS = 20;
const SLOW_LATENCY_THRESHOLD_MS = 100;
const FAST_THRESHOLD_DELTA = 4;
const SLOW_THRESHOLD_MULTIPLIER = 2;

export interface BufferConfig {
  /** Target chunk size in characters before flush */
  minChunkSize?: number;
  /** Maximum delay before forced flush (ms) */
  maxDelay?: number;
  /** Chunk accumulation timeout (ms) */
  accumulationMs?: number;
  /** Minimum chunks to buffer before considering flush */
  minBufferCount?: number;
  /** Adaptive: reduce buffer for fast providers, increase for slow */
  adaptive?: boolean;
}

interface BufferedChunk {
  content: string;
  timestamp: number;
}

/**
 * Stream buffer for coalescing rapid chunks
 * Optimized for terminal UI rendering
 */
export class StreamBuffer {
  private buffer: string = '';
  private chunks: BufferedChunk[] = [];
  private lastFlush: number = Date.now();
  private config: Required<BufferConfig>;
  private flushTimeout: ReturnType<typeof setTimeout> | null = null;
  private avgLatency: number = DEFAULT_AVG_LATENCY_MS;
  private chunkCount: number = 0;
  private totalLatency: number = 0;

  constructor(config: BufferConfig = {}) {
    this.config = {
      minChunkSize: config.minChunkSize ?? DEFAULT_MIN_CHUNK_SIZE,
      maxDelay: config.maxDelay ?? DEFAULT_MAX_DELAY_MS,
      accumulationMs: config.accumulationMs ?? DEFAULT_ACCUMULATION_MS,
      minBufferCount: config.minBufferCount ?? DEFAULT_MIN_BUFFER_COUNT,
      adaptive: config.adaptive ?? true,
    };
  }

  /**
   * Add content to buffer
   * Returns accumulated content if should flush, null otherwise
   */
  add(content: string): string | null {
    const now = Date.now();
    this.buffer += content;
    this.chunks.push({ content, timestamp: now });

    // Track latency for adaptive mode
    if (this.chunks.length > 1) {
      const lastIdx = this.chunks.length - 1;
      const last = this.chunks[lastIdx];
      const prev = this.chunks[lastIdx - 1];
      if (last !== undefined && prev !== undefined) {
        const latency = last.timestamp - prev.timestamp;
        this.totalLatency += latency;
        this.chunkCount++;
        this.avgLatency = this.totalLatency / this.chunkCount;
      }
    }

    // Determine if should flush
    const delay = now - this.lastFlush;
    const currentThreshold = this.getAdaptiveThreshold();

    if (this.buffer.length >= currentThreshold || delay >= this.config.maxDelay) {
      return this.flush();
    }

    // Schedule delayed flush
    this.scheduleFlush();
    return null;
  }

  /**
   * Force flush current buffer
   */
  flush(): string {
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }

    const result = this.buffer;
    this.buffer = '';
    this.chunks = [];
    this.lastFlush = Date.now();
    return result;
  }

  /**
   * Get current buffer size
   */
  get size(): number {
    return this.buffer.length;
  }

  /**
   * Check if buffer has content
   */
  get hasContent(): boolean {
    return this.buffer.length > 0;
  }

  /**
   * Get metrics for debugging
   */
  getMetrics(): { avgLatency: number; threshold: number; bufferSize: number } {
    return {
      avgLatency: this.avgLatency,
      threshold: this.getAdaptiveThreshold(),
      bufferSize: this.buffer.length,
    };
  }

  /**
   * Reset buffer and metrics
   */
  reset(): void {
    this.buffer = '';
    this.chunks = [];
    this.avgLatency = DEFAULT_AVG_LATENCY_MS;
    this.chunkCount = 0;
    this.totalLatency = 0;
    this.lastFlush = Date.now();
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
  }

  private getAdaptiveThreshold(): number {
    if (!this.config.adaptive) return this.config.minChunkSize;

    // Reduce threshold for fast providers (low latency)
    // Increase threshold for slow providers to batch more
    if (this.avgLatency < FAST_LATENCY_THRESHOLD_MS) return Math.max(FAST_THRESHOLD_DELTA, this.config.minChunkSize - FAST_THRESHOLD_DELTA);
    if (this.avgLatency > SLOW_LATENCY_THRESHOLD_MS) return this.config.minChunkSize * SLOW_THRESHOLD_MULTIPLIER;
    return this.config.minChunkSize;
  }

  private scheduleFlush(): void {
    if (this.flushTimeout) return;

    this.flushTimeout = setTimeout(() => {
      this.flushTimeout = null;
      if (this.buffer.length > 0) {
        // Trigger via callback if provided, otherwise silent flush
        this.flush();
      }
    }, this.config.accumulationMs);
  }
}

/**
 * Provider-specific buffer configurations
 */
export const providerBufferConfigs: Record<string, BufferConfig> = {
  // Fast providers - minimal buffering
  openai: { minChunkSize: 4, maxDelay: 16, accumulationMs: 8 },
  'openai-copilot': { minChunkSize: 4, maxDelay: 16, accumulationMs: 8 },
  azure: { minChunkSize: 4, maxDelay: 16, accumulationMs: 8 },

  // Balanced providers
  anthropic: { minChunkSize: 8, maxDelay: 32, accumulationMs: 16 },
  'grok-api': { minChunkSize: 8, maxDelay: 32, accumulationMs: 16 },

  // Slower providers - more buffering
  gemini: { minChunkSize: 16, maxDelay: 80, accumulationMs: 40 },
  openrouter: { minChunkSize: 12, maxDelay: 64, accumulationMs: 32 },

  // High-latency providers - aggressive buffering
  localai: { minChunkSize: 32, maxDelay: 100, accumulationMs: 50 },
  ollama: { minChunkSize: 32, maxDelay: 100, accumulationMs: 50 },

  // Default
  default: { minChunkSize: 8, maxDelay: 50, accumulationMs: 16, adaptive: true },
};

/**
 * Get buffer config for provider
 */
export function getProviderBufferConfig(provider: string): BufferConfig {
  const fallback = providerBufferConfigs["default"];
  const config = providerBufferConfigs[provider['toLowerCase']()] ?? fallback;
  if (config === undefined) {
    throw new Error(`Không có cấu hình buffer cho provider: ${provider}`);
  }
  return config;
}

/**
 * Create buffer for provider
 */
export function createStreamBuffer(provider: string): StreamBuffer {
  const config = getProviderBufferConfig(provider);
  return new StreamBuffer(config);
}
