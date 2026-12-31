// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for session-share.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { AgentSessionInterface } from '../runtime/agent-session-interfaces.js';

// Mock child_process with proper CommonJS module structure
vi.mock('child_process', () => {
  const spawnSyncMock = vi.fn() as any;
  const spawnMock = vi.fn() as any;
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

  it('reports Unknown error when export throws a non-Error value', async () => {
    const mod = await import('./session-share.js');

    // Non-Error throw → `error instanceof Error ? ... : "Unknown error"` false branch.
    mockSession.sessionManager = {
      getEntries: vi.fn().mockImplementation(() => { throw 'plain string failure'; }),
    } as any;

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to export session: Unknown error')
    );
  });

  it('exports sessions whose manager lacks getHeader (optional call)', async () => {
    const mod = await import('./session-share.js');

    // getHeader intentionally missing — code uses `sessionManager.getHeader?.()`.
    mockSession.sessionManager = {
      getEntries: vi.fn().mockReturnValue([{ type: 'message', content: 'hi' }]),
    } as any;
    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue(undefined),
    } as any;

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);

    // Export succeeded (no export error); radius path then reports missing auth.
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Radius authentication is not configured')
    );
    expect(mockCallbacks.showError).not.toHaveBeenCalledWith(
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

  it('reports network failures when fetch throws', async () => {
    const mod = await import('./session-share.js');

    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    global.fetch = vi.fn().mockRejectedValue(new Error('network down'));

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to upload Radius artifact: network down')
    );

    delete global.fetch;
  });

  it('reports Unknown error when fetch rejects with a non-Error value', async () => {
    const mod = await import('./session-share.js');

    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    // Non-Error rejection → `error instanceof Error ? ... : "Unknown error"` false branch.
    global.fetch = vi.fn().mockRejectedValue('boom string');

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to upload Radius artifact: Unknown error')
    );

    delete global.fetch;
  });

  it('falls back to statusText when the error body is unreadable', async () => {
    const mod = await import('./session-share.js');

    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      text: vi.fn().mockRejectedValue(new Error('no body')),
    });

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Bad Gateway')
    );

    delete global.fetch;
  });

  it('treats unreadable JSON response as missing artifact', async () => {
    const mod = await import('./session-share.js');

    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockRejectedValue(new Error('bad json')),
    });

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('no artifact URL returned')
    );

    delete global.fetch;
  });

  it('succeeds without a clipboard callback', async () => {
    const mod = await import('./session-share.js');

    mockSession.modelRuntime = {
      getProvider: vi.fn().mockReturnValue({}),
      getAuth: vi.fn().mockResolvedValue({ apiKey: 'test-token' }),
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ artifact: { canonical_url: 'https://radius.example/artifacts/456' } }),
    });

    const noCopyCallbacks = { showStatus: vi.fn(), showError: vi.fn() };
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, noCopyCallbacks);

    expect(noCopyCallbacks.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('https://radius.example/artifacts/456')
    );
    expect(noCopyCallbacks.showError).not.toHaveBeenCalled();

    delete global.fetch;
  });

  it('handles missing modelRuntime for radius destination', async () => {
    const mod = await import('./session-share.js');

    // modelRuntime undefined → `modelRuntime?.getProvider?.()` optional chain branch.
    mockSession.modelRuntime = undefined as any;

    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'radius' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Radius authentication is not configured')
    );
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

    // F-21: URL chia sẻ phải là gist URL THẬT từ gh, không phải URL giả pi.dev.
    expect(mockCallbacks.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('https://gist.github.com/abc123')
    );
    expect(mockCallbacks.copyToClipboard).toHaveBeenCalledWith('https://gist.github.com/abc123');
    expect(mockCallbacks.showStatus).not.toHaveBeenCalledWith(
      expect.stringContaining('pi.dev')
    );
  });

  it('F-21: escapes session content so </pre><script> is inert in the HTML', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    let capturedHtml = '';
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      // Đọc file HTML ngay lúc spawn (trước finally dọn temp dir).
      // Args: ["gist", "create", "--public=false", <htmlFile>] → file ở args[3].
      capturedHtml = readFileSync(args[3], 'utf8');
      const proc = {
        stdout: { on: vi.fn((event, cb) => { if (event === 'data') setTimeout(() => cb(Buffer.from('https://gist.github.com/x1')), 0); }) },
        stderr: { on: vi.fn() },
        on: vi.fn((event, cb) => { if (event === 'close') setTimeout(() => cb(0), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    const xssSession = {
      sessionManager: {
        getEntries: vi.fn().mockReturnValue([
          { type: 'message', content: '</pre><script>alert(1)</script>' },
        ]),
        getHeader: vi.fn().mockReturnValue({ sessionId: 'xss' }),
      } as any,
      modelRuntime: {} as any,
    };
    await mod.shareSession(xssSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);

    expect(capturedHtml).toContain('&lt;/pre&gt;&lt;script&gt;');
    expect(capturedHtml).not.toContain('<script>alert(1)</script>');
  });

  it('F-21: aborts upload when secrets found and no confirm callback (fail-closed)', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });

    const mod = await import('./session-share.js');
    const secretSession = {
      sessionManager: {
        getEntries: vi.fn().mockReturnValue([
          { type: 'message', content: `key sk-${'a'.repeat(30)} and AKIA${'B'.repeat(16)}` },
        ]),
        getHeader: vi.fn().mockReturnValue({ sessionId: 'secret' }),
      } as any,
      modelRuntime: {} as any,
    };
    await mod.shareSession(secretSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('secret pattern')
    );
    // gh KHÔNG được spawn — upload đã bị hủy.
    expect(spawn).not.toHaveBeenCalled();
  });

  it('F-21: user declining the secret warning aborts; accepting proceeds', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    spawn.mockImplementation(() => {
      const proc = {
        stdout: { on: vi.fn((event, cb) => { if (event === 'data') setTimeout(() => cb(Buffer.from('https://gist.github.com/ok1')), 0); }) },
        stderr: { on: vi.fn() },
        on: vi.fn((event, cb) => { if (event === 'close') setTimeout(() => cb(0), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    const secretSession = {
      sessionManager: {
        getEntries: vi.fn().mockReturnValue([
          { type: 'message', content: `token ghp_${'c'.repeat(36)}` },
        ]),
        getHeader: vi.fn().mockReturnValue({ sessionId: 'secret2' }),
      } as any,
      modelRuntime: {} as any,
    };

    // User từ chối → hủy, không spawn.
    const declineCallbacks = { ...mockCallbacks, confirm: vi.fn().mockResolvedValue(false) };
    await mod.shareSession(secretSession as AgentSessionInterface, { destination: 'gist' }, declineCallbacks);
    expect(declineCallbacks.confirm).toHaveBeenCalledWith(expect.stringContaining('GitHub token'));
    expect(declineCallbacks.showError).toHaveBeenCalledWith(expect.stringContaining('Đã hủy chia sẻ'));
    expect(spawn).not.toHaveBeenCalled();

    // User đồng ý → upload tiếp với URL thật.
    spawn.mockClear();
    const acceptCallbacks = { ...mockCallbacks, confirm: vi.fn().mockResolvedValue(true) };
    await mod.shareSession(secretSession as AgentSessionInterface, { destination: 'gist' }, acceptCallbacks);
    expect(spawn).toHaveBeenCalled();
    expect(acceptCallbacks.copyToClipboard).toHaveBeenCalledWith('https://gist.github.com/ok1');
  });

  it('reports parse failure when gh exits 0 without URL and captures stderr', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });

    spawn.mockImplementation(() => {
      const proc = {
        // stdout emits no data → stdout stays "" → URL parse fails.
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn((event, cb) => { if (event === 'data') setTimeout(() => cb(Buffer.from('warning line')), 0); }) },
        on: vi.fn((event, cb) => { if (event === 'close') setTimeout(() => cb(0), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse gist URL from gh output')
    );
  });

  it('handles the spawn error event', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });

    spawn.mockImplementation(() => {
      const proc = {
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn((event, cb) => { if (event === 'error') setTimeout(() => cb(new Error('spawn boom')), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);

    // proc.on('error') resolves with code null → non-zero path → stderr carries error.message.
    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('spawn boom')
    );
  });

  it('handles a synchronous spawn throw', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    spawn.mockImplementation(() => { throw new Error('ENOENT sync'); });

    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to create gist: ENOENT sync')
    );
  });

  it('reports Unknown error when spawn throws a non-Error value', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    // Non-Error throw → `error instanceof Error ? ... : "Unknown error"` false branch.
    spawn.mockImplementation(() => { throw 'sync string failure'; });

    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, mockCallbacks);

    expect(mockCallbacks.showError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to create gist: Unknown error')
    );
  });

  it('succeeds via gist without a clipboard callback', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    spawn.mockImplementation(() => {
      const proc = {
        stdout: { on: vi.fn((event, cb) => { if (event === 'data') setTimeout(() => cb(Buffer.from('https://gist.github.com/noclip1')), 0); }) },
        stderr: { on: vi.fn() },
        on: vi.fn((event, cb) => { if (event === 'close') setTimeout(() => cb(0), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    const noCopyCallbacks = { showStatus: vi.fn(), showError: vi.fn() };
    await mod.shareSession(mockSession as AgentSessionInterface, { destination: 'gist' }, noCopyCallbacks);

    expect(noCopyCallbacks.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('https://gist.github.com/noclip1')
    );
    expect(noCopyCallbacks.showError).not.toHaveBeenCalled();
  });

  it('defaults to gist when destination is omitted', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
    spawn.mockImplementation(() => {
      const proc = {
        stdout: { on: vi.fn((event, cb) => { if (event === 'data') setTimeout(() => cb(Buffer.from('https://gist.github.com/default1')), 0); }) },
        stderr: { on: vi.fn() },
        on: vi.fn((event, cb) => { if (event === 'close') setTimeout(() => cb(0), 0); }),
      };
      return proc;
    });

    const mod = await import('./session-share.js');
    await mod.shareSession(mockSession as AgentSessionInterface, {}, mockCallbacks);

    expect(spawn).toHaveBeenCalled();
    expect(mockCallbacks.copyToClipboard).toHaveBeenCalledWith('https://gist.github.com/default1');
  });
});

describe('F-21: escapeHtml / scanForSecrets (pure)', () => {
  it('escapeHtml neutralizes the pre/script breakout', async () => {
    const mod = await import('./session-share.js');
    expect(mod.escapeHtml('</pre><script>alert("x")</script>'))
      .toBe('&lt;/pre&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(mod.escapeHtml('a & b')).toBe('a &amp; b');
  });

  it('scanForSecrets detects common key formats and ignores clean text', async () => {
    const mod = await import('./session-share.js');
    expect(mod.scanForSecrets(`sk-${'a'.repeat(25)} AKIA${'A'.repeat(16)}`))
      .toEqual(expect.arrayContaining(['OpenAI/Anthropic-style key', 'AWS access key']));
    expect(mod.scanForSecrets(`ghp_${'d'.repeat(36)}`)).toContain('GitHub token');
    expect(mod.scanForSecrets('-----BEGIN RSA PRIVATE KEY-----')).toContain('Private key block');
    expect(mod.scanForSecrets('hello world, no secrets here')).toEqual([]);
  });
});

// Note: tryShareViaRadius and shareViaGist are internal functions, not exported.
// Full integration tests for shareSession require:
// - gh CLI authentication
// - Radius authentication
// - Network access
// These are tested manually and via e2e tests, not unit tests.