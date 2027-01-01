// SPDX-License-Identifier: Apache-2.0
/**
 * Branch coverage tests for compaction module utilities.
 * Covers shouldCompact, findCutPoint, prepareCompaction.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  shouldCompact,
  findCutPoint,
  prepareCompaction,
  estimateTokens,
  estimateContextTokens,
  extractFileOpsFromMessage,
  computeFileLists,
  formatFileOperations,
  createFileOps,
  calculateContextTokens,
  getAssistantUsage,
  estimateContextUsage,
  compactSession,
  compact,
  getMessageFromEntry,
  findValidCutPoints,
  type CompactionPreparation,
} from './compaction.js';
import type { AgentMessage, AssistantMessage } from './agent-types.js';
import type { SessionEntry } from './session-manager.js';

const { loggerMock } = vi.hoisted(() => ({
  loggerMock: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../observability/logger.js', () => ({
  getLogger: () => loggerMock,
}));

// Mock LLM complete so compact() can be exercised without a live provider
vi.mock('../llm/index.js', async () => {
  const actual = await vi.importActual('../llm/index.js');
  return {
    ...actual,
    complete: vi.fn(),
  };
});

function mkMessage(role: 'user' | 'assistant' | 'toolResult', tokenCount: number): AgentMessage {
  const text = 'x'.repeat(tokenCount * 4); // 4 chars per token approx
  const base: AgentMessage = {
    role,
    content: [{ type: 'text', text }],
  };
  if (role === 'assistant') {
    return {
      ...base,
      usage: { total: tokenCount },
    } as AssistantMessage;
  }
  return base;
}

describe('shouldCompact', () => {
  it('returns false when compaction disabled', () => {
    expect(shouldCompact(1000, 8000, { enabled: false, reserveTokens: 1000, keepRecentTokens: 2000 })).toBe(false);
  });

  it('returns false when tokens are within reserve limit', () => {
    // contextTokens=4000, contextWindow=8000, reserveTokens=3000 -> diff=5000, 4000 <= diff -> false
    expect(shouldCompact(4000, 8000, { enabled: true, reserveTokens: 3000, keepRecentTokens: 2000 })).toBe(false);
  });

  it('returns true when tokens exceed reserve limit', () => {
    // tokens=6001, cw=8000, reserve=2000 -> diff=6000, 6001 > diff -> true
    expect(shouldCompact(6001, 8000, { enabled: true, reserveTokens: 2000, keepRecentTokens: 2000 })).toBe(true);
  });
});

describe('findCutPoint', () => {
  it('returns (0, false) when total tokens < keepRecentTokens', () => {
    const msgs = [
      mkMessage('user', 10),
      mkMessage('assistant', 10),
    ];
    const result = findCutPoint(msgs, 1000);
    expect(result.firstKeptIndex).toBe(0);
    expect(result.isSplitTurn).toBe(false);
  });

  it('finds cut point at assistant (split turn)', () => {
    const msgs = [
      mkMessage('user', 100),    // index 0
      mkMessage('assistant', 200), // index 1
      mkMessage('user', 100),    // index 2 (last)
    ];
    // Threshold 250: accumulate from last: idx2=100 (<250), idx1=200 -> total=300>=250 => cut at idx1 (assistant)
    const result = findCutPoint(msgs, 250);
    expect(result.firstKeptIndex).toBe(1);
    expect(result.isSplitTurn).toBe(true);
  });

  it('sets isSplitTurn false when first kept message is user (last)', () => {
    const msgs = [
      mkMessage('user', 50),
      mkMessage('assistant', 50),
      mkMessage('user', 300), // last
    ];
    // Threshold 250: start at last 300 >=250 => cut at idx2 (user)
    const result = findCutPoint(msgs, 250);
    expect(result.firstKeptIndex).toBe(2);
    expect(result.isSplitTurn).toBe(false);
  });
});

describe('prepareCompaction', () => {
  it('returns null when entries empty', () => {
    const result = prepareCompaction([], { enabled: true, reserveTokens: 1000, keepRecentTokens: 500 });
    expect(result).toBeNull();
  });

  it('handles single message entry (kept)', () => {
    const msg = mkMessage('user', 50);
    const entry: SessionEntry = {
      type: 'message',
      id: 'm1',
      parentId: null,
      timestamp: Date.now().toString(),
      message: msg,
    };
    const result = prepareCompaction([entry], { enabled: true, reserveTokens: 1000, keepRecentTokens: 500 });
    expect(result).not.toBeNull();
    expect(result!.messagesToSummarize).toHaveLength(0);
    expect(result!.firstKeptEntryId).toBe('m1');
  });

  it('skips entries that do not contribute to LLM context', () => {
    const entries: SessionEntry[] = [
      { type: 'custom', id: 'c1', parentId: null, timestamp: '1', customType: 'note', data: null },
      { type: 'session_info', id: 's1', parentId: null, timestamp: '2', name: 'demo' },
      { type: 'custom_message', id: 'cm1', parentId: null, timestamp: '3', customType: 'note', content: 'hi', display: true },
      { type: 'thinking_level_change', id: 't1', parentId: null, timestamp: '4', thinkingLevel: 'high' },
      { type: 'model_change', id: 'mc1', parentId: null, timestamp: '5', provider: 'openai', modelId: 'gpt' },
    ];
    expect(prepareCompaction(entries, { enabled: true, reserveTokens: 1000, keepRecentTokens: 500 })).toBeNull();
  });

  it('maps the cut point back to the entry id, not the message index', () => {
    // 3 non-message entries precede 3 message entries; the last message is kept.
    const entries: SessionEntry[] = [
      { type: 'custom', id: 'c1', parentId: null, timestamp: '1', customType: 'note' },
      { type: 'label', id: 'l1', parentId: null, timestamp: '2', targetId: 'x', label: 'l' },
      { type: 'session_info', id: 's1', parentId: null, timestamp: '3', name: 'demo' },
      { type: 'message', id: 'm1', parentId: null, timestamp: '4', message: mkMessage('user', 100) },
      { type: 'message', id: 'm2', parentId: null, timestamp: '5', message: mkMessage('assistant', 100) },
      { type: 'message', id: 'm3', parentId: null, timestamp: '6', message: mkMessage('user', 100) },
    ];
    // keepRecentTokens is never reached, so index 0 (entry m1) is the first kept.
    const result = prepareCompaction(entries, { enabled: true, reserveTokens: 1000, keepRecentTokens: 100000 })!;
    expect(result.firstKeptEntryId).toBe('m1');
    expect(result.messagesToSummarize).toHaveLength(0);
    expect(result.turnPrefixMessages).toHaveLength(0);
  });

  it('includes the split turn message in turnPrefixMessages', () => {
    const entries: SessionEntry[] = [
      { type: 'message', id: 'm1', parentId: null, timestamp: '1', message: mkMessage('user', 50) },
      { type: 'message', id: 'm2', parentId: null, timestamp: '2', message: mkMessage('assistant', 50) },
      { type: 'message', id: 'm3', parentId: null, timestamp: '3', message: mkMessage('user', 300) },
    ];
    // idx2 = 300 tokens >= 250 -> cut at idx2 which is a user message (not a split turn)
    const kept = prepareCompaction(entries, { enabled: true, reserveTokens: 1000, keepRecentTokens: 250 })!;
    expect(kept.isSplitTurn).toBe(false);
    expect(kept.turnPrefixMessages).toHaveLength(0);
    expect(kept.messagesToSummarize).toHaveLength(2);

    // A cut that lands on an assistant message splits the turn.
    const big: SessionEntry[] = [
      { type: 'message', id: 'm1', parentId: null, timestamp: '1', message: mkMessage('user', 10) },
      { type: 'message', id: 'm2', parentId: null, timestamp: '2', message: mkMessage('assistant', 400) },
      { type: 'message', id: 'm3', parentId: null, timestamp: '3', message: mkMessage('user', 10) },
    ];
    const split = prepareCompaction(big, { enabled: true, reserveTokens: 1000, keepRecentTokens: 250 })!;
    expect(split.isSplitTurn).toBe(true);
    expect(split.firstKeptEntryId).toBe('m2');
    expect(split.turnPrefixMessages).toHaveLength(1);
    expect(split.turnPrefixMessages[0]).toBe(big[1].message);
    // messagesToSumarize holds the discarded turn prefix
    expect(split.messagesToSummarize).toHaveLength(1);
  });

  it('collects file operations from messages and prior compaction details', () => {
    const readCall: AgentMessage = { role: 'assistant', content: [{ type: 'toolCall', name: 'read', arguments: { path: 'a.ts' } }] } as any;
    const writeCall: AgentMessage = { role: 'assistant', content: [{ type: 'toolCall', name: 'write', arguments: { path: 'b.ts' } }] } as any;
    const editCall: AgentMessage = { role: 'assistant', content: [{ type: 'toolCall', name: 'edit', arguments: { path: 'c.ts' } }] } as any;
    const otherCall: AgentMessage = { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', arguments: { path: 'ignored.ts' } }] } as any;

    const entries: SessionEntry[] = [
      { type: 'compaction', id: 'k1', parentId: null, timestamp: '1', summary: 'old', firstKeptEntryId: 'x', tokensBefore: 10, details: { readFiles: ['old-read.ts'], modifiedFiles: ['old-mod.ts'] } },
      { type: 'message', id: 'm1', parentId: null, timestamp: '2', message: readCall },
      { type: 'message', id: 'm2', parentId: null, timestamp: '3', message: writeCall },
      { type: 'message', id: 'm3', parentId: null, timestamp: '4', message: editCall },
      { type: 'message', id: 'm4', parentId: null, timestamp: '5', message: otherCall },
      { type: 'message', id: 'm5', parentId: null, timestamp: '6', message: mkMessage('user', 1000) },
    ];
    const result = prepareCompaction(entries, { enabled: true, reserveTokens: 1000, keepRecentTokens: 100 })!;
    const lists = computeFileLists(result.fileOps);
    expect(lists.readFiles).toEqual(['a.ts', 'old-read.ts']);
    expect(lists.modifiedFiles).toEqual(['b.ts', 'c.ts', 'old-mod.ts']);
    expect(result.previousSummary).toBe('old');
  });

  it('reports no previous summary when no compaction entry precedes the cut point', () => {
    const entries: SessionEntry[] = [
      { type: 'message', id: 'm1', parentId: null, timestamp: '1', message: mkMessage('user', 10) },
      { type: 'compaction', id: 'k1', parentId: null, timestamp: '2', summary: 'later', firstKeptEntryId: 'm1', tokensBefore: 10 },
      { type: 'message', id: 'm2', parentId: null, timestamp: '3', message: mkMessage('user', 10) },
    ];
    const result = prepareCompaction(entries, { enabled: true, reserveTokens: 1000, keepRecentTokens: 100000 })!;
    expect(result.previousSummary).toBeUndefined();
  });

  it('ignores compaction entries without details when collecting file operations', () => {
    const readCall: AgentMessage = { role: 'assistant', content: [{ type: 'toolCall', name: 'read', arguments: { path: 'a.ts' } }] } as any;
    const entries: SessionEntry[] = [
      { type: 'compaction', id: 'k1', parentId: null, timestamp: '1', summary: 'old', firstKeptEntryId: 'x', tokensBefore: 10 },
      { type: 'message', id: 'm1', parentId: null, timestamp: '2', message: readCall },
      { type: 'message', id: 'm2', parentId: null, timestamp: '3', message: mkMessage('user', 1000) },
    ];
    const result = prepareCompaction(entries, { enabled: true, reserveTokens: 1000, keepRecentTokens: 100 })!;
    const lists = computeFileLists(result.fileOps);
    expect(lists.readFiles).toEqual(['a.ts']);
    expect(lists.modifiedFiles).toEqual([]);
  });

  it('tokensBefore reflects the estimated context usage of all messages', () => {
    const entries: SessionEntry[] = [
      { type: 'message', id: 'm1', parentId: null, timestamp: '1', message: mkMessage('user', 25) },
      { type: 'message', id: 'm2', parentId: null, timestamp: '2', message: mkMessage('assistant', 25) },
      { type: 'message', id: 'm3', parentId: null, timestamp: '3', message: mkMessage('user', 25) },
    ];
    const result = prepareCompaction(entries, { enabled: true, reserveTokens: 1000, keepRecentTokens: 10 })!;
    // the assistant usage (25) is used as the base, plus estimated trailing messages
    expect(result.tokensBefore).toBeGreaterThan(25);
  });
});

// ============================================================================
// Token estimation branches
// ============================================================================

describe('estimateTokens', () => {
  it('counts characters of a plain string user message', () => {
    expect(estimateTokens({ role: 'user', content: 'abcd' } as any)).toBe(1);
    expect(estimateTokens({ role: 'user', content: 'abcde' } as any)).toBe(2); // ceil
  });

  it('returns 0 for a user message with no text blocks', () => {
    expect(estimateTokens({ role: 'user', content: [{ type: 'image', data: 'x' }] } as any)).toBe(0);
    expect(estimateTokens({ role: 'user', content: [] } as any)).toBe(0);
  });

  it('adds text, thinking and tool call arguments for assistant messages', () => {
    const msg = {
      role: 'assistant',
      content: [
        { type: 'text', text: 'abcd' },
        { type: 'thinking', thinking: 'abc' },
        { type: 'toolCall', name: 'read', arguments: { path: 'a' } },
      ],
    } as any;
    // 4 (text) + 3 (thinking) + (4 + {"path":"a"} = 12) = 23 -> ceil(23/4) = 6
    expect(estimateTokens(msg)).toBe(6);
  });

  it('caps tool result content at 30000 characters', () => {
    const capped = estimateTokens({ role: 'toolResult', content: 'x'.repeat(30000) } as any);
    const over = estimateTokens({ role: 'toolResult', content: 'x'.repeat(60000) } as any);
    expect(capped).toBe(7500);
    expect(over).toBe(7500);
    expect(estimateTokens({ role: 'tool', content: 'x'.repeat(40000) } as any)).toBe(7500);
  });

  it('adds a flat cost for image blocks in tool messages', () => {
    const withImage = estimateTokens({ role: 'toolResult', content: [{ type: 'image', data: 'x' }] } as any);
    expect(withImage).toBe(1200); // 4800 chars / 4
  });

  it('estimates inappExecution, branchSummary and compactionSummary messages', () => {
    expect(estimateTokens({ role: 'inappExecution', command: 'ls', output: 'abcd' } as any)).toBe(2);
    expect(estimateTokens({ role: 'inappExecution', command: 'ls' } as any)).toBe(1); // only command counted
    expect(estimateTokens({ role: 'branchSummary', summary: 'x'.repeat(8) } as any)).toBe(2);
    expect(estimateTokens({ role: 'compactionSummary', summary: 'x'.repeat(8) } as any)).toBe(2);
    expect(estimateTokens({ role: 'compactionSummary' } as any)).toBe(0);
  });

  it('returns 0 for unknown roles', () => {
    expect(estimateTokens({ role: 'custom-thing', content: 'abc' } as any)).toBe(0);
    expect(estimateTokens({} as any)).toBe(0);
  });
});

describe('estimateContextTokens', () => {
  it('sums the per message estimates', () => {
    const messages = [
      { role: 'user', content: 'x'.repeat(40) } as any,
      { role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(40) }] } as any,
    ];
    expect(estimateContextTokens(messages)).toBe(20);
    expect(estimateContextTokens([])).toBe(0);
  });
});

describe('calculateContextTokens', () => {
  it('prefers total, then totalTokens, then the part sum', () => {
    expect(calculateContextTokens(undefined)).toBe(0);
    expect(calculateContextTokens(null)).toBe(0);
    expect(calculateContextTokens({ total: 11, totalTokens: 22, input: 1 })).toBe(11);
    expect(calculateContextTokens({ totalTokens: 22, input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })).toBe(22);
    expect(calculateContextTokens({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })).toBe(10);
    expect(calculateContextTokens({})).toBe(0);
  });
});

describe('getAssistantUsage', () => {
  it('returns usage for a normal assistant message', () => {
    const usage = { total: 42 };
    expect(getAssistantUsage({ role: 'assistant', content: [], usage } as any)).toEqual(usage);
  });

  it('returns undefined for aborted, errored or usage-less assistant messages', () => {
    expect(getAssistantUsage({ role: 'assistant', content: [], usage: { total: 1 }, stopReason: 'aborted' } as any)).toBeUndefined();
    expect(getAssistantUsage({ role: 'assistant', content: [], usage: { total: 1 }, stopReason: 'error' } as any)).toBeUndefined();
    expect(getAssistantUsage({ role: 'assistant', content: [] } as any)).toBeUndefined();
  });

  it('returns undefined for non-assistant roles', () => {
    expect(getAssistantUsage({ role: 'user', content: 'x' } as any)).toBeUndefined();
  });
});

describe('estimateContextUsage', () => {
  it('estimates every message when no usage data exists', () => {
    const messages = [
      { role: 'user', content: 'x'.repeat(40) } as any,
      { role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(40) }] } as any,
    ];
    const result = estimateContextUsage(messages);
    expect(result.tokens).toBe(20);
    expect(result.usageTokens).toBe(0);
    expect(result.lastUsageIndex).toBeNull();
    expect(result.trailingTokens).toBe(20);
  });

  it('adds trailing messages after the last assistant usage', () => {
    const messages = [
      { role: 'assistant', content: [], usage: { total: 100 } } as any,
      { role: 'user', content: 'x'.repeat(40) } as any,
      { role: 'user', content: 'y'.repeat(40) } as any,
    ];
    const result = estimateContextUsage(messages);
    expect(result.usageTokens).toBe(100);
    expect(result.lastUsageIndex).toBe(0);
    expect(result.trailingTokens).toBe(20);
    expect(result.tokens).toBe(120);
  });

  it('returns 0 for an empty message list', () => {
    expect(estimateContextUsage([])).toEqual({ tokens: 0, usageTokens: 0, trailingTokens: 0, lastUsageIndex: null });
  });
});

// ============================================================================
// File operation helpers
// ============================================================================

describe('extractFileOpsFromMessage', () => {
  it('records read, write and edit paths from assistant tool calls', () => {
    const fileOps = createFileOps();
    extractFileOpsFromMessage({
      role: 'assistant',
      content: [
        { type: 'toolCall', name: 'read', arguments: { path: 'r.ts' } },
        { type: 'toolCall', name: 'write', arguments: { path: 'w.ts' } },
        { type: 'toolCall', name: 'edit', arguments: { path: 'e.ts' } },
      ],
    } as any, fileOps);
    expect([...fileOps.read]).toEqual(['r.ts']);
    expect([...fileOps.written]).toEqual(['w.ts']);
    expect([...fileOps.edited]).toEqual(['e.ts']);
  });

  it('ignores user messages, non-path arguments and unrelated tools', () => {
    const fileOps = createFileOps();
    extractFileOpsFromMessage({ role: 'user', content: [{ type: 'text', text: 'read a.ts' }] } as any, fileOps);
    expect(fileOps.read.size).toBe(0);

    extractFileOpsFromMessage({ role: 'assistant', content: [{ type: 'toolCall', name: 'read' }] } as any, fileOps);
    extractFileOpsFromMessage({ role: 'assistant', content: [{ type: 'toolCall', name: 'read', arguments: {} }] } as any, fileOps);
    extractFileOpsFromMessage({ role: 'assistant', content: [{ type: 'toolCall', name: 'read', arguments: { path: 5 } }] } as any, fileOps);
    extractFileOpsFromMessage({ role: 'assistant', content: [{ type: 'toolCall', name: 'bash', arguments: { path: 'b.ts' } }] } as any, fileOps);
    extractFileOpsFromMessage({ role: 'assistant', content: [{ type: 'text', text: 'hello' }] } as any, fileOps);
    expect(fileOps.read.size).toBe(0);
    expect(fileOps.written.size).toBe(0);
    expect(fileOps.edited.size).toBe(0);
  });
});

describe('computeFileLists / formatFileOperations', () => {
  it('separates modified files from read-only ones and sorts both', () => {
    const fileOps = createFileOps();
    fileOps.read.add('z.ts');
    fileOps.read.add('a.ts');
    fileOps.read.add('shared.ts');
    fileOps.edited.add('shared.ts');
    fileOps.written.add('b.ts');
    const lists = computeFileLists(fileOps);
    expect(lists.readFiles).toEqual(['a.ts', 'z.ts']);
    expect(lists.modifiedFiles).toEqual(['b.ts', 'shared.ts']);
  });

  it('formats both sections when present', () => {
    const text = formatFileOperations(['a.ts'], ['b.ts']);
    expect(text).toContain('<read-files>');
    expect(text).toContain('a.ts');
    expect(text).toContain('<modified-files>');
    expect(text).toContain('b.ts');
  });

  it('formats a single section or nothing at all', () => {
    expect(formatFileOperations(['a.ts'], [])).toContain('<read-files>');
    expect(formatFileOperations(['a.ts'], [])).not.toContain('<modified-files>');
    expect(formatFileOperations([], ['b.ts'])).toContain('<modified-files>');
    expect(formatFileOperations([], ['b.ts'])).not.toContain('<read-files>');
    expect(formatFileOperations([], [])).toBe('');
  });
});

// ============================================================================
// getMessageFromEntry / findValidCutPoints
// ============================================================================

describe('getMessageFromEntry', () => {
  it('returns the message of a message entry', () => {
    const msg = mkMessage('user', 5);
    expect(getMessageFromEntry({ type: 'message', id: 'm', parentId: null, timestamp: '1', message: msg })).toBe(msg);
  });

  it('returns undefined for non-message entries', () => {
    expect(getMessageFromEntry({ type: 'compaction', id: 'k', parentId: null, timestamp: '1', summary: 's', firstKeptEntryId: 'x', tokensBefore: 1 })).toBeUndefined();
    expect(getMessageFromEntry({ type: 'label', id: 'l', parentId: null, timestamp: '1', targetId: 'x', label: 'y' })).toBeUndefined();
  });
});

describe('findValidCutPoints', () => {
  it('only returns message entries with user or assistant role', () => {
    const entries: SessionEntry[] = [
      { type: 'message', id: 'm1', parentId: null, timestamp: '1', message: { role: 'user', content: 'a' } },
      { type: 'message', id: 'm2', parentId: null, timestamp: '2', message: { role: 'toolResult', content: 'a' } },
      { type: 'label', id: 'l1', parentId: null, timestamp: '3', targetId: 'm1', label: 'x' },
      { type: 'message', id: 'm3', parentId: null, timestamp: '4', message: { role: 'assistant', content: [] } },
      { type: 'session_info', id: 's1', parentId: null, timestamp: '5', name: 'n' },
    ];
    expect(findValidCutPoints(entries)).toEqual([0, 3]);
    expect(findValidCutPoints([])).toEqual([]);
  });
});

// ============================================================================
// compactSession
// ============================================================================

describe('compactSession', () => {
  const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 10 };

  it('keeps everything when no context window is provided', async () => {
    const messages = [mkMessage('user', 500), mkMessage('assistant', 500)];
    const result = await compactSession(messages, settings);
    expect(result.keptMessages).toHaveLength(2);
    expect(result.discardedMessages).toEqual([]);
    expect(result.summary).toBe('');
  });

  it('keeps everything when compaction is disabled', async () => {
    const messages = [mkMessage('user', 500), mkMessage('assistant', 500)];
    const result = await compactSession(messages, { ...settings, enabled: false }, 100);
    expect(result.keptMessages).toHaveLength(2);
    expect(result.discardedMessages).toEqual([]);
  });

  it('keeps everything when the context does not exceed the window', async () => {
    const messages = [mkMessage('user', 5)];
    const result = await compactSession(messages, settings, 100000);
    expect(result.keptMessages).toHaveLength(1);
    expect(result.discardedMessages).toEqual([]);
  });

  it('splits old messages out when the context exceeds the window', async () => {
    const messages = [
      mkMessage('user', 100),
      mkMessage('assistant', 100),
      mkMessage('user', 100),
    ];
    // keepRecentTokens is 10, so only the last message stays.
    const result = await compactSession(messages, settings, 200);
    expect(result.discardedMessages).toHaveLength(2);
    expect(result.keptMessages).toHaveLength(1);
    expect(result.keptMessages[0]).toBe(messages[2]);
    expect(result.summary).toBe('[Compacted 2 messages, kept 1 recent messages]');
  });

  it('uses the default settings when none are passed', async () => {
    const messages = [mkMessage('user', 10)];
    const result = await compactSession(messages, undefined, 1000000);
    expect(result.discardedMessages).toEqual([]);
    expect(result.summary).toBe('');
  });
});

// ============================================================================
// compact (LLM summarization)
// ============================================================================

describe('compact', () => {
  const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 10, summarize: true };

  function buildPreparation(overrides: Partial<CompactionPreparation> = {}): CompactionPreparation {
    const entries: SessionEntry[] = [
      { type: 'message', id: 'm1', parentId: null, timestamp: '1', message: mkMessage('user', 20) },
      { type: 'message', id: 'm2', parentId: null, timestamp: '2', message: mkMessage('user', 200) },
    ];
    const base = prepareCompaction(entries, settings)!;
    return { ...base, ...overrides };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a stub summary when summarization is disabled', async () => {
    const preparation = buildPreparation({ settings: { ...settings, summarize: false } });
    const result = await compact(preparation, {} as any, 'key');
    expect(result.summary).toBe('[Compacted 1 messages]');
    expect(result.firstKeptEntryId).toBe('m2');
    expect(result.tokensAfter).toBe(Math.ceil(result.summary.length / 4));
    expect(result.details).toEqual({ readFiles: [], modifiedFiles: [] });
  });

  it('reports "no messages" when summarization is disabled and nothing was discarded', async () => {
    const preparation = buildPreparation({
      messagesToSummarize: [],
      settings: { ...settings, summarize: false },
    });
    const result = await compact(preparation, {} as any, 'key');
    expect(result.summary).toBe('[No messages to summarize]');
  });

  it('uses the LLM result when summarization is enabled', async () => {
    const { complete } = await import('../llm/index.js');
    (complete as any).mockResolvedValue({ content: [{ type: 'text', text: 'SUMMARY' }] });
    const result = await compact(buildPreparation(), {} as any, 'key');
    expect(result.summary).toBe('SUMMARY');
    expect(complete).toHaveBeenCalledTimes(1);
    const [, context, options] = (complete as any).mock.calls[0];
    expect(context.systemPrompt).toContain('summarization assistant');
    expect(context.messages[0].content).toContain('[USER]:');
    expect(options.maxTokens).toBe(2000);
  });

  it('includes file operation section in the system prompt', async () => {
    const { complete } = await import('../llm/index.js');
    (complete as any).mockResolvedValue({ content: 'ok' });
    const fileOps = { read: new Set(['r.ts']), written: new Set(['w.ts']), edited: new Set(['w.ts']) };
    const preparation = buildPreparation({ fileOps });
    await compact(preparation, {} as any, 'key');
    const [, context] = (complete as any).mock.calls[0];
    expect(context.systemPrompt).toContain('Files accessed during this branch');
    expect(context.systemPrompt).toContain('r.ts');
    expect(context.systemPrompt).toContain('w.ts');
    const { readFiles, modifiedFiles } = computeFileLists(fileOps);
    expect(readFiles).toEqual(['r.ts']);
    expect(modifiedFiles).toEqual(['w.ts']);
  });

  it('omits the file operation section when no files were touched', async () => {
    const { complete } = await import('../llm/index.js');
    (complete as any).mockResolvedValue({ content: 'ok' });
    const preparation = buildPreparation({ fileOps: createFileOps() });
    await compact(preparation, {} as any, 'key');
    const [, context] = (complete as any).mock.calls[0];
    expect(context.systemPrompt).not.toContain('Files accessed during this branch');
  });

  it('falls back to a stub summary when the LLM returns empty content', async () => {
    const { complete } = await import('../llm/index.js');
    (complete as any).mockResolvedValue({ content: [{ type: 'text', text: '   ' }] });
    const result = await compact(buildPreparation(), {} as any, 'key');
    expect(result.summary).toContain('[Stub] Summarized 1 messages');
    expect(result.summary).toContain('LLM returned empty summary');
    expect(loggerMock.warn).toHaveBeenCalled();
  });

  it('falls back to a stub summary when the LLM call throws', async () => {
    const { complete } = await import('../llm/index.js');
    (complete as any).mockRejectedValueOnce(new Error('LLM down'));
    const result = await compact(buildPreparation(), {} as any, 'key');
    expect(result.summary).toBe('[Stub] Summarized 1 messages (LLM failed: LLM down)');
    expect(loggerMock.warn).toHaveBeenCalled();
  });

  it('propagates the abort when summarization is cancelled', async () => {
    const { complete } = await import('../llm/index.js');
    (complete as any).mockRejectedValueOnce(new Error('aborted'));
    const controller = new AbortController();
    controller.abort();
    await expect(compact(buildPreparation(), {} as any, 'key', undefined, undefined, controller.signal))
      .rejects.toThrow('aborted');
  });
});
