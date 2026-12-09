// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for crash-log.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { recordCrash, readCrashLog, clearCrashLog, takeUnnotifiedCrash, findExtensionStackMatches } from './crash-log.js';
import { unlinkSync, existsSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { homedir, tmpdir } from 'os';

const CRASH_LOG_DIR = resolve(tmpdir(), '.picro-crash-test');
const TEST_CRASH_LOG = resolve(CRASH_LOG_DIR, 'latest.json');

describe('Crash Log', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PI_CRASH_LOG_DIR = CRASH_LOG_DIR;
    mkdirSync(CRASH_LOG_DIR, { recursive: true });
    try { unlinkSync(TEST_CRASH_LOG); } catch { }
  });

  afterEach(() => {
    try { unlinkSync(TEST_CRASH_LOG); } catch { }
    delete process.env.PI_CRASH_LOG_DIR;
  });

  it('should record a crash', () => {
    const error = new Error('Test crash');
    error.stack = 'Error: Test crash\n    at test.js:1:1';
    
    recordCrash(error, '1.0.0');
    
    const entry = readCrashLog();
    expect(entry).toBeDefined();
    expect(entry?.message).toBe('Test crash');
    expect(entry?.version).toBe('1.0.0');
    expect(entry?.platform).toBe(process.platform);
    expect(entry?.nodeVersion).toBe(process.version);
    expect(entry?.cwd).toBe(process.cwd());
    expect(entry?.stack).toContain('Error: Test crash');
  });

  it('should read crash log without removing', () => {
    const error = new Error('Read test');
    recordCrash(error, '2.0.0');
    
    const entry1 = readCrashLog();
    const entry2 = readCrashLog();
    
    expect(entry1).toBeDefined();
    expect(entry2).toBeDefined();
    expect(entry1?.message).toBe('Read test');
    expect(entry2?.message).toBe('Read test');
  });

  it('should take and remove unnotified crash', () => {
    const error = new Error('Take test');
    recordCrash(error, '3.0.0');
    
    const taken = takeUnnotifiedCrash();
    expect(taken).toBeDefined();
    expect(taken?.message).toBe('Take test');
    
    // Should be removed now
    const remaining = readCrashLog();
    expect(remaining).toBeUndefined();
  });

  it('should return undefined for empty crash log', () => {
    try { unlinkSync(TEST_CRASH_LOG); } catch { }
    
    const entry = readCrashLog();
    expect(entry).toBeUndefined();
    
    const taken = takeUnnotifiedCrash();
    expect(taken).toBeUndefined();
  });

  it('should clear crash log', () => {
    const error = new Error('Clear test');
    recordCrash(error, '4.0.0');
    
    clearCrashLog();
    
    const entry = readCrashLog();
    expect(entry).toBeUndefined();
  });

  it('should find extension stack matches', () => {
    const stack = `Error: Test
    at Extension.module (/home/user/.pi/agent/extensions/my-ext/index.js:10:5)
    at process.foo`;
    
    const matches = findExtensionStackMatches(stack);
    // Currently returns undefined since no extension info provided
    expect(matches).toBeUndefined();
  });

  it('should return undefined for undefined stack', () => {
    const matches = findExtensionStackMatches(undefined);
    expect(matches).toBeUndefined();
  });
});
