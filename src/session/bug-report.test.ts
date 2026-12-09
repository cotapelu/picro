// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for bug-report.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildBugReportBundle, writeBugReportArchive } from './bug-report.js';
import { randomUUID } from 'crypto';
import { readFileSync, unlinkSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

describe('buildBugReportBundle', () => {
  it('should create bundle with metadata and diagnostics', () => {
    const mockSession = {
      sessionManager: {
        getSessionName: vi.fn().mockReturnValue('test-session'),
        getCwd: vi.fn().mockReturnValue('/test/cwd'),
      },
      messages: [{ role: 'user', content: 'test' }],
      thinkingLevel: 'medium',
      extensionRunner: {
        getRegisteredCommands: vi.fn().mockReturnValue([]),
        getErrors: vi.fn().mockReturnValue([]),
      },
      settingsManager: {
        getGlobalSettings: vi.fn().mockReturnValue({}),
        getProjectSettings: vi.fn().mockReturnValue({}),
      },
      model: { id: 'test-model', provider: 'test' },
      modelRuntime: undefined,
    };

    const bundle = buildBugReportBundle(mockSession as any, {
      hint: 'test hint',
      includeSession: false,
      includeSummary: false,
    });

    expect(bundle.metadata).toBeDefined();
    expect(bundle.metadata.hint).toBe('test hint');
    expect(bundle.metadata.sessionId).toBe('test-session');
    expect(bundle.metadata.cwd).toBe('/test/cwd');
    expect(bundle.diagnostics).toBeDefined();
    expect(bundle.summary).toBeUndefined();
    expect(bundle.sessionJsonl).toBeUndefined();
  });

  it('should include session when requested', () => {
    const mockSession = {
      sessionManager: {
        getSessionName: vi.fn().mockReturnValue('test-session'),
        getCwd: vi.fn().mockReturnValue('/test/cwd'),
        getEntries: vi.fn().mockReturnValue([]),
        getHeader: vi.fn().mockReturnValue({ type: 'session', id: 'test' }),
      },
      messages: [{ role: 'user', content: 'test' }],
      thinkingLevel: 'medium',
      extensionRunner: {
        getRegisteredCommands: vi.fn().mockReturnValue([]),
        getErrors: vi.fn().mockReturnValue([]),
      },
      settingsManager: {
        getGlobalSettings: vi.fn().mockReturnValue({}),
        getProjectSettings: vi.fn().mockReturnValue({}),
      },
      model: { id: 'test-model', provider: 'test' },
      modelRuntime: undefined,
      state: {
        systemPrompt: 'test prompt',
        tools: [],
      },
    };

    const bundle = buildBugReportBundle(mockSession as any, {
      hint: 'test',
      includeSession: true,
      includeSummary: false,
    });

    expect(bundle.sessionJsonl).toBeDefined();
    expect(typeof bundle.sessionJsonl).toBe('string');
  });

  it('should include summary when provided', () => {
    const mockSession = {
      sessionManager: {
        getSessionName: vi.fn().mockReturnValue('test'),
        getCwd: vi.fn().mockReturnValue('/test'),
      },
      messages: [],
      thinkingLevel: 'off',
      extensionRunner: { getRegisteredCommands: vi.fn().mockReturnValue([]), getErrors: vi.fn().mockReturnValue([]) },
      settingsManager: { getGlobalSettings: vi.fn().mockReturnValue({}), getProjectSettings: vi.fn().mockReturnValue({}) },
      model: { id: 'test', provider: 'test' },
    };

    const bundle = buildBugReportBundle(mockSession as any, {
      hint: '',
      includeSession: false,
      includeSummary: true,
    }, 'Test summary');

    expect(bundle.summary).toBe('Test summary');
  });
});

describe('writeBugReportArchive', () => {
  let testFile: string;

  beforeEach(() => {
    testFile = join(tmpdir(), `bug-report-test-${Date.now()}.jsonl`);
  });

  afterEach(() => {
    try {
      if (existsSync(testFile)) unlinkSync(testFile);
    } catch {
      // ignore
    }
  });

  it('should write bundle to file', async () => {
    const bundle = {
      metadata: { hint: 'test', sessionId: 'session-1' },
      diagnostics: { errors: [] },
      summary: 'Test summary',
      sessionJsonl: '{"type":"message","content":"test"}',
    };

    await writeBugReportArchive(bundle, testFile);

    const content = readFileSync(testFile, 'utf8');
    expect(content).toContain('"hint":"test"');
    expect(content).toContain('"sessionId":"session-1"');
    expect(content).toContain('Test summary');
    expect(content).toContain('{"type":"message","content":"test"}');
  });

  it('should write valid JSONL', async () => {
    const bundle = {
      metadata: { hint: 'test' },
      diagnostics: { errors: [] },
    };

    await writeBugReportArchive(bundle, testFile);

    const lines = readFileSync(testFile, 'utf8').trim().split('\n');
    expect(lines.length).toBeGreaterThan(0);
    
    // Each line should be valid JSON
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});