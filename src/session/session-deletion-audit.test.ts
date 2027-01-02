// SPDX-License-Identifier: Apache-2.0
// G-03 (GDPR accountability, docs/GDPR-AUDIT.md): deletion audit trail.
// Unit: append (metadata-only + 0600) / best-effort failure. Integration:
// deleteSession thành công → audit line đúng sessionId bị xóa (capture trước
// reset). Env PI_DELETION_AUDIT_FILE cách ly file thật của user.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { SessionManager, type SessionHeader } from './session-manager.js';
import { appendDeletionAuditEntry } from './session-deletion-audit.js';

let tempRoot: string;
let auditFile: string;
const ORIGINAL_ENV = process.env["PI_DELETION_AUDIT_FILE"];

beforeEach(() => {
  const prefix = join(tmpdir(), `sm-g03-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  tempRoot = prefix;
  mkdirSync(tempRoot, { recursive: true });
  auditFile = join(tempRoot, 'audit', 'deletion-audit.jsonl');
  process.env["PI_DELETION_AUDIT_FILE"] = auditFile;
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true });
  if (ORIGINAL_ENV === undefined) delete process.env["PI_DELETION_AUDIT_FILE"];
  else process.env["PI_DELETION_AUDIT_FILE"] = ORIGINAL_ENV;
});

function writeSessionFile(path: string, header: SessionHeader): void {
  writeFileSync(path, `${JSON.stringify(header)}\n`);
}

describe('appendDeletionAuditEntry (G-03 unit)', () => {
  it('writes one JSON line, metadata-only, mode 0600', () => {
    appendDeletionAuditEntry('sess-1', '/tmp/x/sess-1.jsonl');
    const raw = readFileSync(auditFile, 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(1);
    const entry = JSON.parse(raw.trim());
    expect(entry.sessionId).toBe('sess-1');
    expect(entry.sessionFile).toBe('/tmp/x/sess-1.jsonl');
    expect(entry.action).toBe('delete');
    expect(entry.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(statSync(auditFile).mode & 0o777).toBe(0o600);
  });

  it('append failure does not throw (best-effort) + warns loudly on stderr', () => {
    // parent của audit path là một FILE → mkdirSync dirname fail.
    const blocker = join(tempRoot, 'blocker');
    writeFileSync(blocker, 'x');
    process.env["PI_DELETION_AUDIT_FILE"] = join(blocker, 'sub', 'audit.jsonl');
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(() => appendDeletionAuditEntry('sess-x', '/f.jsonl')).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('deletion audit entry'));
    warn.mockRestore();
  });
});

describe('deleteSession audit trail (G-03 integration)', () => {
  it('successful deletion writes audit line with the DELETED sessionId (captured pre-reset)', () => {
    const dir = join(tempRoot, 'sessions');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'sess.jsonl');
    const header: SessionHeader = {
      type: 'session', version: 4, id: 'to-delete',
      timestamp: new Date().toISOString(), cwd: '/cwd',
    };
    writeSessionFile(path, header);
    const manager = SessionManager.open(path, dir, '/cwd');
    manager.appendMessage({ role: 'user', content: 'x' });

    manager.deleteSession();

    expect(existsSync(path)).toBe(false);
    const entry = JSON.parse(readFileSync(auditFile, 'utf8').trim());
    // sessionId bị xóa (KHÔNG phải id mới sau reset) — capture ordering đúng.
    expect(entry.sessionId).toBe('to-delete');
    expect(entry.sessionFile).toBe(path);
    expect(entry.action).toBe('delete');
  });

  it('failed delete (in-memory session) writes NO audit line', () => {
    const manager = SessionManager.inMemory('/cwd');
    expect(() => manager.deleteSession()).toThrow(/in-memory/);
    expect(existsSync(auditFile)).toBe(false);
  });
});