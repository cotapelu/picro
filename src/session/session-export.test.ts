// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for session-export.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { exportSessionToJsonl, serializeSessionBranch, createShareTrailingEntries } from './session-export.js';
import { randomUUID } from 'crypto';
import { readFileSync, unlinkSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

function createMockSessionManager() {
  const entries: any[] = [];
  let header: any = { type: 'session', id: 'test-session', version: 3, timestamp: new Date().toISOString(), cwd: '/test' };
  let leafId: string | null = 'leaf-123';

  return {
    getEntries: vi.fn().mockReturnValue(entries),
    getHeader: vi.fn().mockReturnValue(header),
    getLeafId: vi.fn().mockReturnValue(leafId),
    addEntry: (entry: any) => {
      entries.push(entry);
      leafId = entry.id;
    },
    setEntries: (newEntries: any[]) => {
      entries.length = 0;
      entries.push(...newEntries);
      leafId = entries[entries.length - 1]?.id ?? null;
    },
    setHeader: (h: any) => { header = h; },
  };
}

describe('createShareTrailingEntries', () => {
  it('should create trailing entry with correct structure', () => {
    const systemPrompt = 'Test system prompt';
    const tools = [
      { name: 'read', description: 'Read file', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
    ];

    const entries = createShareTrailingEntries({} as any, 'parent-123', '2025-01-01T00:00:00Z', systemPrompt, tools);

    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.type).toBe('custom');
    expect(entry.customType).toBe('pi.share');
    expect(entry.id).toBeDefined();
    expect(entry.id.length).toBe(8);
    expect(entry.parentId).toBe('parent-123');
    expect(entry.timestamp).toBe('2025-01-01T00:00:00Z');
    expect(entry.data.systemPrompt).toBe(systemPrompt);
    expect(entry.data.tools).toEqual(tools);
  });

  it('should generate unique IDs', () => {
    const entries1 = createShareTrailingEntries({} as any, null, '2025-01-01T00:00:00Z', 'prompt', []);
    const entries2 = createShareTrailingEntries({} as any, null, '2025-01-01T00:00:00Z', 'prompt', []);
    
    expect(entries1[0].id).not.toBe(entries2[0].id);
  });
});

describe('exportSessionToJsonl', () => {
  let testFile: string;
  let mockSession: ReturnType<typeof createMockSessionManager>;

  beforeEach(() => {
    testFile = join(tmpdir(), `session-export-test-${Date.now()}.jsonl`);
    mockSession = createMockSessionManager();
  });

  afterEach(() => {
    try { unlinkSync(testFile); } catch { }
  });

  it('should export session to JSONL file', () => {
    const entries = [
      { type: 'message', id: 'msg-1', parentId: null, timestamp: '2025-01-01T00:00:01Z', message: { role: 'user', content: 'Hello' } },
    ];
    mockSession.setEntries(entries);

    exportSessionToJsonl(mockSession, testFile, (parentId, timestamp) => [
      { type: 'custom', customType: 'pi.share', id: 'share1', parentId, timestamp, data: { systemPrompt: '', tools: [] } }
    ]);

    const content = readFileSync(testFile, 'utf8');
    const lines = content.trim().split('\n');
    
    expect(lines.length).toBe(3); // header + 1 message + 1 trailing
    expect(JSON.parse(lines[0]).type).toBe('session');
    expect(JSON.parse(lines[1]).type).toBe('message');
    expect(JSON.parse(lines[2]).customType).toBe('pi.share');
  });

  it('should include header', () => {
    mockSession.setEntries([]);
    exportSessionToJsonl(mockSession, testFile, () => []);

    const content = readFileSync(testFile, 'utf8');
    const header = JSON.parse(content.trim().split('\n')[0]);
    expect(header.type).toBe('session');
    expect(header.id).toBe('test-session');
  });

  it('should handle empty entries with empty trailing generator', () => {
    mockSession.setEntries([]);
    mockSession.setHeader({ type: 'session', id: 'test-session', version: 3, timestamp: '2025-01-01T00:00:00Z', cwd: '/test' });
    exportSessionToJsonl(mockSession, testFile, () => []);

    const content = readFileSync(testFile, 'utf8');
    const lines = content.trim().split('\n');
    // With empty trailing generator, only header is written
    expect(lines.length).toBe(1); // header only
  });

  it('should include trailing entries when generator returns entries', () => {
    mockSession.setEntries([]);
    mockSession.setHeader({ type: 'session', id: 'test-session', version: 3, timestamp: '2025-01-01T00:00:00Z', cwd: '/test' });
    exportSessionToJsonl(mockSession, testFile, (parentId, timestamp) => [
      { type: 'custom', customType: 'pi.share', id: 'share1', parentId, timestamp, data: { systemPrompt: '', tools: [] } }
    ]);

    const content = readFileSync(testFile, 'utf8');
    const lines = content.trim().split('\n');
    // header + 1 trailing = 2 lines
    expect(lines.length).toBe(2);
    expect(JSON.parse(lines[1]).customType).toBe('pi.share');
  });
});

describe('serializeSessionBranch', () => {
  let mockSession: ReturnType<typeof createMockSessionManager>;

  beforeEach(() => {
    mockSession = createMockSessionManager();
  });

  it('should serialize branch to JSONL string', () => {
    const entries = [
      { type: 'message', id: 'msg-1', parentId: null, timestamp: '2025-01-01T00:00:01Z', message: { role: 'user', content: 'Hello' } },
    ];
    mockSession.setEntries(entries);
    mockSession.setHeader({ type: 'session', id: 'session-1', version: 3, timestamp: '2025-01-01T00:00:00Z', cwd: '/test' });

    const result = serializeSessionBranch(mockSession, () => []);

    const lines = result.trim().split('\n');
    expect(lines.length).toBe(2); // header + 1 message
    expect(JSON.parse(lines[0]).type).toBe('session');
    expect(JSON.parse(lines[1]).type).toBe('message');
    expect(result.endsWith('\n')).toBe(true);
  });

  it('should include trailing entries', () => {
    mockSession.setEntries([]);
    mockSession.setHeader({ type: 'session', id: 'session-1', version: 3, timestamp: '2025-01-01T00:00:00Z', cwd: '/test' });
    const result = serializeSessionBranch(mockSession, (parentId, timestamp) => [
      { type: 'custom', customType: 'test', id: 't1', parentId, timestamp, data: {} }
    ]);

    const lines = result.trim().split('\n');
    expect(lines.length).toBe(2); // header + 1 trailing
    expect(JSON.parse(lines[1]).customType).toBe('test');
  });
});