// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for grep-tool.ts
 *
 * Runs against the real `rg` (ripgrep) binary.
 * Uses tmpdir fixtures so no repo files are touched.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grepTool, createGrepToolDefinition } from './grep-tool.js';

function makeFixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'grep-tool-test-'));
  writeFileSync(join(dir, 'a.ts'), 'export const TODO = 1;\nconst x = 2;\n');
  writeFileSync(join(dir, 'b.txt'), 'todo item here\nother line\n');
  writeFileSync(join(dir, 'c.log'), 'ERROR: something failed\nWARN: be careful\n');
  const subDir = join(dir, 'sub');
  mkdirSync(subDir, { recursive: true });
  writeFileSync(join(subDir, 'd.ts'), '// TODO: fix this later\n');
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

describe('grepTool', () => {
  beforeEach(() => {
    fixtureDir = makeFixtureDir();
  });

  afterEach(() => {
    cleanup(fixtureDir);
  });

  it('returns matching lines for a pattern', async () => {
    const result = await grepTool({ pattern: 'TODO', path: fixtureDir }, fixtureDir);

    expect(result.content).toHaveLength(1);
    const text = result.content[0].text;
    expect(text).toContain('TODO');
    expect(result.details?.matchCount).toBeGreaterThanOrEqual(2);
  });

  it('returns "No matches found" when nothing matches', async () => {
    const result = await grepTool({ pattern: 'ZZZNONEXISTENT', path: fixtureDir }, fixtureDir);

    expect(result.content).toHaveLength(1);
    expect(result.content[0].text).toBe('No matches found');
    expect(result.details?.matchCount).toBe(0);
  });

  it('limits results to `limit`', async () => {
    // Create 5 extra files each containing ONE 'TODO' to exceed limit
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(fixtureDir, `extra-${i}.ts`), 'TODO\n');
    }

    const result = await grepTool({ pattern: 'TODO', path: fixtureDir, limit: 3 }, fixtureDir);

    expect(result.details?.matchCount).toBeGreaterThanOrEqual(3);
    // Output truncated to first `limit` matches
    const lines = result.content[0].text.split('\n').filter(Boolean);
    expect(lines.length).toBeLessThanOrEqual(3);
  });

  it('defaults path to "." when not provided', async () => {
    const result = await grepTool({ pattern: 'TODO' }, fixtureDir);

    expect(result.content).toHaveLength(1);
    expect(result.content[0].text).toContain('TODO');
  });

  it('supports ignoreCase', async () => {
    const lower = await grepTool({ pattern: 'todo', path: fixtureDir, ignoreCase: true }, fixtureDir);
    const upper = await grepTool({ pattern: 'TODO', path: fixtureDir, ignoreCase: true }, fixtureDir);

    expect(lower.details?.matchCount).toBeGreaterThan(0);
    expect(upper.details?.matchCount).toBe(lower.details?.matchCount);
  });

  it('supports literal search', async () => {
    // Pattern with regex metacharacter treated literally
    const result = await grepTool({ pattern: 'ERROR:', path: fixtureDir, literal: true }, fixtureDir);

    expect(result.details?.matchCount).toBeGreaterThanOrEqual(1);
    expect(result.content[0].text).toContain('ERROR:');
  });

  it('supports glob filter', async () => {
    const result = await grepTool({ pattern: 'TODO', path: fixtureDir, glob: '*.ts' }, fixtureDir);

    const text = result.content[0].text;
    expect(text).toContain('TODO');
    // Should not include .txt file matches
    expect(text).not.toContain('b.txt');
  });

  it('supports context lines', async () => {
    const result = await grepTool({ pattern: 'failed', path: fixtureDir, context: 1 }, fixtureDir);

    const text = result.content[0].text;
    expect(text).toContain('failed');
  });
});

describe('createGrepToolDefinition', () => {
  beforeEach(() => {
    fixtureDir = makeFixtureDir();
  });

  afterEach(() => {
    cleanup(fixtureDir);
  });

  it('returns a tool definition with name "grep"', () => {
    const def = createGrepToolDefinition(fixtureDir);

    expect(def.name).toBe('grep');
    expect(def.description).toContain('Search');
    expect(def.readOnly).toBe(true);
    expect(def.promptSnippet).toContain('grep');
    expect(def.parameters).toBeDefined();
    expect(def.parameters.required).toContain('pattern');
  });

  it('execute calls grepTool', async () => {
    const def = createGrepToolDefinition(fixtureDir);
    const result = await (def as any).execute({ pattern: 'TODO', path: fixtureDir }, {} as any);

    expect(result.content).toHaveLength(1);
    expect(result.content[0].text).toContain('TODO');
  });

  it('execute returns empty when no match', async () => {
    const def = createGrepToolDefinition(fixtureDir);
    const result = await (def as any).execute({ pattern: 'ZZZNONEXISTENT', path: fixtureDir }, {} as any);

    expect(result.content[0].text).toBe('No matches found');
  });
});
