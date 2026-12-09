// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for paths.ts
 */

import { describe, it, expect } from 'vitest';
import { join } from 'path';
import { isLocalPath, canonicalizePath, getPathComparisonKey, shortenHomePath } from './paths.js';

describe('isLocalPath', () => {
  it('should return true for local paths', () => {
    expect(isLocalPath('./file.txt')).toBe(true);
    expect(isLocalPath('/absolute/path')).toBe(true);
    expect(isLocalPath('../relative/path')).toBe(true);
    expect(isLocalPath('file.txt')).toBe(true);
  });

  it('should return false for npm: prefix', () => {
    expect(isLocalPath('npm:package')).toBe(false);
    expect(isLocalPath('npm:@scope/package')).toBe(false);
  });

  it('should return false for git: prefix', () => {
    expect(isLocalPath('git:https://github.com/user/repo')).toBe(false);
    expect(isLocalPath('git:ssh://git@github.com/user/repo')).toBe(false);
  });

  it('should return false for github: prefix', () => {
    expect(isLocalPath('github:user/repo')).toBe(false);
  });

  it('should return false for http/https prefix', () => {
    expect(isLocalPath('http://example.com/file.txt')).toBe(false);
    expect(isLocalPath('https://example.com/file.txt')).toBe(false);
  });

  it('should return false for ssh: prefix', () => {
    expect(isLocalPath('ssh://user@host/path')).toBe(false);
  });

  it('should handle whitespace', () => {
    expect(isLocalPath('  ./file.txt  ')).toBe(true);
    expect(isLocalPath('  npm:package  ')).toBe(false);
  });
});

describe('canonicalizePath', () => {
  it('should resolve relative paths', () => {
    const result = canonicalizePath('./test/../file.txt');
    expect(result).toContain('file.txt');
  });

  it('should resolve absolute paths', () => {
    const result = canonicalizePath('/absolute/path/to/file');
    expect(result).toBe('/absolute/path/to/file');
  });

  it('should handle non-existent paths gracefully', () => {
    const result = canonicalizePath('/non/existent/path');
    expect(typeof result).toBe('string');
  });

  it('should handle empty string', () => {
    const result = canonicalizePath('');
    expect(result).toBe(process.cwd());
  });
});

describe('getPathComparisonKey', () => {
  it('should return canonical path', () => {
    const result = getPathComparisonKey('./test/../file.txt');
    expect(result).toContain('file.txt');
  });

  it('should return lowercase on Windows', () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    
    try {
      const result = getPathComparisonKey('/ABSOLUTE/PATH/FILE.TXT');
      expect(result).toBe(result.toLowerCase());
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
  });

  it('should return canonical path on non-Windows', () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    
    try {
      const result = getPathComparisonKey('/ABSOLUTE/PATH/FILE.TXT');
      expect(result).toBe('/ABSOLUTE/PATH/FILE.TXT');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
  });
});

describe('shortenHomePath', () => {
  it('should return ~ for home directory', () => {
    const home = process.env.HOME || process.env.USERPROFILE || '/home/user';
    const result = shortenHomePath(home);
    expect(result).toBe('~');
  });

  it('should return ~/ for paths under home', () => {
    const home = process.env.HOME || process.env.USERPROFILE || '/home/user';
    const result = shortenHomePath(join(home, 'projects', 'test'));
    expect(result).toBe('~/projects/test');
  });

  it('should return original path for non-home paths', () => {
    const result = shortenHomePath('/etc/passwd');
    expect(result).toBe('/etc/passwd');
  });

  it('should handle paths not in home', () => {
    const result = shortenHomePath('/tmp/test');
    expect(result).toBe('/tmp/test');
  });
});