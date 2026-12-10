// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for session-share.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, unlinkSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { AgentSessionInterface } from '../runtime/agent-session-interfaces.js';

describe('Session Share - Structure', () => {
  it('should create temp directory', () => {
    const testDir = mkdtempSync(join(tmpdir(), 'pi-share-test-'));
    expect(existsSync(testDir)).toBe(true);
    rmSync(testDir, { recursive: true, force: true });
  });

  it('should have shareSession function exported', async () => {
    const mod = await import('./session-share.js');
    expect(typeof mod.shareSession).toBe('function');
  });
});

describe('Session Share - shareSession', () => {
  let mockSession: Partial<AgentSessionInterface>;
  let mockCallbacks: {
    showStatus: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    copyToClipboard: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    
    mockCallbacks = {
      showStatus: vi.fn(),
      showError: vi.fn(),
      copyToClipboard: vi.fn().mockResolvedValue(undefined),
    };

    mockSession = {
      sessionManager: {
        getEntries: vi.fn().mockReturnValue([
          { type: 'header', sessionId: 'test-session' },
          { type: 'message', role: 'user', content: 'Hello' },
        ]),
        getHeader: vi.fn().mockReturnValue({ sessionId: 'test-session', model: 'gpt-4' }),
      } as any,
      modelRuntime: {
        getProvider: vi.fn(),
        getAuth: vi.fn(),
      } as any,
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should handle radius destination when provider not available', async () => {
    const mod = await import('./session-share.js');
    
    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue(undefined),
    } as any;

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Radius authentication is not configured')
    );
  });

  it('should handle export failure gracefully', async () => {
    const mod = await import('./session-share.js');
    
    mockSession.sessionManager = {
      getEntries: vi.fn().mockImplementation(() => { throw new Error('Export failed'); }),
    } as any;

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to export session')
    );
  });
});

// Note: tryShareViaRadius and shareViaGist are internal functions, not exported.
// Full integration tests for shareSession require:
// - gh CLI authentication
// - Radius authentication
// - Network access
// These are tested manually and via e2e tests, not unit tests.