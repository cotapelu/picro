// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for find-tool.ts
 *
 * Runs against the real `fd` binary (available in this environment).
 * Uses tmpdir fixtures so no repo files are touched.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findTool, createFindToolDefinition } from './find-tool.js';

function makeFixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'find-tool-test-'));
  writeFileSync(join(dir, 'alpha.ts'), 'export const a = 1;\n');
  writeFileSync(join(dir, 'beta.ts'), 'export const b = 2;\n');
  writeFileSync(join(dir, 'gamma.txt'), 'plain text\n');
  const subDir = join(dir, 'sub');
  mkdirSync(subDir, { recursive: true });
  writeFileSync(join(subDir, 'nested.ts'), 'export const n = 3;\n');
  return dir;
}

function cleanup(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

let fixtureDir: string;

describe('findTool', () => {
  beforeEach(() => {
    fixtureDir = makeFixtureDir();
  });

  afterEach(() => {
    cleanup(fixtureDir);
  });

  it('returns matching files for a glob pattern', async () => {
    const result = await findTool({ pattern: '*.ts', path: fixtureDir }, fixtureDir);

    expect(result.content).toHaveLength(1);
    const text = result.content[0].text;
    expect(text).toContain('alpha.ts');
    expect(text).toContain('beta.ts');
    expect(text).not.toContain('gamma.txt');
    expect(result.details?.resultCount).toBeGreaterThanOrEqual(2);
  });

  it('returns "No files found" when pattern matches nothing', async () => {
    const result = await findTool({ pattern: '*.rs', path: fixtureDir }, fixtureDir);

    expect(result.content).toHaveLength(1);
    expect(result.content[0].text).toBe('No files found matching pattern');
    expect(result.details?.resultCount).toBe(0);
  });

  it('limits results to `limit`', async () => {
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(fixtureDir, `extra-${i}.ts`), 'x\n');
    }

    const result = await findTool({ pattern: '*.ts', path: fixtureDir, limit: 3 }, fixtureDir);

    expect(result.details?.resultCount).toBe(3);
  });

  it('defaults path to "." when not provided', async () => {
    const result = await findTool({ pattern: '*.ts' }, fixtureDir);

    expect(result.content).toHaveLength(1);
    expect(result.content[0].text).toContain('alpha.ts');
  });

  it('finds files in subdirectories', async () => {
    const result = await findTool({ pattern: '*.ts', path: fixtureDir }, fixtureDir);

    const text = result.content[0].text;
    expect(text).toContain('nested.ts');
  });
});

describe('createFindToolDefinition', () => {
  beforeEach(() => {
    fixtureDir = makeFixtureDir();
  });

  afterEach(() => {
    cleanup(fixtureDir);
  });

  it('returns a tool definition with name "find"', () => {
    const def = createFindToolDefinition(fixtureDir);

    expect(def.name).toBe('find');
    expect(def.description).toContain('Find');
    expect(def.readOnly).toBe(true);
    expect(def.promptSnippet).toContain('find');
    expect(def.schema).toBeDefined();
    expect(def.schema.required).toContain('pattern');
  });

  it('execute calls findTool', async () => {
    const def = createFindToolDefinition(fixtureDir);
    const result = await (def as any).execute({ pattern: '*.ts', path: fixtureDir }, {} as any);

    expect(result.content).toHaveLength(1);
    expect(result.content[0].text).toContain('alpha.ts');
  });

  it('execute returns empty when no match', async () => {
    const def = createFindToolDefinition(fixtureDir);
    const result = await (def as any).execute({ pattern: '*.rs', path: fixtureDir }, {} as any);

    expect(result.content[0].text).toBe('No files found matching pattern');
  });
});
