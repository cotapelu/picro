/**
 * Health Check Endpoints
 * ORDER.md §11: Health Endpoints (/health/live, /health/ready, /health/db, /health/cache)
 * Must reflect actual state
 */

import { EventEmitter } from 'node:events';

export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';

export interface HealthCheck {
  name: string;
  check: () => Promise<HealthCheckResult>;
  critical?: boolean; // If true, failure makes overall status unhealthy
  timeoutMs?: number;
}

export interface HealthCheckResult {
  status: HealthStatus;
  message?: string;
  details?: Record<string, unknown>;
  timestamp: string;
  durationMs: number;
}

export interface HealthReport {
  status: HealthStatus;
  timestamp: string;
  checks: Record<string, HealthCheckResult>;
  uptimeMs: number;
  version: string;
}

const startTime = Date.now();
const version = process.env.npm_package_version ?? '0.0.0';
const checks = new Map<string, HealthCheck>();
const checkResults = new Map<string, HealthCheckResult>();
const eventEmitter = new EventEmitter();

/** Register a health check */
export function registerHealthCheck(check: HealthCheck): void {
  checks.set(check.name, check);
}

/** Unregister a health check */
export function unregisterHealthCheck(name: string): void {
  checks.delete(name);
  checkResults.delete(name);
}

/** Run a single health check with timeout */
async function runCheck(check: HealthCheck): Promise<HealthCheckResult> {
  const start = Date.now();
  // Default 5s timeout for health checks
  const timeout = check.timeoutMs ?? 5000;

  try {
    const result = await Promise.race([
      check.check(),
      new Promise<HealthCheckResult>((_, reject) =>
        setTimeout(() => reject(new Error('Health check timeout')), timeout)
      ),
    ]);
    return { ...result, timestamp: new Date().toISOString(), durationMs: Date.now() - start };
  } catch (error) {
    return {
      status: 'unhealthy' as HealthStatus,
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      durationMs: Date.now() - start,
    };
  }
}

/** Run all registered checks in parallel (Promise.allSettled). */
export async function runAllChecks(): Promise<HealthReport> {
  const entries = Array.from(checks.entries());
  const timestamp = new Date().toISOString();

  const settled = await Promise.allSettled(
    entries.map(async ([name, check]) => {
      try {
        const result = await runCheck(check);
        return { name, result, error: null as Error | null };
      } catch (error) {
        return {
          name,
          result: {
            status: 'unhealthy' as HealthStatus,
            message: error instanceof Error ? error.message : String(error),
            timestamp,
            durationMs: 0,
          },
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    })
  );

  const results: Record<string, HealthCheckResult> = {};
  let overallStatus: HealthStatus = 'healthy';

  for (const item of settled) {
    if (item.status === 'rejected') {
      // Should not happen because we catch inside, but guard anyway
      const name = 'unknown';
      const result: HealthCheckResult = {
        status: 'unhealthy' as HealthStatus,
        message: item.reason instanceof Error ? item.reason.message : String(item.reason),
        timestamp,
        durationMs: 0,
      };
      results[name] = result;
      checkResults.set(name, result);
      overallStatus = 'unhealthy';
      continue;
    }

    const { name, result, error } = item.value;
    results[name] = result;
    checkResults.set(name, result);

    if (error) {
      overallStatus = 'unhealthy';
      continue;
    }

    const isCritical = checks.get(name)?.critical ?? false;
    if (isCritical && result.status === 'unhealthy') {
      overallStatus = 'unhealthy';
    } else if (overallStatus !== 'unhealthy' && result.status === 'degraded') {
      overallStatus = 'degraded';
    } else if (overallStatus === 'healthy' && result.status === 'unhealthy' && !isCritical) {
      overallStatus = 'degraded';
    }
  }

  return {
    status: overallStatus,
    timestamp,
    checks: results,
    uptimeMs: Date.now() - startTime,
    version,
  };
}

/** Get cached results (non-blocking) */
export function getCachedResults(): Record<string, HealthCheckResult> {
  const results: Record<string, HealthCheckResult> = {};
  for (const [name, result] of checkResults) {
    results[name] = result;
  }
  return results;
}

/** Liveness probe - process is alive */
export async function livenessCheck(): Promise<HealthReport> {
  return {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    checks: {
      process: {
        status: 'healthy',
        message: 'Process is running',
        timestamp: new Date().toISOString(),
        durationMs: 0,
      },
    },
    uptimeMs: Date.now() - startTime,
    version,
  };
}

/** Readiness probe - ready to serve traffic */
export async function readinessCheck(): Promise<HealthReport> {
  const report = await runAllChecks();
  // Ready if not unhealthy
  if (report.status === 'unhealthy') {
    report.status = 'unhealthy';
  }
  return report;
}

/** Start periodic health checks (for background monitoring) */
// Default 30s interval for periodic health checks
export function startPeriodicChecks(intervalMs: number = 30000): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void runAllChecks().then((report) => {
      eventEmitter.emit('health-check', report);
      if (report.status === 'unhealthy') {
        eventEmitter.emit('health-unhealthy', report);
      }
    });
  }, intervalMs);
}

/** Subscribe to health events */
export function onHealthEvent(
  event: 'health-check' | 'health-unhealthy',
  listener: (report: HealthReport) => void
): () => void {
  eventEmitter.on(event, listener);
  return () => eventEmitter.off(event, listener);
}

/** Default health checks for common dependencies */
export async function createDbHealthCheck(
  name: string,
  checkFn: () => Promise<boolean>
): Promise<HealthCheck> {
  return {
    name,
    critical: true,
    check: async () => {
      const start = Date.now();
      const ok = await checkFn();
      return {
        status: ok ? 'healthy' : 'unhealthy',
        message: ok ? 'Database connection OK' : 'Database connection failed',
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    },
  };
}

export async function createCacheHealthCheck(
  name: string,
  checkFn: () => Promise<boolean>
): Promise<HealthCheck> {
  return {
    name,
    critical: false,
    check: async () => {
      const start = Date.now();
      const ok = await checkFn();
      return {
        status: ok ? 'healthy' : 'degraded',
        message: ok ? 'Cache connection OK' : 'Cache connection degraded',
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    },
  };
}

export async function createExternalServiceHealthCheck(
  name: string,
  checkFn: () => Promise<boolean>,
  critical: boolean = false
): Promise<HealthCheck> {
  return {
    name,
    critical,
    check: async () => {
      const start = Date.now();
      const ok = await checkFn();
      return {
        status: ok ? 'healthy' : (critical ? 'unhealthy' : 'degraded'),
        message: ok ? `${name} OK` : `${name} unavailable`,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    },
  };
}

export default {
  registerHealthCheck,
  unregisterHealthCheck,
  runAllChecks,
  getCachedResults,
  livenessCheck,
  readinessCheck,
  startPeriodicChecks,
  onHealthEvent,
  createDbHealthCheck,
  createCacheHealthCheck,
  createExternalServiceHealthCheck,
};