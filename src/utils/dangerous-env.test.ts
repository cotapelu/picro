// SPDX-License-Identifier: Apache-2.0
// Tests cho dangerous-env.ts (F-08/F-18 — AUDIT.md): vector code injection
// vào tiến trình con không được đi qua .env hay bash tool.
import { describe, it, expect } from 'vitest';
import { DANGEROUS_ENV_KEYS, isDangerousEnvKey, filterDangerousEnv } from './dangerous-env.js';

describe('isDangerousEnvKey', () => {
  it.each(DANGEROUS_ENV_KEYS)('flags %s as dangerous', (key) => {
    expect(isDangerousEnvKey(key)).toBe(true);
  });

  it('does not flag ordinary runtime variables', () => {
    for (const key of ['PATH', 'HOME', 'USER', 'NODE_ENV', 'OPENAI_API_KEY', 'SHELL', 'TMPDIR', 'CI']) {
      expect(isDangerousEnvKey(key)).toBe(false);
    }
  });

  it('is case-sensitive (POSIX env names)', () => {
    expect(isDangerousEnvKey('node_options')).toBe(false);
    expect(isDangerousEnvKey('Path')).toBe(false);
  });
});

describe('filterDangerousEnv', () => {
  it('removes every dangerous key and keeps the rest', () => {
    const env: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOME: '/home/u',
      NODE_OPTIONS: '--require=/evil.js',
      LD_PRELOAD: '/evil.so',
      BASH_ENV: '/evil.sh',
      DYLD_INSERT_LIBRARIES: '/evil.dylib',
      PS4: '+x ',
    };
    const filtered = filterDangerousEnv(env);
    expect(filtered.PATH).toBe('/usr/bin');
    expect(filtered.HOME).toBe('/home/u');
    expect(filtered.NODE_OPTIONS).toBeUndefined();
    expect(filtered.LD_PRELOAD).toBeUndefined();
    expect(filtered.BASH_ENV).toBeUndefined();
    expect(filtered.DYLD_INSERT_LIBRARIES).toBeUndefined();
    expect(filtered.PS4).toBeUndefined();
  });

  it('is pure — does not mutate the input env', () => {
    const env: NodeJS.ProcessEnv = { NODE_OPTIONS: 'x', SAFE: '1' };
    const filtered = filterDangerousEnv(env);
    expect(env.NODE_OPTIONS).toBe('x');
    expect(filtered).not.toBe(env);
    expect(filtered.SAFE).toBe('1');
  });

  it('keeps undefined-valued non-dangerous keys', () => {
    const env: NodeJS.ProcessEnv = { MAYBE: undefined };
    const filtered = filterDangerousEnv(env);
    expect('MAYBE' in filtered).toBe(true);
    expect(filtered.MAYBE).toBeUndefined();
  });
});