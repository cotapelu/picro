// SPDX-License-Identifier: Apache-2.0
// F-10 (AUDIT.md): /health phải reflect REAL state (AGENTS.md §10 + S12:
// "health checks must reflect REAL state"). Pre-fix: /health luôn 200 kể cả
// khi core hỏng (static) — probe không phát hiện được backend chết.
// RED trước fix: /health broken → vẫn 200; /health/live, /health/ready chưa có.
import { describe, it, expect, afterEach } from 'vitest';
import { HttpServer } from './http-server.js';

let server: HttpServer | null = null;

afterEach(() => {
  server?.stop();
  server = null;
});

function startServerWith(controller: unknown): Promise<number> {
  server = new HttpServer({
    port: 0,
    host: '127.0.0.1',
    runtime: {} as any,
    controller: controller as any,
    authToken: 'test-token',
  });
  return server.start().then(() => (server as any).server.address().port as number);
}

const healthyController = () => ({
  getStatus: () => ({ model: 'm', tokens: '0/0', cwd: '.', isProcessing: false }),
});

const brokenController = () => ({
  getStatus: () => {
    throw new Error('controller disposed');
  },
});

describe('F-10 /health real state', () => {
  it('/health → 200 + checks when healthy (backward-compatible shape)', async () => {
    const port = await startServerWith(healthyController());
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe('ok');
    expect(typeof json.timestamp).toBe('number');
    expect(json.checks).toBeDefined();
  });

  it('/health → 503 when core is broken (honest signal, không static 200)', async () => {
    const port = await startServerWith(brokenController());
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.status).toBe('error');
    expect(json.checks.controller).toContain('controller disposed');
  });

  it('/health/live → 200 even when core is broken (liveness ≠ readiness)', async () => {
    const port = await startServerWith(brokenController());
    const res = await fetch(`http://127.0.0.1:${port}/health/live`);
    expect(res.status).toBe(200);
  });

  it('/health/ready → 503 when broken (ready = check thật)', async () => {
    const port = await startServerWith(brokenController());
    const res = await fetch(`http://127.0.0.1:${port}/health/ready`);
    expect(res.status).toBe(503);
  });

  it('/health remains auth-exempt (không token → 200/503 chứ không 401)', async () => {
    const port = await startServerWith(healthyController());
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).not.toBe(401);
  });
});