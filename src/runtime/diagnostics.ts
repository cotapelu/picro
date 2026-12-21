// SPDX-License-Identifier: Apache-2.0
/**
 * Diagnostics - System and runtime information collection
 *
 * Provides utilities to gather diagnostic information for:
 * - Debugging issues
 * - Performance profiling
 * - Support requests
 */

import { cpus, freemem, totalmem, arch, platform, release, version, hostname, networkInterfaces } from 'os';
import { existsSync, readFileSync, type Stats } from 'fs';
import { stat } from 'fs/promises';
import { join } from 'path';

// Named constants replacing magic numbers
const KILOBYTE = 1024;

/**
 * System information
 */
export interface SystemInfo {
  arch: string;
  platform: string;
  osRelease: string;
  nodeVersion: string;
  hostname: string;
  cpuModel: string;
  cpuCores: number;
  totalMemoryMB: number;
  freeMemoryMB: number;
  memoryUsageMB: number;
}

/**
 * Memory usage snapshot
 */
export interface MemoryInfo {
  rss: number; // Resident set size
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}

/**
 * Performance metrics
 */
export interface PerformanceMetrics {
  upTimeMS: number;
  cpuUsage: NodeJS.CpuUsage;
  eventLoopDelay: number;
}

/**
 * Get system information
 */
export function getSystemInfo(): SystemInfo {
  const cpusInfo = cpus();
  const totalMem = totalmem();
  const freeMem = freemem();

  return {
    arch: arch(),
    platform: platform(),
    osRelease: release(),
    nodeVersion: version(),
    hostname: hostname(),
    cpuModel: cpusInfo.length > 0 ? cpusInfo[0].model : 'Unknown',
    cpuCores: cpusInfo.length,
    totalMemoryMB: Math.round(totalMem / KILOBYTE / KILOBYTE),
    freeMemoryMB: Math.round(freeMem / KILOBYTE / KILOBYTE),
    memoryUsageMB: Math.round((totalMem - freeMem) / KILOBYTE / KILOBYTE),
  };
}

/**
 * Get current memory usage of this process
 */
export function getMemoryInfo(): MemoryInfo {
  const usage = process.memoryUsage();
  return {
    rss: usage.rss,
    heapTotal: usage.heapTotal,
    heapUsed: usage.heapUsed,
    external: usage.external,
    arrayBuffers: usage.arrayBuffers ?? 0,
  };
}

/**
 * Get network interfaces information
 */
export interface NetworkInterfaceInfo {
  interface: string;
  address: string;
  netmask?: string;
  family: 'IPv4' | 'IPv6';
  mac?: string;
  internal: boolean;
}

export function getNetworkInterfaces(): NetworkInterfaceInfo[] {
  const ifaces = networkInterfaces();
  const result: NetworkInterfaceInfo[] = [];
  for (const [iface, addresses] of Object.entries(ifaces)) {
    if (!addresses) continue;
    for (const addr of addresses) {
      if (addr.family === 'IPv4' || addr.family === 'IPv6') {
        result.push({
          interface: iface,
          address: addr.address,
          netmask: addr.netmask,
          family: addr.family,
          mac: addr.mac,
          internal: addr.internal,
        });
      }
    }
  }
  return result;
}

/**
 * Get performance metrics
 */
export function getPerformanceMetrics(): PerformanceMetrics {
  const start = process.cpuUsage();
  process.hrtime()

  // Approximate event loop delay (simple check)
  Date.now()
  if ((global as any).__setImmediateCallback) (global as any).__setImmediateCallback();

  return {
    upTimeMS: process.uptime() * 1000,
    cpuUsage: start,
    eventLoopDelay: 0, // Placeholder - would need proper measurement
  };
}

/**
 * Get file stats with error handling
 */
export async function getFileStats(filePath: string): Promise<Stats | null> {
  try {
    return await stat(filePath);
  } catch {
    return null;
  }
}

/**
 * Format file size for display
 */
export function formatFileSize(bytes: number): string {
  if (bytes < KILOBYTE) return bytes + ' B';
  if (bytes < KILOBYTE * KILOBYTE) return (bytes / KILOBYTE).toFixed(1) + ' KB';
  if (bytes < KILOBYTE * KILOBYTE * KILOBYTE) return (bytes / KILOBYTE / KILOBYTE).toFixed(1) + ' MB';
  return (bytes / KILOBYTE / KILOBYTE / KILOBYTE).toFixed(2) + ' GB';
}

/**
 * Check if running in development mode
 */
export function isDevelopment(): boolean {
  return process.env.NODE_ENV === 'development' ||
         process.env.PI_DEV === '1' ||
         process.argv.includes('--dev');
}

/**
 * Check if running in test mode
 */
export function isTest(): boolean {
  return process.env.NODE_ENV === 'test' ||
         process.argv.includes('--test') ||
         process.argv.includes('vitest');
}

/**
 * Collect comprehensive diagnostic information
 */
export function collectDiagnostics(): Record<string, unknown> {
  const mem = getMemoryInfo();
  const sys = getSystemInfo();
  const perf = getPerformanceMetrics();

  return {
    timestamp: new Date().toISOString(),
    environment: {
      NODE_ENV: process.env.NODE_ENV,
      PI_DEV: process.env.PI_DEV,
      TERM: process.env.TERM,
      TERM_PROGRAM: process.env.TERM_PROGRAM,
    },
    system: sys,
    process: {
      pid: process.pid,
      ppid: process.ppid,
      uid: process.getuid?.(),
      gid: process.getgid?.(),
      cwd: process.cwd(),
      execPath: process.execPath,
    },
    memory: {
      rssMB: Math.round(mem.rss / KILOBYTE / KILOBYTE),
      heapUsedMB: Math.round(mem.heapUsed / KILOBYTE / KILOBYTE),
      heapTotalMB: Math.round(mem.heapTotal / KILOBYTE / KILOBYTE),
    },
    performance: {
      upTimeMS: perf.upTimeMS,
      cpuUserMS: perf.cpuUsage.user,
      cpuSystemMS: perf.cpuUsage.system,
    },
    network: getNetworkInterfaces(),
    moduleInfo: {
      agentVersion: getPackageVersion() || 'unknown',
    },
  };
}

/**
 * Get package version from package.json
 */
function getPackageVersion(): string | null {
  try {
    const pkgPath = join(process.cwd(), 'package.json');
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      return pkg.version;
    }
  } catch {}
  return null;
}

/**
 * Generate a diagnostic report string
 */
export function generateDiagnosticReport(): string {
  const diag = collectDiagnostics() as any; // Cast for simplicity
  const lines: string[] = [];

  lines.push('=== Diagnostic Report ===');
  lines.push(`Generated: ${diag.timestamp}`);
  lines.push('');

  lines.push('--- Environment ---');
  Object.entries(diag.environment).forEach(([k, v]) => lines.push(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`));
  lines.push('');

  lines.push('--- System ---');
  lines.push(`OS: ${diag.system.platform} ${diag.system.osRelease} (${diag.system.arch})`);
  lines.push(`Node: ${diag.system.nodeVersion}`);
  lines.push(`Host: ${diag.system.hostname}`);
  lines.push(`CPU: ${diag.system.cpuModel} (${diag.system.cpuCores} cores)`);
  lines.push(`Memory: ${diag.system.memoryUsageMB}MB used / ${diag.system.totalMemoryMB}MB total`);

  if (diag.network && diag.network.length) {
    lines.push('Network Interfaces:');
    for (const iface of diag.network) {
      lines.push(`  ${iface.interface} (${iface.family}): ${iface.address}` + (iface.internal ? ' [internal]' : ''));
    }
  }
  lines.push('');

  lines.push('--- Process ---');
  lines.push(`PID: ${diag.process.pid}`);
  lines.push(`CWD: ${diag.process.cwd}`);
  lines.push('');

  lines.push('--- Memory ---');
  lines.push(`RSS: ${diag.memory.rssMB}MB`);
  lines.push(`Heap Used: ${diag.memory.heapUsedMB}MB / ${diag.memory.heapTotalMB}MB`);
  lines.push('');

  lines.push('--- Uptime ---');
  lines.push(`Up: ${(diag.performance.upTimeMS / 1000).toFixed(1)}s`);
  lines.push('');

  return lines.join('\n');
}
