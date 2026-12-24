// SPDX-License-Identifier: Apache-2.0
/**
 * Integration tests for grep tool (search file contents via ripgrep)
 * Uses real `rg` binary and a real temp directory — deterministic, no mocking.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { grepTool, createGrepToolDefinition } from './grep-tool.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'grep-tool-test-'));
  writeFileSync(join(tmpDir, 'a.ts'), 'console.log("TODO: fix me");\nconst x = 1;\n');
  writeFileSync(join(tmpDir, 'b.ts'), 'console.log("todo: lowercase");\nconst y = 2;\n');
  writeFileSync(join(tmpDir, 'c.txt'), 'nothing here\n');
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('Grep Tool Definition', () => {
  it('should create definition with correct schema', () => {
    const def = createGrepToolDefinition(tmpDir);

    expect(def.name).toBe('grep');
    expect(def.description).toContain('pattern');
    expect(def.parameters).toBeDefined();
    expect(def.parameters.required).toContain('pattern');
    expect(def.execute).toBeDefined();
  });

  it('should have prompt snippet and guides', () => {
    const def = createGrepToolDefinition(tmpDir);

    expect(def.promptSnippet).toContain('grep');
    expect(def.promptGuides).toBeDefined();
    expect(def.promptGuides?.length).toBeGreaterThan(0);
  });
});

describe('Grep Tool - Schema Validation', () => {
  it('should have required properties in schema', () => {
    const def = createGrepToolDefinition(tmpDir);

    expect(def.parameters.type).toBe('object');
    expect(def.parameters.properties).toBeDefined();
    expect(def.parameters.properties.pattern).toBeDefined();
    expect(def.parameters.properties.pattern.type).toBe('string');
    expect(def.parameters.properties.path).toBeDefined();
    expect(def.parameters.properties.path.type).toBe('string');
    expect(def.parameters.properties.glob).toBeDefined();
    expect(def.parameters.properties.glob.type).toBe('string');
    expect(def.parameters.properties.ignoreCase).toBeDefined();
    expect(def.parameters.properties.ignoreCase.type).toBe('boolean');
    expect(def.parameters.properties.literal).toBeDefined();
    expect(def.parameters.properties.literal.type).toBe('boolean');
    expect(def.parameters.properties.context).toBeDefined();
    expect(def.parameters.properties.context.type).toBe('number');
    expect(def.parameters.properties.limit).toBeDefined();
    expect(def.parameters.properties.limit.type).toBe('number');
  });
});

describe('Grep Tool - execute (createGrepToolDefinition)', () => {
  it('should resolve with matches via execute', async () => {
    const def = createGrepToolDefinition(tmpDir);
    const result = await def.execute({ pattern: 'TODO' });

    expect(result.details?.matchCount).toBe(1);
    expect(result.content[0].text).toContain('a.ts:1:');
  });

  it('should resolve with no-match message via execute', async () => {
    const def = createGrepToolDefinition(tmpDir);
    const result = await def.execute({ pattern: 'ZZZNONEXISTENT' });

    expect(result.details?.matchCount).toBe(0);
    expect(result.content[0].text).toContain('No matches found');
  });

  it('should propagate path-not-found error via execute', async () => {
    const def = createGrepToolDefinition(tmpDir);
    await expect(def.execute({ pattern: 'TODO', path: 'missing-dir' })).rejects.toThrow('Path not found');
  });
});

describe('Grep Tool - grepTool function', () => {
  it('should return matches with file path and line number', async () => {
    const result = await grepTool({ pattern: 'TODO' }, tmpDir);

    expect(result.details?.matchCount).toBe(1);
    expect(result.content[0].text).toContain('a.ts:1: console.log("TODO: fix me")');
  });

  it('should ignore case when ignoreCase is true', async () => {
    const result = await grepTool({ pattern: 'todo', ignoreCase: true }, tmpDir);

    expect(result.details?.matchCount).toBe(2);
    expect(result.content[0].text).toContain('a.ts:1:');
    expect(result.content[0].text).toContain('b.ts:1:');
  });

  it('should treat pattern as literal when literal is true', async () => {
    const result = await grepTool({ pattern: '.', literal: true }, tmpDir);

    // '.' matches the literal dot in "console.log" on a.ts and b.ts, not c.txt
    expect(result.details?.matchCount).toBe(2);
    expect(result.content[0].text).toContain('a.ts:');
    expect(result.content[0].text).toContain('b.ts:');
    expect(result.content[0].text).not.toContain('c.txt:');
  });

  it('should filter by glob when glob is provided', async () => {
    const result = await grepTool({ pattern: 'TODO', glob: '*.txt' }, tmpDir);

    expect(result.details?.matchCount).toBe(0);
    expect(result.content[0].text).toContain('No matches found');
  });

  it('should return "No matches found" when no matches', async () => {
    const result = await grepTool({ pattern: 'ZZZNONEXISTENT' }, tmpDir);

    expect(result.details?.matchCount).toBe(0);
    expect(result.content[0].text).toContain('No matches found');
  });

  it('should truncate output when matchCount exceeds limit', async () => {
    for (let i = 1; i <= 150; i++) {
      writeFileSync(join(tmpDir, `f${i}.txt`), `match line ${i}\n`);
    }
    const result = await grepTool({ pattern: 'match', limit: 5 }, tmpDir);

    expect(result.details?.matchCount).toBe(150);
    expect(result.content[0].text).toContain('[150 matches found, showing first 5.');
    // Truncation active: output capped to `limit` lines (rg may emit begin/match/end JSON lines).
    const matchLines = result.content[0].text.split('\n').filter((l) => l.includes('.txt:'));
    expect(matchLines.length).toBeGreaterThanOrEqual(1);
    expect(matchLines.length).toBeLessThanOrEqual(5);
  });

  it('should pass context flag', async () => {
    const result = await grepTool({ pattern: 'TODO', context: 1 }, tmpDir);

    expect(result.details?.matchCount).toBe(1);
  });

  it('should throw when path not found', async () => {
    await expect(grepTool({ pattern: 'TODO' }, join(tmpDir, 'does-not-exist')))
      .rejects.toThrow('Path not found');
  });
});
