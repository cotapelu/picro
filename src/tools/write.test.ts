// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for Write Tool.
 *
 * Covers the rustc-grade contract: Result<T, E> (no throw for recoverable
 * failures), AbortSignal propagation, per-path mutation queue, and
 * pluggable WriteOperations.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createWriteToolDefinition } from './write.js';
import type { Result, WriteToolError } from './write.js';

function setupTestEnv() {
  const testCwd = join(tmpdir(), `picro-write-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(testCwd, { recursive: true });
  return testCwd;
}

function cleanupTestEnv(testCwd: string) {
  try {
    rmSync(testCwd, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

/** Helper: consume a Result and assert it is ok. */
function expectOk<T>(result: Result<T, WriteToolError>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(`Expected ok, got error: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** Helper: consume a Result and assert it is an error with a given code. */
function expectErrorCode(result: Result<unknown, WriteToolError>, code: WriteToolError['code']) {
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error(`Expected error code ${code}, got ok`);
  }
  expect(result.error.code).toBe(code);
}

describe('Write Tool - Result contract', () => {
  let testCwd: string;

  beforeEach(() => {
    testCwd = setupTestEnv();
  });

  afterEach(() => {
    cleanupTestEnv(testCwd);
  });

  it('returns Result, never throws, for a successful write', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const result = await writeTool.execute({ path: 'ok.txt', content: 'Hello' });

    expect(result.ok).toBe(true);
    const value = expectOk(result);
    expect(value.success).toBe(true);
    expect(value.path).toBe('ok.txt');
    expect(value.bytesWritten).toBe(5);
    expect(readFileSync(join(testCwd, 'ok.txt'), 'utf8')).toBe('Hello');
  });

  it('returns Result error instead of throwing for path outside cwd', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const result = await writeTool.execute({ path: '../outside.txt', content: 'bad' });

    expectErrorCode(result, 'path-outside-cwd');
    // Must not throw.
    expect(result.ok).toBe(false);
  });
});

describe('Write Tool - Path security', () => {
  let testCwd: string;

  beforeEach(() => {
    testCwd = setupTestEnv();
  });

  afterEach(() => {
    cleanupTestEnv(testCwd);
  });

  it('rejects relative path traversal with ..', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const result = await writeTool.execute({ path: '../../etc/passwd', content: 'x' });
    expectErrorCode(result, 'path-outside-cwd');
  });

  it('rejects absolute path outside cwd', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const outside = join(testCwd, '..', 'outside.txt');
    const result = await writeTool.execute({ path: outside, content: 'x' });
    expectErrorCode(result, 'path-outside-cwd');
  });

  it('writes inside cwd normally', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const result = await writeTool.execute({ path: 'inside.txt', content: 'safe' });
    const value = expectOk(result);
    expect(value.success).toBe(true);
    expect(existsSync(join(testCwd, 'inside.txt'))).toBe(true);
  });
});

describe('Write Tool - Filesystem behavior', () => {
  let testCwd: string;

  beforeEach(() => {
    testCwd = setupTestEnv();
  });

  afterEach(() => {
    cleanupTestEnv(testCwd);
  });

  it('creates parent directories automatically (createDirs default true)', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const result = await writeTool.execute({ path: 'a/b/c/deep.txt', content: 'deep' });
    const value = expectOk(result);
    expect(value.success).toBe(true);
    expect(readFileSync(join(testCwd, 'a', 'b', 'c', 'deep.txt'), 'utf8')).toBe('deep');
  });

  it('createDirs=false fails when parent directory is missing', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const result = await writeTool.execute({
      path: 'missing-dir/file.txt',
      content: 'x',
      createDirs: false,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('io-failure');
    }
  });

  it('appends to existing file instead of overwriting', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    await writeTool.execute({ path: 'append.txt', content: 'First' });
    const result = await writeTool.execute({ path: 'append.txt', content: ' Second', append: true });

    expectOk(result);
    expect(readFileSync(join(testCwd, 'append.txt'), 'utf8')).toBe('First Second');
  });

  it('overwrites file when append is false', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    await writeTool.execute({ path: 'overwrite.txt', content: 'Old' });
    const result = await writeTool.execute({ path: 'overwrite.txt', content: 'New' });

    expectOk(result);
    expect(readFileSync(join(testCwd, 'overwrite.txt'), 'utf8')).toBe('New');
  });

  it('writes empty content with bytesWritten 0', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const result = await writeTool.execute({ path: 'empty.txt', content: '' });

    const value = expectOk(result);
    expect(value.bytesWritten).toBe(0);
    expect(readFileSync(join(testCwd, 'empty.txt'), 'utf8')).toBe('');
  });

  it('counts multi-byte UTF-8 bytes correctly', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const content = 'Xin chào 👋';
    const result = await writeTool.execute({ path: 'unicode.txt', content });

    const value = expectOk(result);
    expect(value.bytesWritten).toBe(Buffer.byteLength(content, 'utf8'));
    expect(readFileSync(join(testCwd, 'unicode.txt'), 'utf8')).toBe(content);
  });

  it('is idempotent when target directory already exists', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    mkdirSync(join(testCwd, 'existing'), { recursive: true });
    const result = await writeTool.execute({ path: 'existing/file.txt', content: 'again' });

    const value = expectOk(result);
    expect(value.success).toBe(true);
  });
});

describe('Write Tool - AbortSignal', () => {
  let testCwd: string;

  beforeEach(() => {
    testCwd = setupTestEnv();
  });

  afterEach(() => {
    cleanupTestEnv(testCwd);
  });

  it('returns aborted error when signal is already aborted before start', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const controller = new AbortController();
    controller.abort();

    const result = await writeTool.execute({ path: 'aborted.txt', content: 'x' }, controller.signal);

    expectErrorCode(result, 'aborted');
    expect(existsSync(join(testCwd, 'aborted.txt'))).toBe(false);
  });

  it('ignores write when signal aborts before execution (no file created)', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const controller = new AbortController();
    controller.abort();

    const result = await writeTool.execute(
      { path: 'no-file.txt', content: 'should-not-exist' },
      controller.signal,
    );

    expectErrorCode(result, 'aborted');
    expect(existsSync(join(testCwd, 'no-file.txt'))).toBe(false);
  });
});

describe('Write Tool - Concurrency / mutation queue', () => {
  let testCwd: string;

  beforeEach(() => {
    testCwd = setupTestEnv();
  });

  afterEach(() => {
    cleanupTestEnv(testCwd);
  });

  it('serialises concurrent writes to the same file without lost updates', async () => {
    const writeTool = createWriteToolDefinition(testCwd);
    const count = 20;

    // Fire 20 concurrent writes to the same path with different contents.
    const promises = Array.from({ length: count }, (_, i) =>
      writeTool.execute({ path: 'concurrent.txt', content: `batch-${i}\n` }),
    );

    const results = await Promise.all(promises);

    // Every call must return a Result (none thrown).
    for (const r of results) {
      expect(r.ok).toBe(true);
    }

    // The file must contain exactly one complete batch, not a torn/interleaved write.
    const final = readFileSync(join(testCwd, 'concurrent.txt'), 'utf8');
    const expected = new RegExp(`^batch-\\d+\\n$`);
    expect(expected.test(final)).toBe(true);
  });

  it('writes to different paths in parallel independently', async () => {
    const writeTool = createWriteToolDefinition(testCwd);

    const results = await Promise.all([
      writeTool.execute({ path: 'p1.txt', content: 'one' }),
      writeTool.execute({ path: 'p2.txt', content: 'two' }),
      writeTool.execute({ path: 'sub/p3.txt', content: 'three' }),
    ]);

    for (const r of results) {
      const v = expectOk(r);
      expect(v.success).toBe(true);
    }

    expect(readFileSync(join(testCwd, 'p1.txt'), 'utf8')).toBe('one');
    expect(readFileSync(join(testCwd, 'p2.txt'), 'utf8')).toBe('two');
    expect(readFileSync(join(testCwd, 'sub', 'p3.txt'), 'utf8')).toBe('three');
  });
});

describe('Write Tool - Pluggable WriteOperations', () => {
  let testCwd: string;

  beforeEach(() => {
    testCwd = setupTestEnv();
  });

  afterEach(() => {
    cleanupTestEnv(testCwd);
  });

  it('propagates writeFile failure as io-failure Result instead of throwing', async () => {
    const failingOps = {
      mkdir: vi.fn().mockResolvedValue(undefined),
      writeFile: vi.fn().mockRejectedValue(new Error('disk full')),
    };

    const writeTool = createWriteToolDefinition(testCwd, { operations: failingOps });
    const result = await writeTool.execute({ path: 'fail.txt', content: 'x' });

    expectErrorCode(result, 'io-failure');
    expect(failingOps.mkdir).toHaveBeenCalled();
    expect(failingOps.writeFile).toHaveBeenCalled();
  });

  it('propagates mkdir failure as io-failure Result', async () => {
    const failingOps = {
      mkdir: vi.fn().mockRejectedValue(new Error('permission denied')),
      writeFile: vi.fn().mockResolvedValue(undefined),
    };

    const writeTool = createWriteToolDefinition(testCwd, { operations: failingOps });
    const result = await writeTool.execute({ path: 'deep/fail.txt', content: 'x' });

    expectErrorCode(result, 'io-failure');
    expect(failingOps.mkdir).toHaveBeenCalled();
    expect(failingOps.writeFile).not.toHaveBeenCalled();
  });

  it('calls custom writeFile with correct flag for append mode', async () => {
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const mkdir = vi.fn().mockResolvedValue(undefined);

    const writeTool = createWriteToolDefinition(testCwd, { operations: { mkdir, writeFile } });
    await writeTool.execute({ path: 'flag.txt', content: 'x', append: true });

    expect(writeFile).toHaveBeenCalledWith(
      expect.stringContaining('flag.txt'),
      'x',
      'a',
    );
  });

  it('calls custom writeFile with write flag for overwrite mode', async () => {
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const mkdir = vi.fn().mockResolvedValue(undefined);

    const writeTool = createWriteToolDefinition(testCwd, { operations: { mkdir, writeFile } });
    await writeTool.execute({ path: 'flag.txt', content: 'x' });

    expect(writeFile).toHaveBeenCalledWith(
      expect.stringContaining('flag.txt'),
      'x',
      'w',
    );
  });
});
