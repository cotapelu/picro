/**
 * Fallback - Cache/default/degraded mode
 * ORDER.md §10: Fallback
 */

export interface FallbackOptions<T> {
  fallback: T | (() => T | Promise<T>);
  onFallback?: (error: Error) => void;
  retryableErrors?: ((error: Error) => boolean)[];
}

export async function withFallback<T>(
  fn: () => Promise<T>,
  options: FallbackOptions<T>
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));

    const isRetryable =
      options.retryableErrors?.length === 0 ||
      options.retryableErrors?.some((r) => r(err));

    if (!isRetryable) throw err;

    options.onFallback?.(err);

    const fallback = typeof options.fallback === 'function'
      ? await (options.fallback as () => T | Promise<T>)()
      : options.fallback;

    return fallback;
  }
}
