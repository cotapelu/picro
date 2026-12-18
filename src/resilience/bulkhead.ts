/**
 * Bulkhead - Resource Pool Isolation
 * ORDER.md §10: Bulkhead (isolate DB, HTTP, Redis, external deps)
 */

export interface BulkheadOptions {
  maxConcurrent: number;
  maxQueue?: number; // default unlimited
  timeoutMs?: number; // default no timeout
}

export class BulkheadRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulkheadRejectedError';
  }
}

export class BulkheadTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulkheadTimeoutError';
  }
}

export class Bulkhead {
  private running = 0;
  private queue: Array<{
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    fn: () => Promise<unknown>;
  }> = [];

  constructor(public readonly name: string, public readonly options: BulkheadOptions) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running < this.options.maxConcurrent) {
      return this.run(fn);
    }

    if (this.options.maxQueue !== undefined && this.queue.length >= this.options.maxQueue) {
      throw new BulkheadRejectedError(`Bulkhead "${this.name}" queue full`);
    }

    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        resolve: resolve as (value: unknown) => void,
        reject,
        fn: fn as () => Promise<unknown>,
      });
    });
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    this.running++;
    let timeoutId: NodeJS.Timeout | undefined;

    try {
      const promise = fn();

      const timeoutMs = this.options.timeoutMs;
      if (timeoutMs !== undefined) {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new BulkheadTimeoutError(`Bulkhead "${this.name}" timeout`)),
            timeoutMs
          );
        });
        return await Promise.race([promise, timeoutPromise]);
      }

      return await promise;
    } finally {
      this.running--;
      clearTimeout(timeoutId);
      this.processQueue();
    }
  }

  private processQueue(): void {
    if (this.queue.length > 0 && this.running < this.options.maxConcurrent) {
      const next = this.queue.shift();
      if (next) {
        this.run(next.fn).then(next.resolve).catch(next.reject);
      }
    }
  }

  getStats(): { running: number; queued: number; maxConcurrent: number } {
    return {
      running: this.running,
      queued: this.queue.length,
      maxConcurrent: this.options.maxConcurrent,
    };
  }
}
