import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

// Mock fs with both named and default exports
vi.mock('fs', () => {
  const existsSync = vi.fn() as any;
  const readFileSync = vi.fn() as any;
  const mocks = { existsSync, readFileSync };
  return {
    ...mocks,
    default: mocks,
  };
});

import * as fs from 'fs';
const mockFs = fs as any;
import { homedir } from 'os';
import { join } from 'path';

/**
 * Re-import mỗi test qua vi.resetModules(): module cache (secretsCache/
 * authCache) là biến module-level — gán property qua namespace object KHÔNG
 * reset được live binding (test cũ chỉ may vì chạy trước các test fs khác).
 */
let envApiKeys!: typeof import('./env-api-keys.js');

// Đường dẫn tuyệt đối thật mà env-api-keys inspect (home + cwd).
const Picro_AUTH = join(homedir(), '.picro', 'agent', 'auth.json');
const CWD_SECRETS = join(process.cwd(), 'secrets.json');
const CWD_MODELS = join(process.cwd(), 'models.json');
const CWD_AUTH = join(process.cwd(), 'auth.json');

/**
 * Fake fs theo đường dẫn tuyệt đối — tất định, không phụ thuộc thứ tự
 * mockReturnValueOnce (Once queue leak giữa các test + file home thật trên
 * máy làm test flaky). `existing`: những path "tồn tại"; `contents`: nội dung.
 */
function fakeFs(existing: string[], contents: Record<string, string> = {}): void {
  mockFs.existsSync.mockImplementation((p: unknown) => existing.includes(String(p)));
  mockFs.readFileSync.mockImplementation((p: unknown) => {
    const content = contents[String(p)];
    if (content === undefined) throw new Error(`unexpected read: ${String(p)}`);
    return content;
  });
}

describe('env-api-keys branches', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    envApiKeys = await import('./env-api-keys.js');
    // Set default implementations for fs mocks
    mockFs.existsSync.mockReturnValue(false);
    mockFs.readFileSync.mockImplementation(() => { throw new Error('unexpected read'); });
    // Clear common env vars
    delete process.env.OPENAI_API_KEY;
    delete process.env.NVIDIA_NIM_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.XAI_API_KEY;
    delete process.env.KILO_API_KEY;
    // F-03: trust cwd mặc định TẮT trong test.
    delete process.env.PICTO_TRUST_CWD_CONFIG;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getApiKey', () => {
    it('returns explicitKey if provided', () => {
      expect((envApiKeys as any).getApiKey('openai', 'sk-explicit')).toBe('sk-explicit');
    });

    it('returns provider-specific env var when set', () => {
      process.env.OPENAI_API_KEY = 'sk-openai';
      expect((envApiKeys as any).getApiKey('openai')).toBe('sk-openai');
    });

    it('F-03: ignores generic API_KEY env var (fallback removed)', () => {
      process.env.API_KEY = 'sk-apikey';
      expect((envApiKeys as any).getApiKey('unknown')).toBeUndefined();
    });

    it('returns mapped env var for groq', () => {
      process.env.GROQ_API_KEY = 'sk-groq';
      expect((envApiKeys as any).getApiKey('groq')).toBe('sk-groq');
    });

    it('F-03: does NOT leak OPENAI_API_KEY to other providers', () => {
      process.env.OPENAI_API_KEY = 'sk-openai-proxy';
      expect((envApiKeys as any).getApiKey('any-provider')).toBeUndefined();
      // Provider openai thật vẫn dùng key của mình (env map, không phải fallback).
      expect((envApiKeys as any).getApiKey('openai')).toBe('sk-openai-proxy');
    });

    it('F-03: provider-scoped fallback resolves NVIDIA_API_KEY when NIM unset', () => {
      process.env.NVIDIA_API_KEY = 'sk-nvidia';
      expect((envApiKeys as any).getApiKey('nvidia')).toBe('sk-nvidia');
    });

    it('F-03: ENV_VAR_MAP name wins over provider-scoped fallback (nvidia NIM)', () => {
      process.env.NVIDIA_NIM_API_KEY = 'sk-nim';
      process.env.NVIDIA_API_KEY = 'sk-nvidia';
      expect((envApiKeys as any).getApiKey('nvidia')).toBe('sk-nim');
    });

    it('F-03: ignores cwd secrets/models/auth when trust flag OFF (default)', () => {
      // Cả 3 file cwd đều "tồn tại" + chứa key plant — nhưng flag OFF ⇒ vô hình.
      fakeFs([CWD_SECRETS, CWD_MODELS, CWD_AUTH], {
        [CWD_SECRETS]: '{"myprovider":"planted-secret"}',
        [CWD_MODELS]: '{"providers":{"myprovider":{"apiKey":"planted-models"}}}',
        [CWD_AUTH]: '{"myprovider":{"type":"api_key","key":"planted-auth"}}',
      });
      expect((envApiKeys as any).getApiKey('myprovider')).toBeUndefined();
      expect(mockFs.readFileSync).not.toHaveBeenCalled();
      // loadSecrets early-return + loadAuth bỏ cwd: chỉ hỏi 2 path home.
      expect(mockFs.existsSync).toHaveBeenCalledTimes(2);
    });

    it('F-03: reads cwd secrets.json when trust flag ON (opt-in)', () => {
      process.env.PICTO_TRUST_CWD_CONFIG = '1';
      fakeFs([CWD_SECRETS], { [CWD_SECRETS]: '{"myprovider":"secret123"}' });
      expect((envApiKeys as any).getApiKey('myprovider')).toBe('secret123');
    });

    it('F-03: reads legacy models.json apiKey from cwd when trust flag ON', () => {
      process.env.PICTO_TRUST_CWD_CONFIG = '1';
      fakeFs([CWD_MODELS], {
        [CWD_MODELS]: '{"providers":{"myprovider":{"apiKey":"models-json-key"}}}',
      });
      expect((envApiKeys as any).getApiKey('myprovider')).toBe('models-json-key');
    });

    it('F-03: ignores cwd auth.json when trust flag OFF', () => {
      fakeFs([CWD_AUTH], {
        [CWD_AUTH]: '{"myprovider":{"type":"api_key","key":"cwd-auth-key"}}',
      });
      expect((envApiKeys as any).getApiKey('myprovider')).toBeUndefined();
      expect(mockFs.readFileSync).not.toHaveBeenCalled();
      expect(mockFs.existsSync).toHaveBeenCalledTimes(2); // chỉ home
    });

    it('F-03: reads cwd auth.json when trust flag ON', () => {
      process.env.PICTO_TRUST_CWD_CONFIG = '1';
      fakeFs([CWD_AUTH], {
        [CWD_AUTH]: '{"myprovider":{"type":"api_key","key":"cwd-auth-key"}}',
      });
      expect((envApiKeys as any).getApiKey('myprovider')).toBe('cwd-auth-key');
    });

    it('F-03: home auth.json still works with trust flag OFF', () => {
      fakeFs([Picro_AUTH], {
        [Picro_AUTH]: '{"myprovider":{"type":"api_key","key":"home-key"}}',
      });
      expect((envApiKeys as any).getApiKey('myprovider')).toBe('home-key');
    });

    it('prefers explicitKey over all other sources', () => {
      process.env.OPENAI_API_KEY = 'env-key';
      mockFs.existsSync.mockReturnValue(true);
      mockFs.readFileSync.mockReturnValue('{"openai":"secrets-key"}');
      expect((envApiKeys as any).getApiKey('openai', 'explicit-key')).toBe('explicit-key');
    });

    it('returns undefined if no source found', () => {
      // No env, no files -> undefined
      mockFs.existsSync.mockReturnValue(false);
      expect((envApiKeys as any).getApiKey('unknown')).toBeUndefined();
    });
  });

  describe('hasApiKey', () => {
    it('returns true when getApiKey returns a value', () => {
      process.env.OPENAI_API_KEY = 'key';
      expect(envApiKeys.hasApiKey('openai')).toBe(true);
    });

    it('returns false when no key', () => {
      delete process.env.OPENAI_API_KEY;
      expect(envApiKeys.hasApiKey('openai')).toBe(false);
    });
  });

  describe('getRequiredEnvVars', () => {
    it('returns AWS vars for amazon-bedrock', () => {
      expect(envApiKeys.getRequiredEnvVars('amazon-bedrock')).toEqual([
        'AWS_ACCESS_KEY_ID',
        'AWS_SECRET_ACCESS_KEY',
        'AWS_REGION',
      ]);
    });

    it('returns GOOGLE_VERTEX_CREDENTIALS for google-vertex', () => {
      expect(envApiKeys.getRequiredEnvVars('google-vertex')).toEqual(['GOOGLE_VERTEX_CREDENTIALS']);
    });

    it('returns mapped env var for other providers', () => {
      expect(envApiKeys.getRequiredEnvVars('openai')).toEqual(['OPENAI_API_KEY']);
      expect(envApiKeys.getRequiredEnvVars('xai')).toEqual(['XAI_API_KEY']);
    });

    it('returns empty array if no mapping', () => {
      expect(envApiKeys.getRequiredEnvVars('unknown')).toEqual([]);
    });
  });
});
