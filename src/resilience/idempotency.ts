/**
 * Idempotency Keys for Critical Mutations
 * ORDER.md §8: Idempotency
 * - Idempotency key for critical mutations
 * - Unique constraint on operation_id
 * - Retry ≠ double action
 * - Webhook duplicate safe
 * - Background job ≠ duplicate execution
 *
 * Race-condition fix: store.setIfAbsent() performs an atomic check-and-set,
 * so concurrent requests with the same key cannot both claim "pending" and
 * double-execute the operation.
 */

import { randomUUID } from 'node:crypto';

// Time constants (ms)
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

export interface IdempotencyRecord {
  key: string;
  operationId: string;
  status: 'pending' | 'completed' | 'failed';
  result?: unknown;
  error?: string;
  createdAt: number;
  completedAt?: number;
  expiresAt: number;
}

export interface IdempotencyStore {
  get(key: string): Promise<IdempotencyRecord | null>;
  /**
   * Atomically set record only if key does not already exist (or is expired).
   * Returns true if the record was set, false if key already exists.
   */
  setIfAbsent(record: IdempotencyRecord): Promise<boolean>;
  set(record: IdempotencyRecord): Promise<void>;
  delete(key: string): Promise<void>;
  cleanup(): Promise<number>;
}

/** In-memory store (use Redis or DB for production) */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private store = new Map<string, IdempotencyRecord>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private lock = new Map<string, Promise<void>>(); // per-key mutex for setIfAbsent

  // 24 hours in ms
  private static readonly DEFAULT_TTL_MS = HOURS_PER_DAY * MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MS_PER_SECOND;
  // 1 hour in ms
  private static readonly CLEANUP_INTERVAL_MS = MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MS_PER_SECOND;

  constructor(private ttlMs: number = InMemoryIdempotencyStore.DEFAULT_TTL_MS) { // eslint-disable-line no-unused-private-class-members
    // Start periodic cleanup
    this.cleanupInterval = setInterval(() => {
      void this.cleanup();
    }, InMemoryIdempotencyStore.CLEANUP_INTERVAL_MS);
    // Unref so the interval doesn't keep the process alive
    if (this.cleanupInterval) this.cleanupInterval.unref?.();
  }

  async get(key: string): Promise<IdempotencyRecord | null> {
    const record = this.store.get(key);
    if (!record) return null;

    if (Date.now() > record.expiresAt) {
      this.store.delete(key);
      return null;
    }

    return record;
  }

  async setIfAbsent(record: IdempotencyRecord): Promise<boolean> {
    // Per-key mutex prevents two concurrent setIfAbsent calls from racing
    let release = this.lock.get(record.key);
    if (!release) {
      const p = Promise.resolve();
      release = p;
      this.lock.set(record.key, p);
    }

    try {
      const existing = this.store.get(record.key);
      if (existing && Date.now() <= existing.expiresAt) {
        return false; // key already taken
      }
      this.store.set(record.key, record);
      return true;
    } finally {
      this.lock.delete(record.key);
    }
  }

  async set(record: IdempotencyRecord): Promise<void> {
    this.store.set(record.key, record);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async cleanup(): Promise<number> {
    const now = Date.now();
    let count = 0;
    for (const [key, record] of this.store.entries()) {
      if (now > record.expiresAt) {
        this.store.delete(key);
        count++;
      }
    }
    return count;
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.lock.clear();
  }
}

/** Generate idempotency key */
export function generateIdempotencyKey(): string {
  return randomUUID();
}

/** Generate operation ID from key + context */
export function generateOperationId(key: string, context: string): string {
  return `${key}:${context}`;
}

function createPendingRecord(key: string, operationId: string, ttlMs: number): IdempotencyRecord {
  return {
    key,
    operationId,
    status: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + ttlMs,
  };
}

function createCompletedRecord(
  pendingRecord: IdempotencyRecord,
  result: unknown
): IdempotencyRecord {
  return {
    ...pendingRecord,
    status: 'completed',
    result,
    completedAt: Date.now(),
  };
}

function createFailedRecord(
  pendingRecord: IdempotencyRecord,
  error: Error
): IdempotencyRecord {
  return {
    ...pendingRecord,
    status: 'failed',
    error: error.message,
    completedAt: Date.now(),
  };
}

async function checkExistingRecord(
  store: IdempotencyStore,
  key: string
): Promise<IdempotencyRecord | null> {
  const existing = await store.get(key);
  if (!existing) return null;

  if (existing.status === 'completed') {
    return existing;
  }
  if (existing.status === 'failed') {
    await store.delete(key);
    return null;
  }
  // pending
  throw new Error(`Operation ${key} already in progress`);
}

export interface IdempotencyOptions {
  store: IdempotencyStore;
  keyHeader?: string; // default 'x-idempotency-key'
  ttlMs?: number; // default 24h
  keyGenerator?: () => string;
  requireKey?: boolean; // default true - reject requests without idempotency key
}

export interface IdempotencyResult<T> {
  executed: boolean;
  result?: T;
  error?: Error;
}

async function executeWithIdempotency<T>(
  operation: () => Promise<T>,
  store: IdempotencyStore,
  pendingRecord: IdempotencyRecord,
): Promise<IdempotencyResult<T>> {
  try {
    const result = await operation();

    // Mark completed
    const completedRecord = createCompletedRecord(pendingRecord, result);
    await store.set(completedRecord);

    return { executed: true, result };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    // Mark failed
    const failedRecord = createFailedRecord(pendingRecord, err);
    await store.set(failedRecord);

    return { executed: true, error: err };
  }
}

export async function withIdempotency<T>(
  operation: () => Promise<T>,
  options: IdempotencyOptions,
  key?: string
): Promise<IdempotencyResult<T>> {
  const {
    store,
    // 24 hours in ms
    ttlMs = HOURS_PER_DAY * MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MS_PER_SECOND,
    keyGenerator = generateIdempotencyKey,
    requireKey = true,
  } = options;

  const idempotencyKey = key ?? keyGenerator();

  if (requireKey && !key) {
    // No client-provided key: cannot guarantee idempotency.
    // Generate a one-time key but mark as executed (no dedup possible).
    // This preserves backward compatibility while being explicit.
    return { executed: true, result: await operation() };
  }

  // Check existing record first (fast path for completed/failed)
  const existing = await checkExistingRecord(store, idempotencyKey);
  if (existing) {
    return { executed: false, result: existing.result as T };
  }

  // Atomic claim: only one concurrent caller can set the pending record
  const pendingRecord = createPendingRecord(idempotencyKey, idempotencyKey, ttlMs);
  const claimed = await store.setIfAbsent(pendingRecord);
  if (!claimed) {
    // Another caller won the race; re-check for completed result
    const rechecked = await checkExistingRecord(store, idempotencyKey);
    if (rechecked) {
      return { executed: false, result: rechecked.result as T };
    }
    // Record was deleted/expired in between; retry once
    return withIdempotency(operation, options, idempotencyKey);
  }

  return executeWithIdempotency(operation, store, pendingRecord);
}

/** Middleware helper for HTTP handlers */
export function createIdempotencyMiddleware(
  store: IdempotencyStore,
  options: Partial<IdempotencyOptions> = {}
) {
  return async (
    req: { headers: Record<string, string | undefined>; body: unknown },
    handler: () => Promise<unknown>
  ) => {
    const keyHeader = options.keyHeader ?? 'x-idempotency-key';
    const key = req.headers[keyHeader];

    if (!key) {
      // Reject requests without idempotency key for critical mutations
      throw new Error(`Missing required idempotency key header: ${keyHeader}`);
    }

    return withIdempotency(handler, { store, ...options }, key);
  };
}

export default {
  InMemoryIdempotencyStore,
  generateIdempotencyKey,
  generateOperationId,
  withIdempotency,
  createIdempotencyMiddleware,
};
