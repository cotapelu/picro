// SPDX-License-Identifier: Apache-2.0
/**
 * Branch coverage tests for SessionManager error handling.
 * Focus: branch, getEntry, resetLeaf, appendLabelChange, importSession.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  SessionManager,
  parseSessionEntries,
  findMostRecentSession,
  getDefaultSessionDir,
  buildSessionInfo,
  buildSessionContext,
  type SessionHeader,
  type SessionEntry,
} from './session-manager.js';
import { encryptSessionText, decryptSessionText } from './session-manager-helpers.js';
import { join } from 'path';
import { tmpdir } from 'os';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, utimesSync } from 'fs';

// Point getAgentDir() at a temp dir so directory-scanning statics never touch $HOME
let tempAgentDir = '';
vi.mock('../config.js', async () => {
  const actual = await vi.importActual('../config.js') as any;
  return {
    ...actual,
    getAgentDir: () => tempAgentDir,
  };
});

describe('SessionManager branch tests', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), 'sm-err-' + Math.random().toString(36).slice(2));
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try { if (rmSync) rmSync(tempDir, { recursive: true, force: true }); } catch (e) {}
  });

  describe('branch()', () => {
    it('throws when parent entry not found', () => {
      const manager = SessionManager.inMemory(tempDir);
      expect(() => manager.branch('non-existent')).toThrow('Entry non-existent not found');
    });

    it('sets leaf to an existing entry without throwing', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'test' } as any);
      const existingLeaf = manager.getLeafId()!;
      // Calling branch with a valid existing ID should succeed
      expect(() => manager.branch(existingLeaf)).not.toThrow();
      // Leaf should remain the same
      expect(manager.getLeafId()).toBe(existingLeaf);
    });
  });

  describe('getEntry()', () => {
    it('returns undefined for unknown entry id', () => {
      const manager = SessionManager.inMemory(tempDir);
      expect(manager.getEntry('unknown')).toBeUndefined();
    });
  });

  describe('resetLeaf()', () => {
    it('clears leafId without error', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'test' });
      const leafId = manager.getLeafId();
      expect(leafId).toBeDefined();
      manager.resetLeaf();
      expect(manager.getLeafId()).toBeNull();
    });
  });

  describe('appendLabelChange()', () => {
    it('throws when targetId not found', () => {
      const manager = SessionManager.inMemory(tempDir);
      expect(() => manager.appendLabelChange('unknown', 'label')).toThrow('Entry unknown not found');
    });

    it('appends label when target exists', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'hi' });
      const leafId = manager.getLeafId()!;
      const labelId = manager.appendLabelChange(leafId, 'mylabel');
      expect(labelId).toBeDefined();
      const entry = manager.getEntry(labelId);
      expect(entry?.type).toBe('label');
      // @ts-expect-error
      expect(entry.targetId).toBe(leafId);
    });
  });

  describe('importSession()', () => {
    it('throws on invalid JSON', () => {
      expect(() => SessionManager.importSession('/cwd', '/dir', 'not json')).toThrow('Invalid JSON');
    });

    it('throws when password required for encrypted session', () => {
      const json = JSON.stringify({ encrypted: true, data: 'enc' });
      expect(() => SessionManager.importSession('/cwd', '/dir', json)).toThrow('Password required for encrypted session');
    });

    it('throws on decryption failure', () => {
      const json = JSON.stringify({ encrypted: true, data: 'invalid base64???', v: 1 });
      expect(() => SessionManager.importSession('/cwd', '/dir', json, 'wrong')).toThrow('Failed to decrypt session');
    });
  });

  describe('branchWithSummary()', () => {
    it('creates branch summary from root (null branchFromId)', () => {
      const manager = SessionManager.inMemory(tempDir);
      const summaryId = manager.branchWithSummary(null, 'First summary');
      const entry = manager.getEntry(summaryId);
      expect(entry?.type).toBe('branch_summary');
      // @ts-expect-error
      expect(entry.summary).toBe('First summary');
      expect(entry?.parentId).toBeNull();
      expect(manager.getLeafId()).toBe(summaryId);
    });

    it('throws when branchFromId not found', () => {
      const manager = SessionManager.inMemory(tempDir);
      expect(() => manager.branchWithSummary('missing', 'summary')).toThrow('Entry missing not found');
    });

    it('creates branch summary from existing entry', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'base' } as any);
      const parentId = manager.getLeafId()!;
      const summaryId = manager.branchWithSummary(parentId, 'Child summary');
      const entry = manager.getEntry(summaryId);
      expect(entry?.type).toBe('branch_summary');
      // @ts-expect-error
      expect(entry.summary).toBe('Child summary');
      expect(entry?.parentId).toBe(parentId);
      expect(manager.getLeafId()).toBe(summaryId);
    });
  });

  // ============================================================================
  // parseSessionEntries + migrations
  // ============================================================================

  describe('parseSessionEntries', () => {
    function jsonl(lines: any[]): string {
      return lines.map(l => JSON.stringify(l)).join('\n') + '\n';
    }

    it('parses each line and skips blank and malformed ones', () => {
      const entries = parseSessionEntries(
        JSON.stringify({ type: 'session', version: 4, id: 's', timestamp: 't', cwd: '/c' }) + '\n' +
        '   \n' +
        'not json\n' +
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'hi' } }) + '\n'
      );
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('session');
      expect(entries[1].id).toBe('m1');
    });

    it('leaves version 4 files untouched', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'session', version: 4, id: 's', timestamp: 't', cwd: '/c' },
        { type: 'message', id: 'm1', parentId: null, timestamp: 't', message: {} },
      ]));
      expect((entries[0] as SessionHeader).version).toBe(4);
      expect(entries[1].id).toBe('m1');
    });

    it('migrates a version 1 file to the current format', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'session', version: 1, id: 's', timestamp: 't', cwd: '/c' },
        { type: 'message', timestamp: 't1', message: { role: 'user', content: 'one' } },
        { type: 'message', timestamp: 't2', message: { role: 'assistant', content: 'two' } },
      ]));
      const header = entries[0] as SessionHeader;
      expect(header.version).toBe(4);
      const [m1, m2] = entries.slice(1) as any[];
      expect(m1.id).toEqual(expect.any(String));
      expect(m1.parentId).toBeNull();
      expect(m2.parentId).toBe(m1.id);
      expect(m2.id).not.toBe(m1.id);
    });

    it('migrates compaction.firstKeptEntryIndex into firstKeptEntryId', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'session', version: 1, id: 's', timestamp: 't', cwd: '/c' },
        { type: 'message', timestamp: 't1', message: { role: 'user', content: 'one' } },
        { type: 'compaction', timestamp: 't2', summary: 'old', firstKeptEntryIndex: 1, tokensBefore: 10 },
      ]));
      const compaction = entries[2] as any;
      expect(compaction.firstKeptEntryId).toBe(entries[1].id);
      expect(compaction.firstKeptEntryIndex).toBeUndefined();
    });

    it('ignores a compaction firstKeptEntryIndex that points at the header', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'session', version: 1, id: 's', timestamp: 't', cwd: '/c' },
        { type: 'message', timestamp: 't1', message: { role: 'user', content: 'one' } },
        { type: 'compaction', timestamp: 't2', summary: 'old', firstKeptEntryIndex: 0, tokensBefore: 10 },
      ]));
      const compaction = entries[2] as any;
      expect(compaction.firstKeptEntryId).toBeUndefined();
      expect(compaction.firstKeptEntryIndex).toBeUndefined();
    });

    it('ignores a compaction firstKeptEntryIndex that is out of range', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'session', version: 1, id: 's', timestamp: 't', cwd: '/c' },
        { type: 'message', timestamp: 't1', message: { role: 'user', content: 'one' } },
        { type: 'compaction', timestamp: 't2', summary: 'old', firstKeptEntryIndex: 99, tokensBefore: 10 },
      ]));
      expect((entries[2] as any).firstKeptEntryId).toBeUndefined();
    });

    it('renames hookMessage roles when migrating from version 2', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'session', version: 2, id: 's', timestamp: 't', cwd: '/c' },
        { type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'hookMessage', content: 'x' } },
      ]));
      expect((entries[1] as any).message.role).toBe('custom');
    });

    it('renames bashExecution roles to inappExecution when migrating from version 3', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'session', version: 3, id: 's', timestamp: 't', cwd: '/c' },
        { type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'bashExecution', command: 'ls', output: 'a' } },
      ]));
      expect((entries[0] as SessionHeader).version).toBe(4);
      expect((entries[1] as any).message.role).toBe('inappExecution');
      // payload không đổi
      expect((entries[1] as any).message.command).toBe('ls');
    });

    it('treats a headerless file as version 1 entries', () => {
      const entries = parseSessionEntries(jsonl([
        { type: 'message', timestamp: 't1', message: { role: 'user', content: 'one' } },
      ]));
      // no session header -> version defaults to 1 -> ids/parentIds are assigned
      expect((entries[0] as any).id).toEqual(expect.any(String));
    });
  });

  // ============================================================================
  // findMostRecentSession / getDefaultSessionDir / buildSessionInfo
  // ============================================================================

  describe('findMostRecentSession', () => {
    function writeSession(path: string, id: string, lines: string[] = []): void {
      writeFileSync(path, [JSON.stringify({ type: 'session', version: 4, id, timestamp: new Date().toISOString(), cwd: '/c' }), ...lines].join('\n') + '\n');
    }

    it('returns null for a directory that does not exist', () => {
      expect(findMostRecentSession(join(tempDir, 'nope'))).toBeNull();
    });

    it('returns null for an empty directory', () => {
      expect(findMostRecentSession(tempDir)).toBeNull();
    });

    it('returns null when only non-session files are present', () => {
      writeFileSync(join(tempDir, 'notes.txt'), 'hello');
      writeFileSync(join(tempDir, 'broken.jsonl'), 'not a session header\n');
      expect(findMostRecentSession(tempDir)).toBeNull();
    });

    it('ignores a jsonl file whose header is not a session', () => {
      writeFileSync(join(tempDir, 'a.jsonl'), JSON.stringify({ type: 'other', id: 'x' }) + '\n');
      expect(findMostRecentSession(tempDir)).toBeNull();
    });

    it('ignores a jsonl file whose header has no string id', () => {
      writeFileSync(join(tempDir, 'a.jsonl'), JSON.stringify({ type: 'session' }) + '\n');
      expect(findMostRecentSession(tempDir)).toBeNull();
    });

    it('ignores a completely empty jsonl file', () => {
      writeFileSync(join(tempDir, 'a.jsonl'), '');
      expect(findMostRecentSession(tempDir)).toBeNull();
    });

    it('returns the most recently modified valid session', async () => {
      const older = join(tempDir, 'older.jsonl');
      const newer = join(tempDir, 'newer.jsonl');
      writeSession(older, 'old-id');
      writeSession(newer, 'new-id');
      const past = new Date(Date.now() - 60000);
      const future = new Date(Date.now() + 60000);
      utimesSync(older, past, past);
      utimesSync(newer, future, future);
      expect(findMostRecentSession(tempDir)).toBe(newer);
    });
  });

  describe('getDefaultSessionDir', () => {
    it('creates the directory and sanitizes the cwd into a folder name', () => {
      const agentDir = join(tempDir, 'agent');
      const dir = getDefaultSessionDir('/home/user/project', agentDir);
      expect(existsSync(dir)).toBe(true);
      expect(dir.startsWith(join(agentDir, 'sessions'))).toBe(true);
      expect(dir).toContain('home-user-project');
    });

    it('escapes colons and backslashes as well', () => {
      const agentDir = join(tempDir, 'agent2');
      const dir = getDefaultSessionDir('C:\\Users\\me', agentDir);
      expect(existsSync(dir)).toBe(true);
      expect(dir).toContain('-');
      expect(dir).not.toContain(':');
      expect(dir).not.toContain('\\');
    });

    it('returns the existing directory without failing', () => {
      const agentDir = join(tempDir, 'agent3');
      const dir = getDefaultSessionDir('/tmp/x', agentDir);
      const again = getDefaultSessionDir('/tmp/x', agentDir);
      expect(again).toBe(dir);
    });
  });

  describe('buildSessionInfo', () => {
    it('returns null when the file cannot be read', async () => {
      expect(await buildSessionInfo(join(tempDir, 'missing.jsonl'))).toBeNull();
    });

    it('returns null for a file without any parseable entry', async () => {
      const path = join(tempDir, 'empty.jsonl');
      writeFileSync(path, '   \n');
      expect(await buildSessionInfo(path)).toBeNull();
    });

    it('returns null when there is no session header', async () => {
      const path = join(tempDir, 'noheader.jsonl');
      writeFileSync(path, JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'hi' } }) + '\n');
      expect(await buildSessionInfo(path)).toBeNull();
    });

    it('extracts id, cwd, parentSession and message count', async () => {
      const path = join(tempDir, 'info.jsonl');
      writeFileSync(path, [
        JSON.stringify({ type: 'session', version: 4, id: 'sid', timestamp: new Date().toISOString(), cwd: '/work', parentSession: 'parent-id' }),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'hello there' } }),
        JSON.stringify({ type: 'message', id: 'm2', parentId: null, timestamp: 't', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } }),
      ].join('\n') + '\n');
      const info = await buildSessionInfo(path);
      expect(info).not.toBeNull();
      expect(info!.id).toBe('sid');
      expect(info!.cwd).toBe('/work');
      expect(info!.parentSessionPath).toBe('parent-id');
      expect(info!.messageCount).toBe(2);
      expect(info!.firstMessage).toBe('hello there');
      expect(info!.allMessagesText).toContain('answer');
      expect(info!.modified).toBeInstanceOf(Date);
    });

    it('uses the first session_info entry with a name', async () => {
      const path = join(tempDir, 'named.jsonl');
      writeFileSync(path, [
        JSON.stringify({ type: 'session', version: 4, id: 'sid', timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'session_info', id: 's1', parentId: null, timestamp: 't', name: 'first name' }),
        JSON.stringify({ type: 'session_info', id: 's2', parentId: null, timestamp: 't', name: 'second name' }),
      ].join('\n') + '\n');
      expect((await buildSessionInfo(path))!.name).toBe('first name');
    });

    it('ignores empty session_info names', async () => {
      const path = join(tempDir, 'emptyname.jsonl');
      writeFileSync(path, [
        JSON.stringify({ type: 'session', version: 4, id: 'sid', timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'session_info', id: 's1', parentId: null, timestamp: 't', name: '' }),
      ].join('\n') + '\n');
      expect((await buildSessionInfo(path))!.name).toBeUndefined();
    });

    it('takes the first message from a string content array', async () => {
      const path = join(tempDir, 'arr.jsonl');
      writeFileSync(path, [
        JSON.stringify({ type: 'session', version: 4, id: 'sid', timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: ['plain string'] } }),
      ].join('\n') + '\n');
      expect((await buildSessionInfo(path))!.firstMessage).toBe('plain string');
    });

    it('leaves firstMessage empty for unrecognised content shapes', async () => {
      const path = join(tempDir, 'weird.jsonl');
      writeFileSync(path, [
        JSON.stringify({ type: 'session', version: 4, id: 'sid', timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: [{ type: 'image', data: 'x' }] } }),
      ].join('\n') + '\n');
      expect((await buildSessionInfo(path))!.firstMessage).toBe('');
    });

    it('skips malformed lines while collecting entries', async () => {
      const path = join(tempDir, 'mixed.jsonl');
      writeFileSync(path, [
        JSON.stringify({ type: 'session', version: 4, id: 'sid', timestamp: new Date().toISOString(), cwd: '/c' }),
        '{ broken',
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'kept' } }),
      ].join('\n') + '\n');
      const info = await buildSessionInfo(path);
      expect(info!.messageCount).toBe(1);
      expect(info!.firstMessage).toBe('kept');
    });
  });

  // ============================================================================
  // buildSessionContext
  // ============================================================================

  describe('buildSessionContext', () => {
    function msg(id: string, parentId: string | null, message: any): SessionEntry {
      return { type: 'message', id, parentId, timestamp: '2024-01-01T00:00:00Z', message };
    }

    it('returns an empty context for no entries', () => {
      const ctx = buildSessionContext([]);
      expect(ctx).toEqual({ messages: [], thinkingLevel: 'off', model: null });
    });

    it('returns an empty context when leafId is null', () => {
      const entries = [msg('m1', null, { role: 'user', content: 'hi' })];
      expect(buildSessionContext(entries, null)).toEqual({ messages: [], thinkingLevel: 'off', model: null });
    });

    it('falls back to the last entry when the requested leaf is unknown', () => {
      const entries = [msg('m1', null, { role: 'user', content: 'hi' })];
      const ctx = buildSessionContext(entries, 'missing-leaf');
      expect(ctx.messages).toHaveLength(1);
    });

    it('walks the parent chain from an explicit leaf', () => {
      const entries = [
        msg('m1', null, { role: 'user', content: 'first' }),
        msg('m2', 'm1', { role: 'assistant', content: 'second' }),
      ];
      const ctx = buildSessionContext(entries, 'm1');
      expect(ctx.messages).toHaveLength(1);
      expect((ctx.messages[0] as any).content).toBe('first');
    });

    it('accepts an externally built id index', () => {
      const entries = [
        msg('m1', null, { role: 'user', content: 'first' }),
        msg('m2', 'm1', { role: 'assistant', content: 'second' }),
      ];
      const byId = new Map(entries.map(e => [e.id, e]));
      const ctx = buildSessionContext(entries, 'm2', byId);
      expect(ctx.messages).toHaveLength(2);
    });

    it('collects thinking level and model changes', () => {
      const entries: SessionEntry[] = [
        { type: 'thinking_level_change', id: 't1', parentId: null, timestamp: 't', thinkingLevel: 'high' },
        { type: 'model_change', id: 'mc1', parentId: 't1', timestamp: 't', provider: 'openai', modelId: 'gpt-4' },
        msg('m1', 'mc1', { role: 'user', content: 'hi' }),
      ];
      const ctx = buildSessionContext(entries, 'm1');
      expect(ctx.thinkingLevel).toBe('high');
      expect(ctx.model).toEqual({ provider: 'openai', modelId: 'gpt-4' });
    });

    it('takes the model from the last assistant message that carries one', () => {
      const entries: SessionEntry[] = [
        msg('m1', null, { role: 'assistant', content: 'a', provider: 'openai', model: 'gpt-4' }),
        msg('m2', 'm1', { role: 'assistant', content: 'b', provider: 'anthropic', model: 'claude' }),
      ];
      expect(buildSessionContext(entries, 'm2').model).toEqual({ provider: 'anthropic', modelId: 'claude' });
    });

    it('ignores assistant messages without provider/model metadata', () => {
      const entries = [msg('m1', null, { role: 'assistant', content: 'a' })];
      expect(buildSessionContext(entries, 'm1').model).toBeNull();
    });

    it('emits a branch summary as a converted user message', () => {
      const entries: SessionEntry[] = [
        { type: 'branch_summary', id: 'b1', parentId: null, timestamp: 't', fromId: 'root', summary: 'branch summary text' },
      ];
      const ctx = buildSessionContext(entries, 'b1');
      expect(ctx.messages).toHaveLength(1);
      expect((ctx.messages[0] as any).role).toBe('user');
      expect((ctx.messages[0] as any).content[0].text).toContain('branch summary text');
    });

    it('emits a custom message entry as a custom message', () => {
      const entries: SessionEntry[] = [
        { type: 'custom_message', id: 'c1', parentId: null, timestamp: 't', customType: 'note', content: 'note body', display: true },
      ];
      const ctx = buildSessionContext(entries, 'c1');
      expect((ctx.messages[0] as any).role).toBe('user');
      expect((ctx.messages[0] as any).content[0].text).toBe('note body');
    });

    it('emits the compaction summary and the kept messages after it', () => {
      const entries: SessionEntry[] = [
        msg('m1', null, { role: 'user', content: 'old 1' }),
        msg('m2', 'm1', { role: 'assistant', content: 'old 2' }),
        { type: 'compaction', id: 'k1', parentId: 'm2', timestamp: 't', summary: 'the summary', firstKeptEntryId: 'm2', tokensBefore: 10 },
        msg('m3', 'k1', { role: 'user', content: 'new 1' }),
      ];
      const ctx = buildSessionContext(entries, 'm3');
      const texts = ctx.messages.map((m: any) => (typeof m.content === 'string' ? m.content : m.content?.[0]?.text ?? ''));
      expect(texts.some(t => t.includes('the summary'))).toBe(true);
      expect(texts.some(t => t.includes('new 1'))).toBe(true);
      // m1 was dropped (it precedes the compaction and is not the first kept entry)
      expect(texts.some(t => t.includes('old 1'))).toBe(false);
    });

    it('keeps messages before the compaction that start at firstKeptEntryId', () => {
      const entries: SessionEntry[] = [
        msg('m1', null, { role: 'user', content: 'dropped' }),
        msg('m2', 'm1', { role: 'assistant', content: 'kept-before' }),
        { type: 'compaction', id: 'k1', parentId: 'm2', timestamp: 't', summary: 'sum', firstKeptEntryId: 'm2', tokensBefore: 10 },
      ];
      const ctx = buildSessionContext(entries, 'k1');
      const texts = ctx.messages.map((m: any) => (typeof m.content === 'string' ? m.content : m.content?.[0]?.text ?? ''));
      expect(texts.some(t => t.includes('dropped'))).toBe(false);
      expect(texts.some(t => t.includes('kept-before'))).toBe(true);
    });

    it('drops pre-compaction messages when firstKeptEntryId is missing from the path', () => {
      const entries: SessionEntry[] = [
        msg('m1', null, { role: 'user', content: 'gone' }),
        msg('m2', 'm1', { role: 'assistant', content: 'also gone' }),
        { type: 'compaction', id: 'k1', parentId: 'm2', timestamp: 't', summary: 'sum', firstKeptEntryId: 'unknown-id', tokensBefore: 10 },
      ];
      const ctx = buildSessionContext(entries, 'k1');
      expect(ctx.messages).toHaveLength(1); // only the compaction summary
      expect((ctx.messages[0] as any).content[0].text).toContain('sum');
    });

    it('emits only the summary when the compaction is the first entry', () => {
      const entries: SessionEntry[] = [
        { type: 'compaction', id: 'k1', parentId: null, timestamp: 't', summary: 'first', firstKeptEntryId: 'x', tokensBefore: 5 },
      ];
      const ctx = buildSessionContext(entries, 'k1');
      expect(ctx.messages).toHaveLength(1);
      expect((ctx.messages[0] as any).content[0].text).toContain('first');
    });

    it('ignores entries that are not converted to LLM messages', () => {
      const entries: SessionEntry[] = [
        { type: 'label', id: 'l1', parentId: null, timestamp: 't', targetId: 'x', label: 'y' },
        { type: 'session_info', id: 's1', parentId: 'l1', timestamp: 't', name: 'n' },
        { type: 'custom', id: 'c1', parentId: 's1', timestamp: 't', customType: 'note' },
      ];
      expect(buildSessionContext(entries, 'c1').messages).toEqual([]);
    });
  });

  // ========================================================================
  // setSessionFile / newSession / index building
  // ========================================================================

  describe('setSessionFile()', () => {
    function header(id: string, version = 4): SessionHeader {
      return { type: 'session', version, id, timestamp: new Date().toISOString(), cwd: '/c' };
    }

    it('loads existing entries and marks the session flushed', () => {
      const file = join(tempDir, 'existing.jsonl');
      writeFileSync(file, [
        JSON.stringify(header('sid')),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'hi' } }),
      ].join('\n') + '\n');
      const manager = SessionManager.inMemory(tempDir);
      manager.setSessionFile(file);
      expect(manager.getSessionId()).toBe('sid');
      expect(manager.getEntry('m1')).toBeDefined();
      expect(manager.getLeafId()).toBe('m1');
    });

    it('rewrites a file that exists but has no entries', () => {
      const file = join(tempDir, 'blank.jsonl');
      writeFileSync(file, '   \n');
      const manager = SessionManager.inMemory(tempDir);
      (manager as any).persist = true;
      manager.setSessionFile(file);
      const content = readFileSync(file, 'utf8');
      expect(content).toContain('"type":"session"');
      expect(manager.getEntries()).toEqual([]);
      expect(manager.getLeafId()).toBeNull();
    });

    it('migrates a legacy file on disk, not just in memory', () => {
      // Đã sửa: setSessionFile so version TRÊN ĐĨA < CURRENT ⇒ _rewriteFile()
      // chạy. Trước đây migrate in-memory khiến lời gọi migrate thứ hai luôn
      // trả false ⇒ file giữ version 1 và thiếu id, parentId của entry append
      // sau đó trỏ tới id không tồn tại trên đĩa.
      const file = join(tempDir, 'legacy.jsonl');
      writeFileSync(file, [
        JSON.stringify(header('legacy-sid', 1)),
        JSON.stringify({ type: 'message', timestamp: 't1', message: { role: 'hookMessage', content: 'x' } }),
      ].join('\n') + '\n');
      const manager = SessionManager.inMemory(tempDir);
      (manager as any).persist = true;
      manager.setSessionFile(file);
      // in-memory state is migrated
      expect((manager.getHeader() as any).version).toBe(4);
      expect(manager.getEntries()[0].id).toEqual(expect.any(String));
      expect((manager.getEntries()[0] as any).message.role).toBe('custom');
      // ...and now the file on disk is migrated too
      const onDisk = readFileSync(file, 'utf8');
      expect(onDisk).not.toContain('"version":1');
      expect(onDisk).toContain('"version":4');
      expect(onDisk).toContain('"id"');
      expect(onDisk).toContain('"parentId"');
    });

    it('appends to a legacy file after rewriting it with stable ids', () => {
      // Đã sửa: load → rewrite (v3 + id) ⇒ entry append có parentId tồn tại
      // trên đĩa, chain không đứt khi load lại.
      const file = join(tempDir, 'legacy-append.jsonl');
      writeFileSync(file, [
        JSON.stringify(header('legacy-sid', 1)),
        JSON.stringify({ type: 'message', timestamp: 't1', message: { role: 'user', content: 'first' } }),
      ].join('\n') + '\n');
      const manager = SessionManager.open(file, tempDir, '/c');
      manager.appendMessage({ role: 'user', content: 'second' });
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(3);
      // the two original lines were rewritten to the current version
      expect(JSON.parse(lines[0]).version).toBe(4);
      expect(JSON.parse(lines[1]).id).toEqual(expect.any(String));
      // and the appended entry points at an id that exists on disk
      const appended = JSON.parse(lines[2]);
      expect(appended.parentId).toEqual(expect.any(String));
      expect(lines.some(l => JSON.parse(l).id === appended.parentId)).toBe(true);
    });

    it('creates a new session when the file does not exist', () => {
      const file = join(tempDir, 'brand-new.jsonl');
      const manager = SessionManager.inMemory(tempDir);
      manager.setSessionFile(file);
      expect(manager.getSessionFile()).toBe(file);
      expect(manager.getSessionId()).toEqual(expect.any(String));
      expect(manager.getEntries()).toEqual([]);
    });

    it('generates a session id when the header carries none', () => {
      const file = join(tempDir, 'no-id.jsonl');
      writeFileSync(file, JSON.stringify({ type: 'session', version: 4, timestamp: 't', cwd: '/c' }) + '\n');
      const manager = SessionManager.inMemory(tempDir);
      manager.setSessionFile(file);
      expect(manager.getSessionId()).toEqual(expect.any(String));
      expect(manager.getSessionId()).not.toBe('');
    });

    it('removes labels that are later cleared', () => {
      const file = join(tempDir, 'labels.jsonl');
      const entries = [
        JSON.stringify(header('sid')),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't1', message: { role: 'user', content: 'a' } }),
        JSON.stringify({ type: 'label', id: 'l1', parentId: 'm1', timestamp: 't2', targetId: 'm1', label: 'kept' }),
        JSON.stringify({ type: 'label', id: 'l2', parentId: 'l1', timestamp: 't3', targetId: 'm1', label: undefined }),
      ];
      writeFileSync(file, entries.join('\n') + '\n');
      const manager = SessionManager.inMemory(tempDir);
      manager.setSessionFile(file);
      expect(manager.getLabel('m1')).toBeUndefined();
    });
  });

  describe('newSession()', () => {
    it('uses the provided id and records the parent session', () => {
      const manager = SessionManager.inMemory(tempDir);
      const id = manager.newSession({ id: 'fixed-id', parentSession: 'parent-id' })!;
      const header = manager.getHeader()!;
      expect(header.id).toBe('fixed-id');
      expect(header.parentSession).toBe('parent-id');
      expect(manager.getSessionId()).toBe('fixed-id');
      // a non-persisted manager has no session file path to return
      expect(id).toBeUndefined();
    });

    it('clears previously loaded entries', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'x' });
      manager.newSession();
      expect(manager.getEntries()).toEqual([]);
      expect(manager.getLeafId()).toBeNull();
      expect(manager.getLeafEntry()).toBeUndefined();
    });

    it('creates a session file path under the session dir when persisted', () => {
      const dir = join(tempDir, 'persisted');
      const manager = SessionManager.create('/cwd', dir);
      manager.appendMessage({ role: 'user', content: 'x' });
      expect(manager.getSessionFile()).toContain(dir);
      expect(existsSync(manager.getSessionFile()!)).toBe(true);
    });
  });

  describe('entry accessors', () => {
    it('getHeader returns null when no header entry is present', () => {
      const manager = SessionManager.inMemory(tempDir);
      const file = join(tempDir, 'no-header.jsonl');
      writeFileSync(file, JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: {} }) + '\n');
      manager.setSessionFile(file);
      // Đã sửa: ép về null cho đúng kiểu đã khai (SessionHeader | null).
      expect(manager.getHeader()).toBeNull();
    });

    it('getChildren returns an empty array for an unknown parent', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'x' });
      expect(manager.getChildren('nope')).toEqual([]);
    });

    it('getChildren returns entries in insertion order', () => {
      const manager = SessionManager.inMemory(tempDir);
      const root = manager.appendMessage({ role: 'user', content: 'root' });
      manager.branch(root);
      const c1 = manager.appendMessage({ role: 'assistant', content: 'c1' });
      manager.branch(root);
      const c2 = manager.appendMessage({ role: 'assistant', content: 'c2' });
      const children = manager.getChildren(root);
      expect(children.map(e => e.id)).toEqual([c1, c2]);
    });

    it('getBranch stops when the leaf has no parent chain', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'x' });
      const branch = manager.getBranch(manager.getLeafId()!);
      expect(branch).toHaveLength(1);
    });

    it('getBranch returns nothing when there is no leaf', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'x' });
      manager.resetLeaf();
      expect(manager.getBranch()).toEqual([]);
    });

    it('getLeafEntry returns the current leaf entry', () => {
      const manager = SessionManager.inMemory(tempDir);
      const id = manager.appendMessage({ role: 'user', content: 'x' });
      expect(manager.getLeafEntry()?.id).toBe(id);
      manager.resetLeaf();
      expect(manager.getLeafEntry()).toBeUndefined();
    });

    it('exposes cwd, session dir and persistence flag', () => {
      const dir = join(tempDir, 'meta');
      const manager = SessionManager.create('/my/cwd', dir);
      expect(manager.getCwd()).toBe('/my/cwd');
      expect(manager.getSessionDir()).toBe(dir);
      expect(manager.isPersisted()).toBe(true);
      const memory = SessionManager.inMemory('/other');
      expect(memory.isPersisted()).toBe(false);
      expect(memory.getSessionDir()).toBe('');
    });
  });

  // ========================================================================
  // Appending entries / names
  // ========================================================================

  describe('append helpers', () => {
    it('appends every entry type and keeps the leaf updated', () => {
      const manager = SessionManager.inMemory(tempDir);
      const ids = [
        manager.appendMessage({ role: 'user', content: 'hi' }),
        manager.appendThinkingLevelChange('high'),
        manager.appendModelChange('openai', 'gpt-4o'),
        manager.appendCompaction('sum', 'first', 100, { readFiles: ['a.ts'] }, true),
        manager.appendCustomEntry('note', { k: 1 }),
        manager.appendSessionInfo('  spaced name  '),
        manager.appendCustomMessageEntry('toast', ['hello'], false, { d: 1 }),
      ];
      for (const id of ids) {
        expect(manager.getEntry(id)).toBeDefined();
      }
      expect(manager.getLeafId()).toBe(ids[ids.length - 1]);
      expect(manager.getEntries()).toHaveLength(ids.length);
      const compaction = manager.getEntry(ids[3]) as any;
      expect(compaction.fromHook).toBe(true);
      expect(compaction.details.readFiles).toEqual(['a.ts']);
      const customMessage = manager.getEntry(ids[6]) as any;
      expect(customMessage.display).toBe(false);
      expect(customMessage.details).toEqual({ d: 1 });
    });

    it('appendEntry stores an entry that already has its ids', () => {
      const manager = SessionManager.inMemory(tempDir);
      const entry: SessionEntry = {
        type: 'custom',
        id: 'manual',
        parentId: null,
        timestamp: '2024-01-01T00:00:00Z',
        customType: 'manual',
        data: { a: 1 },
      };
      manager.appendEntry(entry);
      expect(manager.getEntry('manual')).toBe(entry);
      expect(manager.getLeafId()).toBe('manual');
    });

    it('setSessionName appends a session_info entry that getSessionName reads back', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.setSessionName('my session');
      expect(manager.getSessionName()).toBe('my session');
      manager.setSessionName('   ');
      expect(manager.getSessionName()).toBe('');
    });

    it('appendLabelChange(undefined) clears a previously set label', () => {
      const manager = SessionManager.inMemory(tempDir);
      const id = manager.appendMessage({ role: 'user', content: 'x' });
      manager.appendLabelChange(id, 'first');
      expect(manager.getLabel(id)).toBe('first');
      manager.appendLabelChange(id, undefined);
      expect(manager.getLabel(id)).toBeUndefined();
    });

    it('appends entries to disk when persisted (flush on first entry)', () => {
      const dir = join(tempDir, 'append-persist');
      const manager = SessionManager.create('/cwd', dir);
      const file = manager.getSessionFile()!;
      manager.appendMessage({ role: 'user', content: 'first' });
      expect(existsSync(file)).toBe(true);
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(JSON.parse(lines[0]).type).toBe('session');
      expect(JSON.parse(lines[1]).message.content).toBe('first');
      manager.appendMessage({ role: 'assistant', content: 'second' });
      const more = readFileSync(file, 'utf8').trim().split('\n');
      expect(more).toHaveLength(3);
    });
  });

  // ========================================================================
  // Tree / search / branch
  // ========================================================================

  describe('tree building', () => {
    it('treats an entry whose parent is itself as a root', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendEntry({
        type: 'message',
        id: 'self-parent',
        parentId: 'self-parent',
        timestamp: '2024-01-01T00:00:00Z',
        message: { role: 'user', content: 'x' },
      });
      const tree = manager.getTree();
      expect(tree).toHaveLength(1);
      expect(tree[0].entry.id).toBe('self-parent');
    });

    it('treats entries with a missing parent as roots', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'root' });
      manager.appendEntry({
        type: 'message',
        id: 'orphan',
        parentId: 'unknown',
        timestamp: '2024-01-01T00:00:00Z',
        message: { role: 'user', content: 'orphan' },
      });
      const ids = manager.getTree().map(n => n.entry.id);
      expect(ids).toContain('orphan');
      expect(ids).toHaveLength(2);
    });

    it('attaches label and label timestamp to tree nodes', () => {
      const manager = SessionManager.inMemory(tempDir);
      const id = manager.appendMessage({ role: 'user', content: 'x' });
      const labelId = manager.appendLabelChange(id, 'tag');
      const labelEntry = manager.getEntry(labelId) as any;
      const node = manager.getTree()[0];
      expect(node.label).toBe('tag');
      expect(node.labelTimestamp).toBe(labelEntry.timestamp);
    });

    it('orders sibling children by timestamp', () => {
      const manager = SessionManager.inMemory(tempDir);
      const root = manager.appendMessage({ role: 'user', content: 'root' });
      manager.branch(root);
      const first = manager.appendMessage({ role: 'assistant', content: '1' });
      manager.branch(root);
      const second = manager.appendMessage({ role: 'assistant', content: '2' });
      const children = manager.getTree()[0].children;
      expect(children.map(c => c.entry.id)).toEqual([first, second]);
    });
  });

  describe('search helpers', () => {
    it('findByLabel returns the entries carrying a matching label', () => {
      const manager = SessionManager.inMemory(tempDir);
      const a = manager.appendMessage({ role: 'user', content: 'a' });
      const b = manager.appendMessage({ role: 'user', content: 'b' });
      manager.appendLabelChange(a, 'alpha');
      manager.appendLabelChange(b, 'beta');
      expect(manager.findByLabel('alph').map(e => e.id)).toEqual([a]);
      expect(manager.findByLabel('nomatch')).toEqual([]);
    });

    it('findByTypes returns entries of the requested types', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'a' });
      manager.appendThinkingLevelChange('high');
      manager.appendCustomEntry('note');
      expect(manager.findByTypes(['message', 'custom'])).toHaveLength(2);
      expect(manager.findByTypes([])).toEqual([]);
    });

    it('searchMessages matches message content case-insensitively', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'Hello World' });
      manager.appendMessage({ role: 'user', content: 'nothing here' });
      manager.appendThinkingLevelChange('high');
      expect(manager.searchMessages('hello')).toHaveLength(1);
      expect(manager.searchMessages('WORLD')).toHaveLength(1);
      expect(manager.searchMessages('zzz')).toEqual([]);
    });

    it('getLatestCompactionEntry returns null without a compaction entry', () => {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendMessage({ role: 'user', content: 'a' });
      expect(manager.getLatestCompactionEntry(manager.getBranch())).toBeNull();
    });
  });

  // ========================================================================
  // Export / import
  // ========================================================================

  describe('export / import round trips', () => {
    function buildManager(): SessionManager {
      const manager = SessionManager.inMemory(tempDir);
      manager.appendSessionInfo('exported');
      manager.appendMessage({ role: 'user', content: 'hello' });
      manager.appendLabelChange(manager.getEntries()[0].id, 'tag');
      return manager;
    }

    it('exportSession() without arguments returns the plain JSON', () => {
      const manager = buildManager();
      const json = (manager as any).exportSession();
      const data = JSON.parse(json);
      expect(data.header.id).toBe(manager.getSessionId());
      expect(data.entries).toHaveLength(manager.getEntries().length);
      expect(Object.keys(data.labels)).toHaveLength(1);
    });

    it('importSession restores a plain export into a new manager', () => {
      const manager = buildManager();
      const dir = join(tempDir, 'import-plain');
      const imported = SessionManager.importSession('/new-cwd', dir, manager.exportSession(false));
      expect(imported.getSessionId()).toBe(manager.getSessionId());
      expect(imported.getCwd()).toBe('/new-cwd');
      expect(imported.getEntries()).toHaveLength(manager.getEntries().length);
      expect(imported.getSessionName()).toBe('exported');
      expect(imported.getLabel(manager.getEntries()[0].id)).toBe('tag');
      // the imported session is persisted under the new session dir
      expect(imported.isPersisted()).toBe(true);
      expect(imported.getSessionFile()).toContain(dir);
    });

    it('importSession migrates legacy bashExecution roles from an old export', () => {
      // Hồi quy: import export v3 KHÔNG đi qua parseSessionEntries ⇒ nếu thiếu
      // migrateToCurrentVersion, role "bashExecution" cũ sống sót và bị
      // convert-to-llm bỏ âm thầm khi resume session.
      const manager = buildManager();
      const exported = JSON.parse(manager.exportSession(false));
      exported.header.version = 3;
      exported.entries.push({
        type: 'message', id: 'legacy-bash', parentId: null, timestamp: 't',
        message: { role: 'bashExecution', command: 'ls', output: 'a', exitCode: 0, cancelled: false, truncated: false, timestamp: 1 },
      });
      const dir = join(tempDir, 'import-legacy-v3');
      const imported = SessionManager.importSession('/new-cwd', dir, JSON.stringify(exported));
      expect((imported.getHeader() as any).version).toBe(4);
      const entry = imported.getEntry('legacy-bash') as any;
      expect(entry.message.role).toBe('inappExecution');
      expect(entry.message.command).toBe('ls');
    });

    it('importSession restores an encrypted export with the right password', () => {
      const manager = buildManager();
      const dir = join(tempDir, 'import-enc');
      const encrypted = manager.exportSession(true, 'pw');
      const imported = SessionManager.importSession('/new-cwd', dir, encrypted, 'pw');
      expect(imported.getSessionId()).toBe(manager.getSessionId());
      expect(imported.getEntries()).toHaveLength(manager.getEntries().length);
    });

    it('rejects an encrypted import without a password', () => {
      const manager = buildManager();
      const dir = join(tempDir, 'import-nopw');
      const encrypted = manager.exportSession(true, 'pw');
      expect(() => SessionManager.importSession('/cwd', dir, encrypted)).toThrow('Password required');
    });

    it('rejects an encrypted import with a wrong password', () => {
      const manager = buildManager();
      const dir = join(tempDir, 'import-wrong');
      const encrypted = manager.exportSession(true, 'pw');
      expect(() => SessionManager.importSession('/cwd', dir, encrypted, 'nope')).toThrow('Failed to decrypt session');
      expect(() => SessionManager.importSession('/cwd', dir, encrypted, 'nope')).toThrow(/decrypt/);
    });

    it('exports the v:2 AES wrapper (F-22) and requires a password', () => {
      const manager = buildManager();
      const encrypted = manager.exportSession(true, 'pw');
      const wrapper = JSON.parse(encrypted);
      expect(wrapper.v).toBe(2);
      expect(wrapper.alg).toBe('aes-256-gcm');
      const dir = join(tempDir, 'import-v2');
      expect(() => SessionManager.importSession('/cwd', dir, JSON.stringify({ v: 2, alg: 'aes-256-gcm', data: wrapper.data }))).toThrow('Password required');
      const ok = SessionManager.importSession('/cwd', dir, JSON.stringify(wrapper), 'pw');
      expect(ok.getSessionId()).toBe(manager.getSessionId());
    });

    it('still imports a legacy v:1 XOR wrapper (backward compat, F-22)', () => {
      const manager = buildManager();
      const dir = join(tempDir, 'import-v1-legacy');
      // Wrapper v1 cũ đúng định dạng lịch sử: payload JSON thật mã hóa XOR.
      const legacy = JSON.stringify({
        v: 1,
        alg: 'xor',
        data: encryptSessionText(manager.exportSession(false), 'pw'),
      });
      expect(() => SessionManager.importSession('/cwd', dir, legacy)).toThrow('Password required');
      const ok = SessionManager.importSession('/cwd', dir, legacy, 'pw');
      expect(ok.getSessionId()).toBe(manager.getSessionId());
      expect(ok.getEntries()).toHaveLength(manager.getEntries().length);
    });

    it('imports a JSONL document that is not a JSON object', () => {
      const jsonl = [
        JSON.stringify({ type: 'session', version: 4, id: 'jsonl-id', timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'from jsonl' } }),
      ].join('\n') + '\n';
      const dir = join(tempDir, 'import-jsonl');
      const imported = SessionManager.importSession('/cwd', dir, jsonl);
      expect(imported.getSessionId()).toBe('jsonl-id');
      expect(imported.getEntries()).toHaveLength(1);
      expect(imported.getSessionFile()).toContain(dir);
    });

    it('imports a JSONL document that looks like session content but is invalid UTF8-ish JSON', () => {
      const dir = join(tempDir, 'import-bad');
      expect(() => SessionManager.importSession('/cwd', dir, 'not json and not a line')).toThrow('Invalid JSON');
      expect(() => SessionManager.importSession('/cwd', dir, 'not json and not a line')).not.toThrow(/Invalid session file/);
    });

    it('rejects a session payload that is neither a JSONL session nor a valid export (documents current behaviour)', () => {
      const dir = join(tempDir, 'import-nohdr');
      // A single JSON object parses fine, but it is neither an encrypted wrapper
      // nor an export, so entries becomes [undefined] and the rebuild throws.
      // BUG (not fixed): importSession() never validates that a plain payload has
      // a header, so the user sees a TypeError instead of a clear message.
      expect(() => SessionManager.importSession('/cwd', dir, JSON.stringify({ type: 'message', id: 'm1' })))
        .toThrow();
      expect(() => SessionManager.importSession('/cwd', dir, JSON.stringify({ entries: [] })))
        .toThrow();
    });

    it('rejects a multi-line document whose lines are not all JSON objects', () => {
      const dir = join(tempDir, 'import-bad2');
      expect(() => SessionManager.importSession('/cwd', dir, 'not json and not a line')).toThrow('Invalid JSON');
    });
  });

  describe('importFromJsonlText', () => {
    it('imports and rewrites a valid JSONL document', () => {
      const jsonl = [
        JSON.stringify({ type: 'session', version: 4, id: 'j-id', timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'hi' } }),
      ].join('\n') + '\n';
      const dir = join(tempDir, 'jsonl-import');
      const manager = SessionManager.importFromJsonlText('/cwd', dir, jsonl);
      expect(manager.getSessionId()).toBe('j-id');
      expect(manager.getEntries()).toHaveLength(1);
      const file = manager.getSessionFile()!;
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, 'utf8')).toContain('j-id');
    });

    it('migrates a legacy JSONL document while importing', () => {
      const jsonl = [
        JSON.stringify({ type: 'session', version: 1, id: 'legacy-id', timestamp: 't', cwd: '/c' }),
        JSON.stringify({ type: 'message', timestamp: 't1', message: { role: 'user', content: 'old' } }),
      ].join('\n') + '\n';
      const dir = join(tempDir, 'jsonl-legacy');
      const manager = SessionManager.importFromJsonlText('/cwd', dir, jsonl);
      expect(manager.getEntries()[0].id).toEqual(expect.any(String));
      expect(readFileSync(manager.getSessionFile()!, 'utf8')).toContain('"version":4');
    });

    it('throws when the session header is missing', () => {
      const dir = join(tempDir, 'jsonl-nohdr');
      expect(() => SessionManager.importFromJsonlText('/cwd', dir, JSON.stringify({ type: 'message', id: 'm' }) + '\n'))
        .toThrow('Invalid session file: missing session header');
    });
  });

  describe('encryption helpers', () => {
    it('round trips a password of every length, including empty', () => {
      for (const password of ['', 'a', 'a-longer-password-than-thirty-two-characters!!']) {
        const encrypted = encryptSessionText('secret payload', password);
        expect(typeof encrypted).toBe('string');
        expect(encrypted).not.toContain('secret');
        expect(decryptSessionText(encrypted, password)).toBe('secret payload');
      }
    });

    it('produces different ciphertext for different passwords', () => {
      const one = encryptSessionText('same text', 'one');
      const two = encryptSessionText('same text', 'two');
      expect(one).not.toBe(two);
    });
  });

  // ========================================================================
  // Static factories and directory scans
  // ========================================================================

  describe('static factories', () => {
    it('create() builds the session dir and a session file', () => {
      const dir = join(tempDir, 'created');
      const manager = SessionManager.create('/cwd', dir);
      expect(existsSync(dir)).toBe(true);
      expect(manager.isPersisted()).toBe(true);
      expect(manager.getSessionFile()).toBeTruthy();
      expect(manager.getHeader()).not.toBeNull();
      // the file itself is only written once the first entry is appended
      manager.appendMessage({ role: 'user', content: 'x' });
      expect(existsSync(manager.getSessionFile()!)).toBe(true);
    });

    it('create() falls back to the agent dir when no session dir is given', () => {
      // SessionManager.create() reads PI_AGENT_DIR directly, so point it at a temp
      // dir instead of the developer's real $HOME.
      tempAgentDir = join(tempDir, 'agent-dir');
      const previous = process.env.PI_AGENT_DIR;
      process.env.PI_AGENT_DIR = tempAgentDir;
      try {
        const manager = SessionManager.create('/cwd');
        expect(manager.getSessionDir()).toContain(tempAgentDir);
        expect(manager.isPersisted()).toBe(true);
      } finally {
        if (previous === undefined) delete process.env.PI_AGENT_DIR;
        else process.env.PI_AGENT_DIR = previous;
      }
    });

    it('open() uses the header cwd unless overridden', () => {
      const file = join(tempDir, 'opened.jsonl');
      writeFileSync(file, [
        JSON.stringify({ type: 'session', version: 4, id: 'opened-id', timestamp: new Date().toISOString(), cwd: '/from-header' }),
      ].join('\n') + '\n');
      const fromHeader = SessionManager.open(file);
      expect(fromHeader.getCwd()).toBe('/from-header');
      const overridden = SessionManager.open(file, undefined, '/override');
      expect(overridden.getCwd()).toBe('/override');
      expect(overridden.getSessionId()).toBe('opened-id');
    });

    it('continueRecent() opens the newest session and creates one otherwise', () => {
      const dir = join(tempDir, 'recent');
      const empty = SessionManager.continueRecent('/cwd', dir);
      expect(empty.getEntries()).toEqual([]);
      expect(empty.getSessionFile()).toBeTruthy();

      const older = join(dir, 'older.jsonl');
      writeFileSync(older, JSON.stringify({ type: 'session', version: 4, id: 'older-id', timestamp: 't', cwd: '/c' }) + '\n');
      const manager = SessionManager.continueRecent('/cwd', dir);
      expect(manager.getSessionId()).toEqual(expect.any(String));
    });

    it('continueRecent() reuses the most recent valid session', async () => {
      const dir = join(tempDir, 'recent-valid');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'a.jsonl');
      writeFileSync(file, [
        JSON.stringify({ type: 'session', version: 4, id: 'reuse-id', timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 't', message: { role: 'user', content: 'kept' } }),
      ].join('\n') + '\n');
      await new Promise(resolve => setTimeout(resolve, 5));
      const manager = SessionManager.continueRecent('/cwd', dir);
      expect(manager.getSessionId()).toBe('reuse-id');
      expect(manager.getEntries()).toHaveLength(1);
    });

    it('continueRecent() skips invalid session files', () => {
      const dir = join(tempDir, 'recent-invalid');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'broken.jsonl'), 'not a session\n');
      const manager = SessionManager.continueRecent('/cwd', dir);
      expect(manager.getSessionId()).toEqual(expect.any(String));
      expect(manager.getEntries()).toEqual([]);
    });

    it('inMemory() defaults to the process cwd', () => {
      const manager = SessionManager.inMemory();
      expect(manager.getCwd()).toBe(process.cwd());
      expect(manager.isPersisted()).toBe(false);
      expect(manager.getSessionFile()).toBeUndefined();
    });
  });

  describe('list / listAll', () => {
    function sessionFile(dir: string, name: string, id: string): string {
      const path = join(dir, name);
      writeFileSync(path, [
        JSON.stringify({ type: 'session', version: 4, id, timestamp: new Date().toISOString(), cwd: '/c' }),
        JSON.stringify({ type: 'message', id: `m-${id}`, parentId: null, timestamp: 't', message: { role: 'user', content: `msg ${id}` } }),
      ].join('\n') + '\n');
      return path;
    }

    it('list() returns an empty array for a missing directory', async () => {
      expect(await SessionManager.list('/cwd', join(tempDir, 'nope'))).toEqual([]);
    });

    it('list() sorts sessions by modified time, newest first', async () => {
      const dir = join(tempDir, 'list');
      mkdirSync(dir, { recursive: true });
      sessionFile(dir, 'a.jsonl', 'a');
      await new Promise(resolve => setTimeout(resolve, 5));
      sessionFile(dir, 'b.jsonl', 'b');
      const infos = await SessionManager.list('/cwd', dir);
      expect(infos.map(i => i.id)).toEqual(['b', 'a']);
      expect(infos[0].messageCount).toBe(1);
      expect(infos[0].firstMessage).toBe('msg b');
    });

    it('list() ignores files that are not valid sessions', async () => {
      const dir = join(tempDir, 'list-invalid');
      mkdirSync(dir, { recursive: true });
      sessionFile(dir, 'good.jsonl', 'good');
      writeFileSync(join(dir, 'bad.jsonl'), 'not json\n');
      writeFileSync(join(dir, 'notes.txt'), 'hello');
      const infos = await SessionManager.list('/cwd', dir);
      expect(infos.map(i => i.id)).toEqual(['good']);
    });

    it('listAll() aggregates every project directory under the agent dir', async () => {
      tempAgentDir = join(tempDir, 'agent-all');
      const sessionsRoot = join(tempAgentDir, 'sessions');
      mkdirSync(join(sessionsRoot, 'proj-a'), { recursive: true });
      mkdirSync(join(sessionsRoot, 'proj-b'), { recursive: true });
      sessionFile(join(sessionsRoot, 'proj-a'), 'a.jsonl', 'a');
      sessionFile(join(sessionsRoot, 'proj-b'), 'b.jsonl', 'b');
      const infos = await SessionManager.listAll();
      expect(infos.map(i => i.id).sort()).toEqual(['a', 'b']);
    });

    it('listAll() returns an empty array when the sessions root is missing', async () => {
      tempAgentDir = join(tempDir, 'agent-empty');
      expect(await SessionManager.listAll()).toEqual([]);
    });
  });
});
