// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for models.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getModel,
  getModels,
  getProviders,
  calculateCost,
  supportsXhigh,
  getModelPromptCacheConfig,
  getModelPromptCacheRetention,
  MODELS,
} from './models.js';
import type { Model, Usage } from './types.js';

describe('Model Lookup Functions', () => {
  describe('getProviders', () => {
    it('should return array of provider names', () => {
      const providers = getProviders();
      expect(Array.isArray(providers)).toBe(true);
      expect(providers.length).toBeGreaterThan(0);
      expect(providers).toContain('nvidia');
    });
  });

  describe('getModels', () => {
    it('should return models for known provider', () => {
      const models = getModels('nvidia');
      expect(Array.isArray(models)).toBe(true);
      expect(models.length).toBeGreaterThan(0);
      expect(models[0]).toHaveProperty('id');
      expect(models[0]).toHaveProperty('name');
    });

    it('should return empty array for unknown provider', () => {
      const models = getModels('nonexistent-provider');
      expect(models).toEqual([]);
    });
  });

  describe('getModel', () => {
    it('should find existing model', () => {
      const model = getModel('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b');
      expect(model).toBeDefined();
      expect(model?.id).toBe('nvidia/nemotron-3-ultra-550b-a55b');
    });

    it('should return undefined for non-existent model', () => {
      const model = getModel('nvidia', 'nonexistent-model');
      expect(model).toBeUndefined();
    });

    it('should return undefined for non-existent provider', () => {
      const model = getModel('nonexistent', 'model');
      expect(model).toBeUndefined();
    });
  });
});

describe('MODELS constant', () => {
  it('should be exported and contain providers', () => {
    expect(MODELS).toBeDefined();
    expect(typeof MODELS).toBe('object');
    expect(Object.keys(MODELS).length).toBeGreaterThan(0);
  });
});

describe('calculateCost', () => {
  function createUsage(input: number, output: number, cacheRead = 0, cacheWrite = 0): any {
    return {
      input,
      output,
      cacheRead,
      cacheWrite,
      totalTokens: input + output + cacheRead + cacheWrite,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
  }

  it('should calculate cost with flat rates', () => {
    const model = {
      cost: { input: 1.0, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 },
      contextWindow: 128000,
      maxTokens: 8192,
    } as any;

    const usage = createUsage(1000000, 500000);
    calculateCost(model, usage);

    expect(usage.cost.input).toBe(1.0);
    expect(usage.cost.output).toBe(1.0);
    expect(usage.cost.cacheRead).toBe(0);
    expect(usage.cost.cacheWrite).toBe(0);
    expect(usage.cost.total).toBe(2.0);
  });

  it('should calculate cache read/write costs', () => {
    const model = {
      cost: { input: 1.0, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 },
      contextWindow: 128000,
      maxTokens: 8192,
    } as any;

    const usage = createUsage(1000000, 500000, 200000, 100000);
    calculateCost(model, usage);

    expect(usage.cost.input).toBe(1.0);
    expect(usage.cost.output).toBe(1.0);
    expect(usage.cost.cacheRead).toBeCloseTo(0.1, 5);
    expect(usage.cost.cacheWrite).toBeCloseTo(0.05, 5);
    expect(usage.cost.total).toBe(2.15);
  });

  it('should use tiered pricing when available', () => {
    const model: any = {
      cost: {
        input: 1.0,
        output: 2.0,
        cacheRead: 0.5,
        cacheWrite: 0.5,
        tiers: [
          { inputTokensAbove: 0, input: 1.0, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 },
          { inputTokensAbove: 1000000, input: 0.5, output: 1.0, cacheRead: 0.25, cacheWrite: 0.25 },
        ],
      },
    };

    // Total input = 2,000,000 (above 1M threshold) -> should use second tier
    const usage = createUsage(2000000, 500000);
    calculateCost(model, usage);

    // Should use tier 2 rates
    expect(usage.cost.input).toBe(1.0);
    expect(usage.cost.output).toBe(0.5);
  });

  it('should handle missing tiers gracefully', () => {
    const model = {
      cost: { input: 1.0, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 },
    } as any;

    const usage = createUsage(1000000, 500000);
    calculateCost(model, usage);

    expect(usage.cost.input).toBe(1.0);
    expect(usage.cost.output).toBe(1.0);
  });

  it('should handle empty tiers array', () => {
    const model = {
      cost: {
        input: 1.0,
        output: 2.0,
        cacheRead: 0.5,
        cacheWrite: 0.5,
        tiers: [],
      },
    } as any;

    const usage = createUsage(1000000, 500000);
    calculateCost(model, usage);

    expect(usage.cost.input).toBe(1.0);
    expect(usage.cost.output).toBe(1.0);
  });
});

describe('supportsXhigh', () => {
  it('should return false for xai provider', () => {
    const model = { provider: 'xai', baseUrl: 'https://api.x.ai' } as any;
    expect(supportsXhigh(model)).toBe(false);
  });

  it('should return false for zai provider', () => {
    const model = { provider: 'zai', baseUrl: 'https://api.z.ai' } as any;
    expect(supportsXhigh(model)).toBe(false);
  });

  it('should return false for x.ai base URL', () => {
    const model = { provider: 'other', baseUrl: 'https://api.x.ai/v1' } as any;
    expect(supportsXhigh(model)).toBe(false);
  });

  it('should return false for z.ai base URL', () => {
    const model = { provider: 'other', baseUrl: 'https://api.z.ai/v1' } as any;
    expect(supportsXhigh(model)).toBe(false);
  });

  it('should return true for openai', () => {
    const model = { provider: 'openai', baseUrl: 'https://api.openai.com' } as any;
    expect(supportsXhigh(model)).toBe(true);
  });

  it('should return true for anthropic', () => {
    const model = { provider: 'anthropic', baseUrl: 'https://api.anthropic.com' } as any;
    expect(supportsXhigh(model)).toBe(true);
  });

  it('should return true for google', () => {
    const model = { provider: 'google', baseUrl: 'https://generativelanguage.googleapis.com' } as any;
    expect(supportsXhigh(model)).toBe(true);
  });

  it('should return true for nvidia', () => {
    const model = { provider: 'nvidia', baseUrl: 'https://integrate.api.nvidia.com/v1' } as any;
    expect(supportsXhigh(model)).toBe(true);
  });

  it('should be case insensitive for provider', () => {
    const model = { provider: 'XAI', baseUrl: 'https://api.x.ai' } as any;
    expect(supportsXhigh(model)).toBe(false);
  });

  it('should be case insensitive for baseUrl', () => {
    const model = { provider: 'openai', baseUrl: 'HTTPS://API.X.AI/V1' } as any;
    expect(supportsXhigh(model)).toBe(false);
  });
});

describe('getModelPromptCacheConfig', () => {
  it('should return promptCache if present', () => {
    const model = { promptCache: { short: 300, long: 3600 } } as any;
    const config = getModelPromptCacheConfig(model);
    expect(config).toEqual({ short: 300, long: 3600 });
  });

  it('should return undefined if not present', () => {
    const model = {} as any;
    const config = getModelPromptCacheConfig(model);
    expect(config).toBeUndefined();
  });
});

describe('getModelPromptCacheRetention', () => {
  it('should return retention if present', () => {
    const model = { promptCacheRetention: 'long' } as any;
    const retention = getModelPromptCacheRetention(model);
    expect(retention).toBe('long');
  });

  it('should return "short" as default', () => {
    const model = {} as any;
    const retention = getModelPromptCacheRetention(model);
    expect(retention).toBe('short');
  });
});

describe('MODELS constant structure', () => {
  it('should contain expected providers', () => {
    const providers = Object.keys(MODELS);
    expect(providers.length).toBeGreaterThan(0);
    expect(providers).toContain('nvidia');
  });

  it('should have models with required fields', () => {
    for (const provider of Object.keys(MODELS)) {
      const models = MODELS[provider] as Record<string, any>;
      for (const model of Object.values(models)) {
        expect(model).toHaveProperty('id');
        expect(model).toHaveProperty('name');
        expect(model).toHaveProperty('api');
        expect(model).toHaveProperty('provider');
        expect(model).toHaveProperty('baseUrl');
        expect(model).toHaveProperty('cost');
        expect(model).toHaveProperty('contextWindow');
        expect(model).toHaveProperty('maxTokens');
      }
    }
  });
});
