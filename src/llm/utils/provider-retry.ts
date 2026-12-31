// SPDX-License-Identifier: Apache-2.0
/**
 * Retry provider-level HTTP requests with exponential backoff + jitter.
 *
 * Each retry is a fresh SDK request. Sleep is abortable via AbortSignal.
 * Provider-requested Retry-After delays are honored but capped.
 */

/** Default maximum retry attempts. */
const DEFAULT_MAX_RETRIES = 3;

/** Default base delay in ms. */
const DEFAULT_BASE_DELAY_MS = 1000;

/** Default maximum delay in ms. */
const DEFAULT_MAX_DELAY_MS = 30_000;

/** Jitter factor (0-1). */
const JITTER_FACTOR = 0.3;

/** HTTP 408 Request Timeout. */
const STATUS_REQUEST_TIMEOUT = 408;
/** HTTP 409 Conflict. */
const STATUS_CONFLICT = 409;
/** HTTP 429 Too Many Requests. */
const STATUS_TOO_MANY_REQUESTS = 429;

/** HTTP statuses that are retryable. */
const RETRYABLE_STATUSES: readonly number[] = [
  STATUS_REQUEST_TIMEOUT,
  STATUS_CONFLICT,
  STATUS_TOO_MANY_REQUESTS,
];


/** Base delay multiplier for exponential backoff. */
const BACKOFF_MULTIPLIER = 0.5;

/** Maximum exponential backoff cap in seconds. */
const BACKOFF_CAP_SECONDS = 8;

/** HTTP status threshold for server errors (5xx). */
const SERVER_ERROR_THRESHOLD = 500;

/**
 * Options for provider retry.
 */
export interface ProviderRetryOptions {
  /** Maximum retry attempts (default: 3). */
  readonly maxRetries?: number;
  /** Base delay in ms (default: 1000). */
  readonly baseDelayMs?: number;
  /** Maximum delay in ms (default: 30000). */
  readonly maxDelayMs?: number;
  /** Abort signal to cancel retries. */
  readonly signal?: AbortSignal;
  /** HTTP statuses that should NOT be retried despite default policy. */
  readonly noRetryStatuses?: readonly number[];
}

/**
 * Provider error with status and headers.
 */
export interface ProviderError extends Error {
  readonly status: number | undefined;
  readonly headers: Record<string, string> | undefined;
}

/**
 * Check if an error is a provider error with status and headers.
 */
export function isProviderError(error: unknown): error is ProviderError {
  if (!(error instanceof Error)) return false;
  return (
    'status' in error &&
    'headers' in error &&
    (error.status === undefined || typeof error.status === 'number')
  );
}

/**
 * Check if a provider error is retryable.
 * Retryable: 408, 409, 429, 5xx, or x-should-retry: true header.
 * Non-retryable: 4xx (except 429), or x-should-retry: false.
 */
export function isRetryableProviderError(error: ProviderError): boolean {
  const shouldRetry = error.headers?.['x-should-retry'];
  if (shouldRetry === 'true') return true;
  if (shouldRetry === 'false') return false;

  if (error.status === undefined) return true;

  return (
    RETRYABLE_STATUSES.includes(error.status as number) ||
    (error.status >= SERVER_ERROR_THRESHOLD)
  );
}

/**
 * Parse Retry-After header value into milliseconds.
 * Returns undefined if not parseable.
 */
function parseRetryAfter(
  headerValue: string | undefined,
  maxDelayMs: number
): number | undefined {
  if (!headerValue) return undefined;

  const seconds = Number.parseFloat(headerValue);
  if (Number.isFinite(seconds)) {
    return Math.min(Math.max(0, seconds * 1000), maxDelayMs);
  }

  const date = Date.parse(headerValue);
  if (!Number.isNaN(date)) {
    return Math.min(Math.max(0, date - Date.now()), maxDelayMs);
  }

  return undefined;
}

/**
 * Calculate retry delay with exponential backoff + jitter.
 * Honors Retry-After header if present.
 */
export function calculateRetryDelay(
  error: ProviderError,
  retryIndex: number,
  maxRetryDelayMs: number | undefined
): number {
  const maxDelayMs = maxRetryDelayMs ?? DEFAULT_MAX_DELAY_MS;

  const retryAfter = error.headers?.['retry-after'];
  const parsed = parseRetryAfter(retryAfter, maxDelayMs);
  if (parsed !== undefined) return parsed;

  const exponentialDelay = Math.min(BACKOFF_MULTIPLIER * 2 ** retryIndex, BACKOFF_CAP_SECONDS) * 1000;
  const jitter = 1 - JITTER_FACTOR + Math.random() * 2 * JITTER_FACTOR;
  const finalDelay = Math.floor(exponentialDelay * jitter);

  return Math.max(0, Math.min(finalDelay, maxDelayMs));
}

/**
 * Abortable sleep. Rejects with AbortError if signal fires.
 */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('Aborted');
      error.name = 'AbortError';
      reject(error);
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));

    const onAbort = () => {
      clearTimeout(timer);
      const error = new Error('Aborted');
      error.name = 'AbortError';
      reject(error);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Retry a provider request with exponential backoff + jitter.
 * Each attempt is a fresh request. Sleep is abortable.
 */
export async function retryProviderRequest<T>(
  request: () => Promise<T>,
  options: ProviderRetryOptions = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const _baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  let retriesRemaining = maxRetries;

  for (;;) {
    try {
      return await request();
    } catch (error: unknown) {
      if (options.signal?.aborted) {
        const abortError = new Error('Aborted');
        abortError.name = 'AbortError';
        throw abortError;
      }

      if (isProviderError(error)) {
        if (error.status !== undefined && options.noRetryStatuses?.includes(error.status)) {
          throw error;
        }
        if (!isRetryableProviderError(error)) {
          throw error;
        }
      } else if (!(error instanceof Error)) {
        throw error;
      }

      if (retriesRemaining <= 0) throw error;

      retriesRemaining--;
      const retryIndex = maxRetries - retriesRemaining;
      const delay = calculateRetryDelay(error as ProviderError, retryIndex, maxDelayMs);
      await abortableSleep(delay, options.signal);
    }
  }
}
