
/**
 * Graceful Shutdown
 * ORDER.md §10: Graceful Shutdown (SIGTERM/SIGINT, drain, cleanup)
 */

import { withTimeout } from './timeout.js';
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

export interface ShutdownHandler {
  name: string;
  handler: () => Promise<void>;
  priority?: number; // higher = runs first
  timeoutMs?: number; // default 10000
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10000;

const shutdownHandlers: ShutdownHandler[] = [];
let isShuttingDown = false;

export function registerShutdownHandler(handler: ShutdownHandler): () => void {
  shutdownHandlers.push(handler);
  shutdownHandlers.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  return () => {
    const idx = shutdownHandlers.indexOf(handler);
    if (idx >= 0) shutdownHandlers.splice(idx, 1);
  };
}

export async function gracefulShutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.error(`[SHUTDOWN] Received ${signal}, starting graceful shutdown...`);

  const results = await Promise.allSettled(
    shutdownHandlers.map(async (h) => {
      const timeout = h.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
      try {
        await withTimeout(h.handler(), {
          timeoutMs: timeout,
          message: `Shutdown handler ${h.name} timeout`,
        });
        logger.error(`[SHUTDOWN] Handler "${h.name}" completed`);
      } catch (error) {
        logger.error(`[SHUTDOWN] Handler "${h.name}" failed:`, { error: error });
        throw error;
      }
    })
  );

  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed > 0) {
    logger.error(`[SHUTDOWN] ${failed} handler(s) failed`);
    process.exit(1);
  }

  logger.error('[SHUTDOWN] Graceful shutdown complete');
  process.exit(0);
}

export function setupGracefulShutdown(): void {
  process.on('SIGTERM', () => {
    void gracefulShutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void gracefulShutdown('SIGINT');
  });
}
