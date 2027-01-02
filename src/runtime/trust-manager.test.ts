// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for trust-manager.ts
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  normalizeCwd,
  findNearestTrustEntry,
  readTrustFile,
  writeTrustFile,
  hasProjectConfigDir,
  hasProjectTrustInputs,
  ProjectTrustStore,
} from './trust-manager.js';
import { existsSync, readFileSync, unlinkSync, mkdirSync, writeFileSync, rmSync, realpathSync, mkdtempSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';

function createTempAgentDir(data: Record<string, boolean | null> = {}): { agentDir: string; trustPath: string } {
  const dir = join(tmpdir(), '.picro-trust-test');
  mkdirSync(dir, { recursive: true });
  const agentDir = join(dir, `agent-${Date.now()}-${Math.random()}`);
  mkdirSync(agentDir, { recursive: true });
  const trustPath = join(agentDir, 'trust.json');
  writeFileSync(trustPath, JSON.stringify(data, null, 2));
  return { agentDir, trustPath };
}

describe('normalizeCwd', () => {
  // F-33: canonicalize qua realpathSync; fallback nguyên văn khi không resolve được.
  it('falls back to the input path when it cannot be resolved', () => {
    expect(normalizeCwd('/home/user/project')).toBe('/home/user/project');
    expect(normalizeCwd('./no-such-dir-xyz')).toBe('./no-such-dir-xyz');
    // Guard: realpathSync('') === cwd trên Node — empty input phải giữ nguyên,
    // không được map sang cwd (tránh garbage input mint trust-key).
    expect(normalizeCwd('')).toBe('');
  });

  it('resolves an existing path to its real absolute form', () => {
    expect(normalizeCwd('.')).toBe(realpathSync('.'));
  });

  it('maps a symlink and its target to the same key (F-33)', () => {
    const base = mkdtempSync(join(tmpdir(), 'picro-trust-norm-'));
    const realDir = join(base, 'real');
    const linkDir = join(base, 'link');
    mkdirSync(realDir);
    symlinkSync(realDir, linkDir, 'dir');
    try {
      expect(normalizeCwd(linkDir)).toBe(normalizeCwd(realDir));
      expect(normalizeCwd(linkDir)).toBe(realpathSync(realDir));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('findNearestTrustEntry', () => {
  it('should return exact match when found', () => {
    const data = { '/home/user/project': true };
    expect(findNearestTrustEntry(data, '/home/user/project')).toEqual({ path: '/home/user/project', decision: true });
    expect(findNearestTrustEntry(data, '/home/user/project')).toEqual({ path: '/home/user/project', decision: true });
  });

  it('should walk up to find parent entry', () => {
    const data = { '/home/user/project': true };
    expect(findNearestTrustEntry(data, '/home/user/project/a/b/c')).toEqual({ path: '/home/user/project', decision: true });
    expect(findNearestTrustEntry(data, '/home/user/project/subdir')).toEqual({ path: '/home/user/project', decision: true });
  });

  it('should return null when no entry found', () => {
    const data = { '/other/path': true };
    expect(findNearestTrustEntry(data, '/home/user/project')).toBeNull();
  });

  it('should handle false decisions', () => {
    const data = { '/home/user/project': false };
    expect(findNearestTrustEntry(data, '/home/user/project/sub')).toEqual({ path: '/home/user/project', decision: false });
  });

  it('should treat null decisions as no decision and continue walking up', () => {
    const data = { '/home/user/project': null };
    expect(findNearestTrustEntry(data, '/home/user/project/sub')).toBeNull();
  });

  it('should stop at filesystem root', () => {
    const data = {};
    expect(findNearestTrustEntry(data, '/')).toBeNull();
    expect(findNearestTrustEntry(data, '/a')).toBeNull();
  });

  it('should prefer closest match', () => {
    const data = {
      '/home': true,
      '/home/user/project': false,
    };
    // Should find the closest (most specific) match
    expect(findNearestTrustEntry(data, '/home/user/project/sub')).toEqual({ path: '/home/user/project', decision: false });
  });
});

describe('readTrustFile', () => {
  let tempFile: string;

  beforeEach(() => {
    tempFile = join(tmpdir(), `trust-test-${Date.now()}-${Math.random()}.json`);
  });

  afterEach(() => {
    if (existsSync(tempFile)) unlinkSync(tempFile);
  });

  it('should return empty object for non-existent file', () => {
    const result = readTrustFile('/non/existent/path.json');
    expect(result).toEqual({});
  });

  it('should parse valid JSON object', () => {
    writeFileSync(tempFile, '{"key": true}', 'utf-8');
    const result = readTrustFile(tempFile);
    expect(result).toEqual({ key: true });
  });

  it('should throw on invalid JSON', () => {
    writeFileSync(tempFile, 'not valid json', 'utf-8');
    expect(() => readTrustFile(tempFile)).toThrow('Failed to read trust store');
  });

  it('should throw on non-object JSON', () => {
    writeFileSync(tempFile, '["array"]', 'utf-8');
    expect(() => readTrustFile(tempFile)).toThrow(/Invalid trust store.*expected an object/);
  });

  it('should throw on null JSON', () => {
    writeFileSync(tempFile, 'null', 'utf-8');
    expect(() => readTrustFile(tempFile)).toThrow(/Invalid trust store.*expected an object/);
  });

  it('should throw on invalid value types', () => {
    writeFileSync(tempFile, '{"key": "string"}', 'utf-8');
    expect(() => readTrustFile(tempFile)).toThrow('value for "key" must be true, false, or null');
  });

  it('should throw on number value', () => {
    writeFileSync(tempFile, '{"key": 123}', 'utf-8');
    expect(() => readTrustFile(tempFile)).toThrow('value for "key" must be true, false, or null');
  });

  it('should accept true, false, and null values', () => {
    writeFileSync(tempFile, '{"a": true, "b": false, "c": null}', 'utf-8');
    const result = readTrustFile(tempFile);
    expect(result).toEqual({ a: true, b: false, c: null });
  });
});

describe('writeTrustFile', () => {
  let tempFile: string;

  beforeEach(() => {
    tempFile = join(tmpdir(), `trust-test-${Date.now()}-${Math.random()}.json`);
  });

  afterEach(() => {
    if (existsSync(tempFile)) unlinkSync(tempFile);
    // Clean up parent dirs if empty
    const dir = dirname(tempFile);
    try { rmSync(dir, { recursive: true }); } catch {}
  });

  it('should write sorted keys', () => {
    const data = { c: true, a: false, b: null };
    writeTrustFile(tempFile, data);
    const content = readFileSync(tempFile, 'utf-8');
    // Keys should be sorted: a, b, c
    const lines = content.trim().split('\n');
    expect(lines[1].trim()).toContain('"a"');
    expect(lines[2].trim()).toContain('"b"');
    expect(lines[3].trim()).toContain('"c"');
  });

  it('should filter out non-boolean/null values', () => {
    const data = { a: true, b: 'string' as any, c: false, d: 123 as any };
    writeTrustFile(tempFile, data);
    const content = readFileSync(tempFile, 'utf-8');
    expect(content).toContain('"a"');
    expect(content).toContain('"c"');
    expect(content).not.toContain('"b"');
    expect(content).not.toContain('"d"');
  });

  it('should filter out undefined values', () => {
    const data = { a: true, b: undefined as any };
    writeTrustFile(tempFile, data);
    const content = readFileSync(tempFile, 'utf-8');
    expect(content).toContain('"a"');
    expect(content).not.toContain('"b"');
  });

  it('should create parent directories', () => {
    const deepPath = join(tmpdir(), `deep-${Date.now()}`, 'nested', 'trust.json');
    writeTrustFile(deepPath, { key: true });
    expect(existsSync(deepPath)).toBe(true);
    expect(readTrustFile(deepPath)).toEqual({ key: true });
    // Cleanup
    rmSync(dirname(dirname(deepPath)), { recursive: true, force: true });
  });

  it('should write valid JSON with trailing newline', () => {
    writeTrustFile(tempFile, { key: true });
    const content = readFileSync(tempFile, 'utf-8');
    expect(content.endsWith('\n')).toBe(true);
    expect(() => JSON.parse(content)).not.toThrow();
  });
});

describe('ProjectTrustStore - lock integration', () => {
  let store: ProjectTrustStore;
  let trustPath: string;

  beforeEach(() => {
    const { agentDir, trustPath: tp } = createTempAgentDir({});
    trustPath = tp;
    store = new ProjectTrustStore(agentDir);
  });

  afterEach(() => {
    if (existsSync(trustPath)) unlinkSync(trustPath);
  });

  it('should handle concurrent access via lock', async () => {
    const results: string[] = [];
    const promises = Array(10).fill(0).map((_, i) => store.set(`/path/${i}`, true));
    await Promise.all(promises);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(Object.keys(data).length).toBe(10);
    results.push(...Object.keys(data));
  });

  it('should handle concurrent getEntry via lock', async () => {
    writeFileSync(trustPath, JSON.stringify({ '/home/user/project': true }, null, 2));
    const promises = Array(10).fill(0).map(() => store.getEntry('/home/user/project/sub'));
    const results = await Promise.all(promises);
    expect(results.every(r => r?.decision === true)).toBe(true);
  });

  it('should handle concurrent setMany via lock', async () => {
    const promises = Array(5).fill(0).map((_, i) => store.setMany([
      { path: `/path/a/${i}`, decision: true },
      { path: `/path/b/${i}`, decision: false },
    ]));
    await Promise.all(promises);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(Object.keys(data).length).toBe(10);
  });
});

describe('hasProjectConfigDir', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `trust-test-${Date.now()}-${Math.random()}`);
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('should return true when .pi directory exists', () => {
    mkdirSync(join(tempDir, '.pi'), { recursive: true });
    expect(hasProjectConfigDir(tempDir)).toBe(true);
  });

  it('should return false when .pi directory does not exist', () => {
    expect(hasProjectConfigDir(tempDir)).toBe(false);
  });
});

describe('hasProjectTrustInputs', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `trust-test-${Date.now()}-${Math.random()}`);
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('should return true when .pi directory exists', () => {
    mkdirSync(join(tempDir, '.pi'), { recursive: true });
    expect(hasProjectTrustInputs(tempDir)).toBe(true);
  });

  it('should return true when .agents/skills exists', () => {
    mkdirSync(join(tempDir, '.agents', 'skills'), { recursive: true });
    expect(hasProjectTrustInputs(tempDir)).toBe(true);
  });

  it('should return false when neither exists', () => {
    expect(hasProjectTrustInputs(tempDir)).toBe(false);
  });

  it('should walk up to find .agents/skills in parent', () => {
    const childDir = join(tempDir, 'child');
    mkdirSync(childDir, { recursive: true });
    mkdirSync(join(tempDir, '.agents', 'skills'), { recursive: true });
    expect(hasProjectTrustInputs(childDir)).toBe(true);
  });

  it('should return false at filesystem root', () => {
    expect(hasProjectTrustInputs('/')).toBe(false);
  });
});

describe('ProjectTrustStore', () => {
  let store: ProjectTrustStore;
  let trustPath: string;

  beforeEach(() => {
    const { agentDir, trustPath: tp } = createTempAgentDir({});
    trustPath = tp;
    store = new ProjectTrustStore(agentDir);
  });

  afterEach(() => {
    if (existsSync(trustPath)) unlinkSync(trustPath);
  });

  it('should return null for untrusted directory', () => {
    expect(store.get('/some/path')).toBeNull();
  });

  it('shares a decision between a symlink and its target (F-33)', () => {
    const base = mkdtempSync(join(tmpdir(), 'picro-trust-sym-'));
    const realDir = join(base, 'real');
    const linkDir = join(base, 'link');
    mkdirSync(realDir);
    symlinkSync(realDir, linkDir, 'dir');
    try {
      store.set(realDir, true);
      expect(store.get(linkDir)).toBe(true);
      store.set(linkDir, false);
      expect(store.get(realDir)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('should trust a directory when written', () => {
    writeFileSync(trustPath, JSON.stringify({ '/home/user/project': true }, null, 2));
    store.getEntry('/home/user/project');
    expect(store.get('/home/user/project')).toBe(true);
    expect(store.get('/home/user/project/sub')).toBe(true); // inheritance
  });

  it('should untrust a directory', () => {
    writeFileSync(trustPath, JSON.stringify({ '/home/user/project': false }, null, 2));
    store.getEntry('/home/user/project');
    expect(store.get('/home/user/project')).toBe(false);
  });

  it('should find nearest trust entry walking up', () => {
    writeFileSync(trustPath, JSON.stringify({ '/home/user/project': true }, null, 2));
    store.getEntry('/home/user/project');
    expect(store.get('/home/user/project/a/b/c')).toBe(true);
  });

  it('should handle null values (no decision)', () => {
    writeFileSync(trustPath, JSON.stringify({ '/home/user/project': null }, null, 2));
    store.getEntry('/home/user/project');
    expect(store.get('/home/user/project')).toBeNull();
  });

  it('should set trust for a directory', () => {
    store.set('/home/user/project', true);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(data['/home/user/project']).toBe(true);
    expect(store.get('/home/user/project')).toBe(true);
  });

  it('should untrust a directory with set', () => {
    store.set('/home/user/project', false);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(data['/home/user/project']).toBe(false);
    expect(store.get('/home/user/project')).toBe(false);
  });

  it('should remove trust entry with null decision', () => {
    store.set('/home/user/project', true);
    store.set('/home/user/project', null);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(data['/home/user/project']).toBeUndefined();
    expect(store.get('/home/user/project')).toBeNull();
  });

  it('should set multiple decisions with setMany', () => {
    store.setMany([
      { path: '/home/user/project', decision: true },
      { path: '/home/user/other', decision: false },
    ]);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(data['/home/user/project']).toBe(true);
    expect(data['/home/user/other']).toBe(false);
  });

  it('should remove entries with null in setMany', () => {
    store.set('/home/user/project', true);
    store.setMany([{ path: '/home/user/project', decision: null }]);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(data['/home/user/project']).toBeUndefined();
  });

  it('should get entry with full path and decision', () => {
    writeFileSync(trustPath, JSON.stringify({ '/home/user/project': true }, null, 2));
    const entry = store.getEntry('/home/user/project/sub');
    expect(entry).toEqual({ path: '/home/user/project', decision: true });
  });

  it('should return null for getEntry when no match', () => {
    const entry = store.getEntry('/non/existent/path');
    expect(entry).toBeNull();
  });

  it('should handle concurrent access via lock', async () => {
    const promises = Array(10).fill(0).map((_, i) => store.set(`/path/${i}`, true));
    await Promise.all(promises);
    const data = JSON.parse(readFileSync(trustPath, 'utf-8'));
    expect(Object.keys(data).length).toBe(10);
  });
});