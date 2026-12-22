/**
 * Circuit Breaker
 * ORDER.md §10: Circuit Breaker (threshold=5, timeout=60s)
 */

import { EventEmitter } from 'node:events';

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  failureThreshold?: number; // default 5
  successThreshold?: number; // default 2 (half-open -> closed)
  timeoutMs?: number; // default DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS (time in open before half-open)
  onStateChange?: (state: CircuitState) => void;
  excludedErrors?: ((error: Error) => boolean)[];
}

export const DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS = 60000;

export class CircuitBreaker extends EventEmitter {
  private state: CircuitState = 'closed';
  private failureCount = 0;
  private successCount = 0;
  private nextAttempt = Date.now();

  private readonly failureThreshold: number;
  private readonly successThreshold: number;
  private readonly timeoutMs: number;
  private readonly excludedErrors: ((error: Error) => boolean)[];

  constructor(
    public readonly name: string,
    public readonly options: CircuitBreakerOptions = {}
  ) {
    super();
    const {
      failureThreshold = 5,
      successThreshold = 2,
      timeoutMs = DEFAULT_CIRCUIT_BREAKER_TIMEOUT_MS,
      excludedErrors = [],
    } = options;
    this.failureThreshold = failureThreshold;
    this.successThreshold = successThreshold;
    this.timeoutMs = timeoutMs;
    this.excludedErrors = excludedErrors;
  }

  getState(): CircuitState {
    if (this.state === 'open' && Date.now() >= this.nextAttempt) {
      this.transitionTo('half-open');
    }
    return this.state;
  }

  private transitionTo(newState: CircuitState): void {
    if (this.state !== newState) {
      this.state = newState;
      this.emit('stateChange', newState);
      this.options.onStateChange?.(newState);
    }
  }

  private isExcluded(error: Error): boolean {
    return this.excludedErrors.some((fn) => fn(error));
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const state = this.getState();

    if (state === 'open') {
      throw new Error(`Circuit breaker "${this.name}" is OPEN`);
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  private onSuccess(): void {
    this.failureCount = 0;
    if (this.state === 'half-open') {
      this.successCount++;
      if (this.successCount >= this.successThreshold) {
        this.successCount = 0;
        this.transitionTo('closed');
      }
    }
  }

  private onFailure(error: Error): void {
    if (this.isExcluded(error)) return;

    this.failureCount++;
    this.successCount = 0;

    if (this.state === 'half-open') {
      this.transitionTo('open');
      this.nextAttempt = Date.now() + this.timeoutMs;
    } else if (this.failureCount >= this.failureThreshold) {
      this.transitionTo('open');
      this.nextAttempt = Date.now() + this.timeoutMs;
    }
  }

  reset(): void {
    this.state = 'closed';
    this.failureCount = 0;
    this.successCount = 0;
  }

  getStats(): { state: CircuitState; failures: number; successes: number } {
    return {
      state: this.getState(),
      failures: this.failureCount,
      successes: this.successCount,
    };
  }
}
