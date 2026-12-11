// SPDX-License-Identifier: Apache-2.0
/**
 * Integration tests for find tool (find files by glob pattern via fd)
 * Uses real `fd` binary and a real temp directory — deterministic, no mocking.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { findTool, createFindToolDefinition } from './find-tool.js';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'find-tool-test-'));
  writeFileSync(join(tmpDir, 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(tmpDir, 'b.ts'), 'export const b = 2;\n');
  writeFileSync(join(tmpDir, 'c.txt'), 'hello world\n');
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('Find Tool Definition', () => {
  it('should create definition with correct schema', () => {
    const def = createFindToolDefinition(tmpDir);

    expect(def.name).toBe('find');
    expect(def.description).toContain('glob pattern');
    expect(def.schema).toBeDefined();
    expect(def.schema.required).toContain('pattern');
    expect(def.execute).toBeDefined();
  });

  it('should have prompt snippet and guides', () => {
    const def = createFindToolDefinition(tmpDir);

    expect(def.promptSnippet).toContain('find');
    expect(def.promptGuides).toBeDefined();
    expect(def.promptGuides?.length).toBeGreaterThan(0);
  });
});

describe('Find Tool - Schema Validation', () => {
  it('should have required properties in schema', () => {
    const def = createFindToolDefinition(tmpDir);

    expect(def.schema.type).toBe('object');
    expect(def.schema.properties).toBeDefined();
    expect(def.schema.properties.pattern).toBeDefined();
    expect(def.schema.properties.pattern.type).toBe('string');
    expect(def.schema.properties.path).toBeDefined();
    expect(def.schema.properties.path.type).toBe('string');
    expect(def.schema.properties.limit).toBeDefined();
    expect(def.schema.properties.limit.type).toBe('number');
  });
});

describe('Find Tool - execute (createFindToolDefinition)', () => {
  it('should resolve with matching files via execute', async () => {
    const def = createFindToolDefinition(tmpDir);
    const result = await def.execute({ pattern: '*.ts' });

    expect(result.details?.resultCount).toBe(2);
    expect(result.content[0].text).toContain('a.ts');
    expect(result.content[0].text).toContain('b.ts');
  });

  it('should resolve with no-match message via execute', async () => {
    const def = createFindToolDefinition(tmpDir);
    const result = await def.execute({ pattern: '*.rs' });

    expect(result.details?.resultCount).toBe(0);
    expect(result.content[0].text).toContain('No files found matching pattern');
  });

  it('should propagate path-not-found error via execute', async () => {
    const def = createFindToolDefinition(tmpDir);
    await expect(def.execute({ pattern: '*.ts', path: 'missing-dir' })).rejects.toThrow('Path not found');
  });
});

describe('Find Tool - findTool function', () => {
  it('should return matching file paths', async () => {
    const result = await findTool({ pattern: '*.ts' }, tmpDir);

    expect(result.details?.resultCount).toBe(2);
    expect(result.content[0].text).toContain('a.ts');
    expect(result.content[0].text).toContain('b.ts');
    expect(result.content[0].text).not.toContain('c.txt');
  });

  it('should return "No files found matching pattern" when no matches', async () => {
    const result = await findTool({ pattern: '*.rs' }, tmpDir);

    expect(result.details?.resultCount).toBe(0);
    expect(result.content[0].text).toContain('No files found matching pattern');
  });

  it('should truncate output when resultCount exceeds limit', async () => {
    for (let i = 1; i <= 150; i++) {
      writeFileSync(join(tmpDir, `file${i}.ts`), `export const f${i} = ${i};\n`);
    }
    const result = await findTool({ pattern: '*.ts', limit: 5 }, tmpDir);

    // fd --max-results 5 caps output to 5 lines, so resultCount = 5 (actual output lines)
    expect(result.details?.resultCount).toBe(5);
    expect(result.content[0].text).toContain('[5 files found, showing first 5.]');
    const matchLines = result.content[0].text.split('\n').filter((l) => l.includes('.ts'));
    expect(matchLines.length).toBe(5);
  });

  it('should use custom limit when provided', async () => {
    const result = await findTool({ pattern: '*.ts', limit: 1 }, tmpDir);

    // fd --max-results 1 caps output to 1 line, so resultCount reflects actual output
    expect(result.details?.resultCount).toBe(1);
    expect(result.content[0].text.split('\n').filter((l) => l.includes('.ts')).length).toBe(1);
  });

  it('should throw when path not found', async () => {
    await expect(findTool({ pattern: '*.ts' }, join(tmpDir, 'does-not-exist')))
      .rejects.toThrow('Path not found');
  });
});
