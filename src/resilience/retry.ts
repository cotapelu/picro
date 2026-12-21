/**
 * Retry with Exponential Backoff + Jitter
 * ORDER.md §10: Retry (exp backoff + jitter, max 3-5 per policy)
 */

// Default retry constants
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 100;
const DEFAULT_MAX_DELAY_MS = 5000;
const JITTER_FACTOR = 0.3;

export interface RetryOptions {
  maxAttempts?: number; // default 3
  baseDelayMs?: number; // default 100
  maxDelayMs?: number; // default 5000
  jitter?: boolean; // default true
  retryableErrors?: Array<((error: Error) => boolean) | RegExp>;
  onRetry?: (error: Error, attempt: number) => void;
}

function isErrorRetryable(
  error: Error,
  retryableErrors: Array<((error: Error) => boolean) | RegExp>
): boolean {
  if (retryableErrors.length === 0) return true;
  return retryableErrors.some((r) =>
    r instanceof RegExp ? r.test(error.message) : r(error)
  );
}

function calculateDelay(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitter: boolean
): number {
  const delay = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
  const jitterAmount = jitter ? Math.random() * delay * JITTER_FACTOR : 0;
  return delay + jitterAmount;
}

async function attemptWithRetry<T>(
  fn: () => Promise<T>,
  maxAttempts: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitter: boolean,
  retryableErrors: Array<((error: Error) => boolean) | RegExp>,
  onRetry: ((error: Error, attempt: number) => void) | undefined
): Promise<T> {
  let lastError = new Error('Unknown error');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (attempt === maxAttempts) break;

      if (!isErrorRetryable(lastError, retryableErrors)) {
        throw lastError;
      }

      const finalDelay = calculateDelay(attempt, baseDelayMs, maxDelayMs, jitter);

      onRetry?.(lastError, attempt);
      await new Promise((resolve) => setTimeout(resolve, finalDelay));
    }
  }

  throw lastError;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const {
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MAX_DELAY_MS,
    jitter = true,
    retryableErrors = [],
    onRetry,
  } = options;

  return attemptWithRetry(fn, maxAttempts, baseDelayMs, maxDelayMs, jitter, retryableErrors, onRetry);
}
