// SPDX-License-Identifier: Apache-2.0
// F-10 (AUDIT.md): correlation ID E2E — requestId trong log phải SAME giữa
// các log của cùng một request (pre-fix: randomUUID per line — không correlate
// được gì). runWithRequestContext/currentRequestId + logger fallback +
// getCorrelationId validation (S10: validate external input — header injection).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { runWithRequestContext, currentRequestId } from './request-context.js';
import { getLogger, getCorrelationId } from './logger.js';

const UUID_RE = /^[0-9a-f-]{36}$/;

describe('runWithRequestContext / currentRequestId (F-10 unit)', () => {
  it('currentRequestId undefined outside a request context', () => {
    expect(currentRequestId()).toBeUndefined();
  });

  it('currentRequestId inside the context returns the requestId (async continuation giữ context)', async () => {
    const inner = runWithRequestContext('req-42', async () => {
      await Promise.resolve();
      return currentRequestId();
    });
    expect(await inner).toBe('req-42');
  });
});

describe('logger requestId correlation (F-10)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('log lines inside a request context share the request requestId', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    runWithRequestContext('req-shared', () => {
      getLogger('picro').info('msg-corr-1');
      getLogger('picro').info('msg-corr-2');
    });
    const lines = write.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('msg-corr-'));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      expect(JSON.parse(line).context.requestId).toBe('req-shared');
    }
  });

  it('outside the context: requestId vẫn có (random per line — hành vi cũ giữ nguyên)', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    getLogger('picro').info('msg-outside-corr');
    const lines = write.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('msg-outside-corr'));
    expect(lines.length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(lines[0]!).context.requestId).toMatch(UUID_RE);
  });
});

describe('getCorrelationId (F-10 — header validation, S10)', () => {
  it('accepts a valid X-Request-ID', () => {
    expect(getCorrelationId({ 'x-request-id': 'abc-123_XY.z' })).toBe('abc-123_XY.z');
  });

  it('fallback headers: x-correlation-id / x-trace-id', () => {
    expect(getCorrelationId({ 'x-correlation-id': 'corr-1' })).toBe('corr-1');
    expect(getCorrelationId({ 'x-trace-id': 'trace-1' })).toBe('trace-1');
  });

  it('duplicate headers → first value', () => {
    expect(getCorrelationId({ 'x-request-id': ['first-id', 'second'] })).toBe('first-id');
  });

  it('invalid headers (newline injection, empty, over-length) → generated UUID', () => {
    expect(getCorrelationId({ 'x-request-id': 'evil\r\nX-Injected: 1' })).toMatch(UUID_RE);
    expect(getCorrelationId({ 'x-request-id': '' })).toMatch(UUID_RE);
    expect(getCorrelationId({ 'x-request-id': 'x'.repeat(129) })).toMatch(UUID_RE);
  });

  it('missing → generated UUID', () => {
    expect(getCorrelationId({})).toMatch(UUID_RE);
  });
});