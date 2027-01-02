// SPDX-License-Identifier: Apache-2.0
// F-06 (AUDIT.md): session file cross-process lock + union-merge.
// RED test đầu tiên (lost-update qua _rewriteFile từ memory cũ) đã pass sau
// fix: merge giữ entry của instance khác. Bộ test còn lại: merge thuần,
// contention lock, regression append path + rewrite khi đĩa mất file.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import lockfile from 'proper-lockfile';
import { SessionManager, type SessionHeader } from './session-manager.js';
import { mergeSessionEntries } from './session-manager-helpers.js';

let tempRoot: string;

function tempPath(...parts: string[]): string {
  return join(tempRoot, ...parts);
}

function mkdtempPrefixSync(prefix: string): string {
  const dir = prefix + Math.random().toString(36).slice(2, 10);
  mkdirSync(dir, { recursive: true });
  return dir;
}

beforeEach(() => {
  tempRoot = mkdtempPrefixSync(join(tmpdir(), 'sm-f06-'));
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

function writeSessionFile(path: string, header: SessionHeader): void {
  writeFileSync(path, `${JSON.stringify(header)}\n`);
}

describe('F-06 lost-update regression (rewrite merge)', () => {
  it('rewrite from stale memory preserves entries appended by another instance', () => {
    const dir = tempPath('f06');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'sess.jsonl');
    const header: SessionHeader = {
      type: 'session',
      version: 4,
      id: 's1',
      timestamp: new Date().toISOString(),
      cwd: '/cwd',
    };
    writeSessionFile(path, header);

    const a = SessionManager.open(path, dir, '/cwd'); // memory [h]
    const b = SessionManager.open(path, dir, '/cwd'); // memory [h]
    b.appendMessage({ role: 'user', content: 'from-b' }); // appendFileSync → disk [h, eB]

    // Memory của A vẫn [h] (cũ) — full rewrite (đường migration/import/reopen).
    (a as any)._rewriteFile();

    const disk = readFileSync(path, 'utf8');
    // Pre-fix: A ghi đè bằng memory cũ → 'from-b' mất (lost update).
    expect(disk).toContain('from-b');
    expect(existsSync(path)).toBe(true);
  });

  it('rewrite recreates the file when the disk copy was deleted (merge with empty disk)', () => {
    const dir = tempPath('f06-empty');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'sess.jsonl');
    const header: SessionHeader = {
      type: 'session', version: 4, id: 's1',
      timestamp: new Date().toISOString(), cwd: '/cwd',
    };
    writeSessionFile(path, header);
    const a = SessionManager.open(path, dir, '/cwd');
    a.appendMessage({ role: 'user', content: 'm1' });

    rmSync(path); // external delete giữa chừng
    (a as any)._rewriteFile();

    expect(existsSync(path)).toBe(true);
    const disk = readFileSync(path, 'utf8');
    expect(disk).toContain('m1');
  });
});

describe('mergeSessionEntries (F-06 pure)', () => {
  const header = { type: 'session', version: 4, id: 'h', timestamp: 't', cwd: '/c' } as const;
  const entry = (id: string) => ({ type: 'message', id, parentId: null, timestamp: 't', message: { role: 'user', content: id } });

  it('disjoint: disk order trước, memory-only append sau', () => {
    const merged = mergeSessionEntries([header, entry('d1')] as any, [header, entry('m1')] as any);
    expect(merged.map((e: any) => e.id)).toEqual(['h', 'd1', 'm1']);
  });

  it('dedup theo id: entry trùng chỉ giữ một lần (disk copy)', () => {
    const merged = mergeSessionEntries([header, entry('d1')] as any, [header, entry('d1'), entry('m1')] as any);
    expect(merged.map((e: any) => e.id)).toEqual(['h', 'd1', 'm1']);
  });

  it('disk rỗng → memory nguyên văn', () => {
    const merged = mergeSessionEntries([], [header, entry('m1')] as any);
    expect(merged.map((e: any) => e.id)).toEqual(['h', 'm1']);
  });

  it('header: ưu tiên disk; disk không header → dùng header memory', () => {
    const diskHeader = { ...header, id: 'disk-h' } as const;
    const withDisk = mergeSessionEntries([diskHeader, entry('d1')] as any, [{ ...header, id: 'mem-h' }, entry('m1')] as any);
    expect((withDisk[0] as any).id).toBe('disk-h');
    const noDiskHeader = mergeSessionEntries([entry('d1')] as any, [{ ...header, id: 'mem-h' }, entry('m1')] as any);
    expect((noDiskHeader[0] as any).id).toBe('mem-h');
  });
});

describe('F-06 lock contention (fail loudly)', () => {
  it('append khi lock bị giữ ngoài → throw sau retry, không ghi đè im lặng', () => {
    const dir = tempPath('f06-lock');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'sess.jsonl');
    const header: SessionHeader = {
      type: 'session', version: 4, id: 's1',
      timestamp: new Date().toISOString(), cwd: '/cwd',
    };
    writeSessionFile(path, header);
    const a = SessionManager.open(path, dir, '/cwd');

    const release = lockfile.lockSync(path, { realpath: false });
    try {
      expect(() => a.appendMessage({ role: 'user', content: 'x' })).toThrow(/session file lock/);
    } finally {
      release();
    }
    // Sau khi release: append hoạt động lại bình thường.
    expect(() => a.appendMessage({ role: 'user', content: 'y' })).not.toThrow();
    expect(readFileSync(path, 'utf8')).toContain('y');
  });

  it('rewrite khi lock bị giữ ngoài → throw sau retry', () => {
    const dir = tempPath('f06-lock-rw');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'sess.jsonl');
    const header: SessionHeader = {
      type: 'session', version: 4, id: 's1',
      timestamp: new Date().toISOString(), cwd: '/cwd',
    };
    writeSessionFile(path, header);
    const a = SessionManager.open(path, dir, '/cwd');

    const release = lockfile.lockSync(path, { realpath: false });
    try {
      expect(() => (a as any)._rewriteFile()).toThrow(/session file lock/);
    } finally {
      release();
    }
  });
});

describe('F-06 regression: append path dưới lock', () => {
  it('two instances appending preserve all entries (accumulation)', () => {
    const dir = tempPath('f06-accum');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'sess.jsonl');
    const header: SessionHeader = {
      type: 'session', version: 4, id: 's1',
      timestamp: new Date().toISOString(), cwd: '/cwd',
    };
    writeSessionFile(path, header);
    const a = SessionManager.open(path, dir, '/cwd');
    const b = SessionManager.open(path, dir, '/cwd');

    a.appendMessage({ role: 'user', content: 'a1' });
    b.appendMessage({ role: 'user', content: 'b1' });
    a.appendMessage({ role: 'user', content: 'a2' });
    b.appendMessage({ role: 'user', content: 'b2' });

    const disk = readFileSync(path, 'utf8');
    for (const marker of ['a1', 'b1', 'a2', 'b2']) {
      expect(disk).toContain(marker);
    }
  });
});