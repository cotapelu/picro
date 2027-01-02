// SPDX-License-Identifier: Apache-2.0
// F-10 (AUDIT.md): X-Request-ID echo ở tầng HTTP — request vào mang ID hợp lệ
// → response echo cùng ID; thiếu/sai → sinh UUID (pre-fix: không có header nào).
import { describe, it, expect, afterEach } from 'vitest';
import { HttpServer } from './http-server.js';

const UUID_RE = /^[0-9a-f-]{36}$/;

let server: HttpServer | null = null;

afterEach(() => {
  server?.stop();
  server = null;
});

async function startWith(): Promise<number> {
  server = new HttpServer({
    port: 0,
    host: '127.0.0.1',
    runtime: {} as any,
    controller: {
      getStatus: () => ({ model: 'm', tokens: '0/0', cwd: '.', isProcessing: false }),
    } as any,
    authToken: 'test-token',
  });
  await server.start();
  return (server as any).server.address().port as number;
}

describe('F-10 X-Request-ID echo (HTTP)', () => {
  it('echoes a valid incoming X-Request-ID', async () => {
    const port = await startWith();
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { 'X-Request-ID': 'req-echo-1' },
    });
    expect(res.headers.get('x-request-id')).toBe('req-echo-1');
  });

  it('generates one when missing', async () => {
    const port = await startWith();
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.headers.get('x-request-id')).toMatch(UUID_RE);
  });

  it('invalid incoming ID (over-length) → generated UUID, không echo lại garbage', async () => {
    const port = await startWith();
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { 'X-Request-ID': 'x'.repeat(200) },
    });
    expect(res.headers.get('x-request-id')).toMatch(UUID_RE);
  });

  it('401 response vẫn mang X-Request-ID (request id cho mọi response)', async () => {
    const port = await startWith();
    const res = await fetch(`http://127.0.0.1:${port}/api/state`);
    expect(res.status).toBe(401);
    expect(res.headers.get('x-request-id')).toMatch(UUID_RE);
  });
});