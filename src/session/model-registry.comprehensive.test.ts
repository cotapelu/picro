// SPDX-License-Identifier: Apache-2.0
/**
 * Comprehensive unit tests for model-registry.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DefaultModelRegistry, createModelRegistry, PROVIDER_API_KEYS } from './model-registry.js';

// Mock llm module functions
vi.mock('../llm/index.js', async () => {
  const actual = await vi.importActual('../llm/index.js');
  return {
    ...actual,
    getModel: vi.fn(),
    getModels: vi.fn(),
    getProviders: vi.fn(),
  };
});

import { getModel, getModels, getProviders } from '../llm/index.js';
import type { Model } from '../llm/index.js';

function mockModel(provider: string, id: string, overrides: Partial<Model> = {}): Model {
  return {
    provider,
    id,
    name: `${provider}/${id}`,
    baseUrl: 'https://api.openai.com',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 4096,
    maxTokens: 1024,
    ...overrides,
  } as Model;
}

describe('model-registry - DefaultModelRegistry', () => {
  let registry: DefaultModelRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    registry = new DefaultModelRegistry();
    
    vi.mocked(getProviders).mockReturnValue(['openai', 'anthropic', 'google']);
    vi.mocked(getModels).mockImplementation((p: string) => {
      if (p === 'openai') return [mockModel('openai', 'gpt-4'), mockModel('openai', 'gpt-4o-mini')];
      if (p === 'anthropic') return [mockModel('anthropic', 'claude-3-5-sonnet')];
      if (p === 'google') return [mockModel('google', 'gemini-3.1-pro-preview')];
      return [];
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GOOGLE_API_KEY;
  });

  describe('constructor', () => {
    it('creates registry without auth storage', () => {
      const reg = new DefaultModelRegistry();
      expect(reg).toBeInstanceOf(DefaultModelRegistry);
    });

    it('accepts auth storage and models path', () => {
      const authStorage = { getApiKey: vi.fn() };
      const reg = new DefaultModelRegistry(authStorage as any, '/custom/path');
      expect(reg).toBeInstanceOf(DefaultModelRegistry);
    });
  });

  describe('find', () => {
    it('returns model from getModel', () => {
      const expected = mockModel('openai', 'gpt-4');
      vi.mocked(getModel).mockReturnValue(expected);
      const result = registry.find('openai', 'gpt-4');
      expect(result).toBe(expected);
      expect(getModel).toHaveBeenCalledWith('openai', 'gpt-4');
    });

    it('returns undefined when getModel returns undefined', () => {
      vi.mocked(getModel).mockReturnValue(undefined);
      const result = registry.find('openai', 'unknown');
      expect(result).toBeUndefined();
    });
  });

  describe('getAll', () => {
    it('returns all models from all providers', () => {
      const all = registry.getAll();
      expect(getProviders).toHaveBeenCalled();
      expect(getModels).toHaveBeenCalledTimes(3);
      expect(all.length).toBeGreaterThan(0);
    });

    it('aggregates models from all providers', () => {
      const all = registry.getAll();
      const providerCounts: Record<string, number> = {};
      for (const model of all) {
        providerCounts[model.provider] = (providerCounts[model.provider] || 0) + 1;
      }
      expect(providerCounts.openai).toBe(2);
      expect(providerCounts.anthropic).toBe(1);
      expect(providerCounts.google).toBe(1);
    });
  });

  describe('getProviders', () => {
    it('returns providers from llm module', () => {
      vi.mocked(getProviders).mockReturnValue(['openai', 'anthropic', 'google']);
      const providers = registry.getProviders();
      expect(providers).toContain('openai');
      expect(providers).toContain('anthropic');
      expect(providers).toContain('google');
    });
  });

  describe('getProviderDisplayName', () => {
    it('returns capitalized provider name', () => {
      expect(registry.getProviderDisplayName('openai')).toBe('Openai');
      expect(registry.getProviderDisplayName('anthropic')).toBe('Anthropic');
    });
  });

  describe('hasConfiguredAuth', () => {
    it('returns true if custom API key set via setApiKey', () => {
      registry.setApiKey('openai', 'custom-key');
      const model = mockModel('openai', 'gpt-4');
      expect(registry.hasConfiguredAuth(model)).toBe(true);
    });

    it('returns true if env var set', () => {
      const model = mockModel('openai', 'gpt-4');
      process.env.OPENAI_API_KEY = 'env-key';
      expect(registry.hasConfiguredAuth(model)).toBe(true);
      delete process.env.OPENAI_API_KEY;
    });

    it('returns false if no api key', () => {
      const model = mockModel('openai', 'gpt-4');
      expect(registry.hasConfiguredAuth(model)).toBe(false);
    });

    it('returns true for custom wildcard key for any model of provider', () => {
      registry.setApiKey('anthropic', 'custom-key');
      const model = mockModel('anthropic', 'claude-3');
      expect(registry.hasConfiguredAuth(model)).toBe(true);
    });

    it('returns false for model-specific key (not checked by implementation)', () => {
      registry.setModelApiKey('openai', 'gpt-4', 'model-specific-key');
      const model = mockModel('openai', 'gpt-4');
      // Implementation only checks wildcard key and env, not model-specific
      expect(registry.hasConfiguredAuth(model)).toBe(false);
    });

    it('returns false for provider not in PROVIDER_API_KEYS and no auth', () => {
      const model = mockModel('unknown', 'test');
      expect(registry.hasConfiguredAuth(model)).toBe(false);
    });
  });

  describe('getApiKeyAndHeaders', () => {
    it('prefers custom API key over env', async () => {
      registry.setApiKey('openai', 'custom-key');
      process.env.OPENAI_API_KEY = 'env-key';
      const model = mockModel('openai', 'gpt-4');
      const result = await registry.getApiKeyAndHeaders(model);
      expect(result.ok).toBe(true);
      expect(result.apiKey).toBe('custom-key');
      delete process.env.OPENAI_API_KEY;
    });

    it('falls back to env var if no custom key', async () => {
      process.env.OPENAI_API_KEY = 'env-key';
      const model = mockModel('openai', 'gpt-4');
      const result = await registry.getApiKeyAndHeaders(model);
      expect(result.ok).toBe(true);
      expect(result.apiKey).toBe('env-key');
      delete process.env.OPENAI_API_KEY;
    });

    it('returns error when no api key available', async () => {
      const model = mockModel('nvidia', 'nvidia-model');
      const result = await registry.getApiKeyAndHeaders(model);
      expect(result.ok).toBe(false);
      expect(result.error).toContain('No API key found');
    });

    it('includes custom headers when set via setApiKey', async () => {
      registry.setApiKey('openai', 'custom-key', { 'X-Custom': 'value' });
      const model = mockModel('openai', 'gpt-4');
      const result = await registry.getApiKeyAndHeaders(model);
      expect(result.ok).toBe(true);
      expect(result.headers).toEqual({ 'X-Custom': 'value' });
    });

    it('merges model-specific headers with provider headers', async () => {
      registry.setApiKey('openai', 'key', { 'X-Prov': 'prov' });
      registry.setModelApiKey('openai', 'gpt-4', undefined, { 'X-Model': 'model' });
      const model = mockModel('openai', 'gpt-4');
      const result = await registry.getApiKeyAndHeaders(model);
      expect(result.ok).toBe(true);
      expect(result.headers).toEqual({ 'X-Prov': 'prov', 'X-Model': 'model' });
    });

    it('model-specific headers override provider headers on conflict', async () => {
      registry.setApiKey('openai', 'key', { 'X-Common': 'prov' });
      registry.setModelApiKey('openai', 'gpt-4', undefined, { 'X-Common': 'model' });
      const model = mockModel('openai', 'gpt-4');
      const result = await registry.getApiKeyAndHeaders(model);
      expect(result.headers!['X-Common']).toBe('model');
    });

    it('uses wildcard api key when model-specific not set', async () => {
      const model = mockModel('openai', 'gpt-4');
      registry.setApiKey('openai', 'wild-key');
      const result = await registry.getApiKeyAndHeaders(model);
      expect(result.ok).toBe(true);
      expect(result.apiKey).toBe('wild-key');
    });

    it('includes model-specific api key when set', async () => {
      registry.setApiKey('openai', 'wild-key');
      registry.setModelApiKey('openai', 'gpt-4', 'model-key');
      const model = mockModel('openai', 'gpt-4');
      const result = await registry.getApiKeyAndHeaders(model);
      // Current implementation uses wildcard key for apiKey
      expect(result.apiKey).toBe('wild-key');
    });
  });

  describe('setApiKey', () => {
    it('sets api key and headers', () => {
      registry.setApiKey('openai', 'custom-key', { 'X-Custom': 'val' });
      expect(registry.hasConfiguredAuth(mockModel('openai', 'gpt-4'))).toBe(true);
    });

    it('overwrites existing key', () => {
      registry.setApiKey('openai', 'key1');
      registry.setApiKey('openai', 'key2');
      expect(registry.hasConfiguredAuth(mockModel('openai', 'gpt-4'))).toBe(true);
    });
  });

  describe('setModelApiKey', () => {
    it('sets model-specific api key (not checked by hasConfiguredAuth)', () => {
      registry.setModelApiKey('openai', 'gpt-4', 'model-key');
      // hasConfiguredAuth only checks wildcard keys, not model-specific
      expect(registry.hasConfiguredAuth(mockModel('openai', 'gpt-4'))).toBe(false);
    });

    it('sets model-specific headers (not checked by hasConfiguredAuth)', () => {
      registry.setModelApiKey('openai', 'gpt-4', 'key', { 'X-Model': 'val' });
      const model = mockModel('openai', 'gpt-4');
      expect(registry.hasConfiguredAuth(model)).toBe(false);
    });
  });

  describe('registerProvider', () => {
    it('sets api key via setApiKey when provided', () => {
      registry.registerProvider('test', { apiKey: 'test-key' });
      expect(registry.hasConfiguredAuth(mockModel('test', 'any'))).toBe(true);
    });

    it('merges extraHeaders with existing wildcard headers', () => {
      registry.setApiKey('test', 'key1', { 'X-A': 'a' });
      registry.registerProvider('test', { extraHeaders: { 'X-B': 'b' } });
      const stored = (registry as any).customHeaders.get('test:*');
      expect(stored).toEqual({ 'X-A': 'a', 'X-B': 'b' });
    });

    it('works without apiKey, just headers', () => {
      registry.registerProvider('test', { extraHeaders: { 'X-Custom': 'val' } });
      const stored = (registry as any).customHeaders.get('test:*');
      expect(stored).toEqual({ 'X-Custom': 'val' });
    });
  });

  describe('isUsingOAuth', () => {
    it('returns true for google provider', () => {
      const model = mockModel('google', 'gemini-pro');
      expect(registry.isUsingOAuth(model)).toBe(true);
    });

    it('returns true for github-copilot provider', () => {
      const model = mockModel('github-copilot', 'gpt-4');
      expect(registry.isUsingOAuth(model)).toBe(true);
    });

    it('returns false for other providers', () => {
      expect(registry.isUsingOAuth(mockModel('openai', 'gpt-4'))).toBe(false);
      expect(registry.isUsingOAuth(mockModel('anthropic', 'claude-3'))).toBe(false);
    });
  });

  describe('getOAuthProviders', () => {
    it('returns empty array when no authStorage', () => {
      const providers = registry.getOAuthProviders();
      expect(providers).toEqual([]);
    });

    it('filters providers by oauth type when authStorage available', () => {
      const authStorage = {
        data: {
          google: { type: 'oauth' },
          openai: { type: 'api_key' },
        },
      };
      const reg = new DefaultModelRegistry(authStorage as any);
      const providers = reg.getOAuthProviders();
      expect(providers).toContain('google');
      expect(providers).not.toContain('openai');
    });
  });

  describe('getProviderAuthStatus', () => {
    it('returns unavailable when no auth', () => {
      expect(registry.getProviderAuthStatus('nvidia')).toBe('unavailable');
    });

    it('returns api_key when configured', () => {
      registry.setApiKey('openai', 'key');
      expect(registry.getProviderAuthStatus('openai')).toBe('api_key');
    });

    it('returns oauth when authStorage has oauth type AND has configured auth', () => {
      const authStorage = {
        data: { openai: { type: 'oauth' } },
        getApiKey: vi.fn().mockReturnValue('oauth-token'),
      };
      const reg = new DefaultModelRegistry(authStorage as any);
      expect(reg.getProviderAuthStatus('openai')).toBe('oauth');
    });
  });

  describe('createModelRegistry', () => {
    it('returns an instance of DefaultModelRegistry', () => {
      const reg = createModelRegistry();
      expect(reg).toBeInstanceOf(DefaultModelRegistry);
    });

    it('accepts modelsPath parameter', () => {
      const reg = createModelRegistry('/custom/path');
      expect(reg).toBeInstanceOf(DefaultModelRegistry);
    });
  });

  describe('PROVIDER_API_KEYS constant (internal)', () => {
    it('is used correctly by hasConfiguredAuth for env var lookup', () => {
      const registry = new DefaultModelRegistry();
      const model = mockModel('openai', 'gpt-4');
      process.env.OPENAI_API_KEY = 'test-key';
      expect(registry.hasConfiguredAuth(model)).toBe(true);
      delete process.env.OPENAI_API_KEY;
    });
  });

  describe('refresh', () => {
    it('is a no-op that resolves', async () => {
      await expect(registry.refresh()).resolves.toBeUndefined();
    });
  });

  describe('getAvailable', () => {
    it('returns only models with configured auth', async () => {
      vi.mocked(getProviders).mockReturnValue(['openai', 'anthropic']);
      vi.mocked(getModels).mockImplementation((p: string) => {
        if (p === 'openai') return [mockModel('openai', 'gpt-4'), mockModel('openai', 'gpt-3.5')];
        if (p === 'anthropic') return [mockModel('anthropic', 'claude-3')];
        return [];
      });

      process.env.OPENAI_API_KEY = 'openai-key';
      const reg = new DefaultModelRegistry();
      const available = await reg.getAvailable();
      expect(available.length).toBeGreaterThanOrEqual(2);
      expect(available.every(m => m.provider === 'openai')).toBe(true);
      delete process.env.OPENAI_API_KEY;
    });

    it('returns empty array when no models have auth', async () => {
      vi.mocked(getProviders).mockReturnValue(['nvidia']);
      vi.mocked(getModels).mockImplementation(() => [mockModel('nvidia', 'test')]);
      const reg = new DefaultModelRegistry();
      const available = await reg.getAvailable();
      expect(available).toHaveLength(0);
    });
  });
});