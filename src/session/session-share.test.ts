// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for session-share.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, unlinkSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { AgentSessionInterface } from '../runtime/agent-session-interfaces.js';

// Mock child_process with proper CommonJS module structure
vi.mock('child_process', () => {
  const spawnSyncMock = vi.fn();
  const spawnMock = vi.fn();
  return {
    __esModule: true,
    default: { spawnSync: spawnSyncMock, spawn: spawnMock },
    spawnSync: spawnSyncMock,
    spawn: spawnMock,
  };
});

import { spawnSync, spawn } from 'child_process';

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

describe('Session Share - tryShareViaRadius (via shareSession)', () => {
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

  it('should return false when radius provider is not available', async () => {
    const mod = await import('./session-share.js');
    
    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue(undefined),
      getAuth: vi.fn(),
    } as any;

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Radius authentication is not configured')
    );
  });

  it('should return false when radius auth token is not available', async () => {
    const mod = await import('./session-share.js');
    
    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: undefined }),
    } as any;

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Radius authentication is not configured')
    );
  });

  it('should handle radius upload failure', async () => {
    const mod = await import('./session-share.js');
    
    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    // Mock fetch to fail
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: vi.fn().mockResolvedValue('Internal Server Error'),
    });

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to upload Radius artifact')
    );
    
    delete global.fetch;
  });

  it('should handle radius artifact missing URL', async () => {
    const mod = await import('./session-share.js');
    
    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ artifact: null }),
    });

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('no artifact URL returned')
    );
    
    delete global.fetch;
  });

  it('should succeed on radius upload and copy URL', async () => {
    const mod = await import('./session-share.js');
    
    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ artifact: { canonical_url: 'https://radius.example/artifacts/123' } }),
    });

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);
    
    expect(mockCallbacks.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('https://radius.example/artifacts/123')
    );
    expect(mockCallbacks.copyToClipboard).toHaveBeenCalledWith('https://radius.example/artifacts/123');
    
    delete global.fetch;
  });
});

describe('Session Share - shareViaGist (via shareSession)', () => {
  let mockSession: Partial<AgentSessionInterface>;
  let mockCallbacks: {
    showStatus: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    copyToClipboard: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    spawnSync.mockReset();
    spawn.mockReset();
    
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
      modelRuntime: {} as any,
    };
  });

  it('should handle gh CLI not installed', async () => {
    spawnSync.mockImplementation(() => { throw new Error('ENOENT'); });
    
    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('GitHub CLI (gh) is not installed')
    );
  });

  it('should handle gh auth not logged in', async () => {
    spawnSync.mockReturnValue({ status: 1, stdout: '', stderr: '' });
    
    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('GitHub CLI is not logged in')
    );
  });

  it('should handle gist creation failure', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    
    spawn.mockImplementation(() => {
      const proc = {
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn((event, cb) => { if (event === 'close') setTimeout(() => cb(1), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);
    
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to create gist')
    );
  });

  it('should handle successful gist creation', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    
    spawn.mockImplementation(() => {
      const proc = {
        stdout: { on: vi.fn((event, cb) => { if (event === 'data') setTimeout(() => cb(Buffer.from('https://gist.github.com/abc123')), 0); }) },
        stderr: { on: vi.fn() },
        on: vi.fn((event, cb) => { if (event === 'close') setTimeout(() => cb(0), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);
    
    expect(mockCallbacks.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('https://pi.dev/share/abc123')
    );
    expect(mockCallbacks.copyToClipboard).toHaveBeenCalledWith(expect.stringContaining('https://pi.dev/share/abc123'));
  });
});

// Note: tryShareViaRadius and shareViaGist are internal functions, not exported.
// Full integration tests for shareSession require:
// - gh CLI authentication
// - Radius authentication
// - Network access
// These are tested manually and via e2e tests, not unit tests.