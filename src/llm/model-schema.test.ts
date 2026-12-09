// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for model-schema.ts
 */

import { describe, it, expect } from 'vitest';
import { 
  validateModel, 
  validateAllModels, 
  ValidationError, 
  ValidationResult 
} from './model-schema.js';

describe('validateModel', () => {
  // Helper to create a valid model
  function createValidModel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'test-model',
      name: 'Test Model',
      api: 'openai-completions',
      provider: 'test',
      baseUrl: 'https://api.example.com/v1',
      reasoning: false,
      input: ['text'],
      cost: {
        input: 1.0,
        output: 2.0,
        cacheRead: 0.5,
        cacheWrite: 0.5,
      },
      contextWindow: 128000,
      maxTokens: 8192,
      ...overrides,
    };
  }

  describe('Required fields validation', () => {
    it('should pass with all required fields', () => {
      const result = validateModel(createValidModel());
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should fail for missing id', () => {
      const model = createValidModel({ id: undefined });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'id')).toBe(true);
    });

    it('should fail for empty id', () => {
      const model = createValidModel({ id: '' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'id')).toBe(true);
    });

    it('should fail for missing name', () => {
      const model = createValidModel({ name: undefined });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'name')).toBe(true);
    });

    it('should fail for missing api', () => {
      const model = createValidModel({ api: undefined });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'api')).toBe(true);
    });

    it('should fail for missing provider', () => {
      const model = createValidModel({ provider: undefined });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'provider')).toBe(true);
    });

    it('should fail for missing baseUrl', () => {
      const model = createValidModel({ baseUrl: undefined });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'baseUrl')).toBe(true);
    });
  });

  describe('Reasoning validation', () => {
    it('should pass with boolean reasoning', () => {
      const model = createValidModel({ reasoning: true });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for non-boolean reasoning', () => {
      const model = createValidModel({ reasoning: 'yes' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'reasoning')).toBe(true);
    });
  });

  describe('Input modalities validation', () => {
    it('should pass with valid input array', () => {
      const model = createValidModel({ input: ['text', 'image'] });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for empty input array', () => {
      const model = createValidModel({ input: [] });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'input')).toBe(true);
    });

    it('should fail for non-array input', () => {
      const model = createValidModel({ input: 'text' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'input')).toBe(true);
    });

    it('should warn for unknown modality', () => {
      const model = createValidModel({ input: ['text', 'audio'] });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
      expect(result.warnings.some(w => w.field === 'input' && w.message.includes('unknown modality'))).toBe(true);
    });
  });

  describe('Cost validation', () => {
    it('should fail when cost is missing', () => {
      const model = createValidModel({ cost: undefined });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'cost')).toBe(true);
    });

    it('should pass with valid cost', () => {
      const model = createValidModel({ 
        cost: { input: 1.0, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for negative cost values', () => {
      const model = createValidModel({ 
        cost: { input: -1, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'cost.input')).toBe(true);
    });

    it('should pass with valid tiers', () => {
      const model = createValidModel({ 
        cost: { 
          input: 1.0, 
          output: 2.0, 
          cacheRead: 0.5, 
          cacheWrite: 0.5,
          tiers: [
            { inputTokensAbove: 100000, input: 0.5, output: 1.0, cacheRead: 0.25, cacheWrite: 0.25 }
          ]
        }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for invalid tier inputTokensAbove', () => {
      const model = createValidModel({ 
        cost: { 
          input: 1.0, 
          output: 2.0, 
          cacheRead: 0.5, 
          cacheWrite: 0.5,
          tiers: [{ inputTokensAbove: 0, input: 0.5, output: 1.0, cacheRead: 0.25, cacheWrite: 0.25 }]
        }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field.includes('inputTokensAbove'))).toBe(true);
    });

    it('should warn for unsorted tiers', () => {
      const model = createValidModel({ 
        cost: { 
          input: 1.0, 
          output: 2.0, 
          cacheRead: 0.5, 
          cacheWrite: 0.5,
          tiers: [
            { inputTokensAbove: 100000, input: 0.5, output: 1.0, cacheRead: 0.25, cacheWrite: 0.25 },
            { inputTokensAbove: 50000, input: 0.75, output: 1.5, cacheRead: 0.3, cacheWrite: 0.3 }
          ]
        }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
      expect(result.warnings.some(w => w.field.includes('tiers') && w.message.includes('sorted'))).toBe(true);
    });
  });

  describe('contextWindow and maxTokens validation', () => {
    it('should pass with positive numbers', () => {
      const model = createValidModel({ contextWindow: 128000, maxTokens: 8192 });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for zero contextWindow', () => {
      const model = createValidModel({ contextWindow: 0 });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'contextWindow')).toBe(true);
    });

    it('should fail for negative maxTokens', () => {
      const model = createValidModel({ maxTokens: -1 });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'maxTokens')).toBe(true);
    });
  });

  describe('promptCache validation', () => {
    it('should pass with valid promptCache', () => {
      const model = createValidModel({ promptCache: { short: 300, long: 3600 } });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for missing promptCache.short', () => {
      const model = createValidModel({ promptCache: { long: 3600 } });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'promptCache.short')).toBe(true);
    });

    it('should fail for zero promptCache.short', () => {
      const model = createValidModel({ promptCache: { short: 0, long: 3600 } });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'promptCache.short')).toBe(true);
    });
  });

  describe('promptCacheRetention validation', () => {
    it('should pass for short', () => {
      const model = createValidModel({ promptCacheRetention: 'short' });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should pass for long', () => {
      const model = createValidModel({ promptCacheRetention: 'long' });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for invalid value', () => {
      const model = createValidModel({ promptCacheRetention: 'medium' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'promptCacheRetention')).toBe(true);
    });
  });

  describe('inputLimits validation', () => {
    it('should pass with valid inputLimits', () => {
      const model = createValidModel({ 
        inputLimits: { 
          maxRequestBytes: 1000000,
          images: { maxPerMessage: 10, maxPerRequest: 20 }
        }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for invalid maxRequestBytes', () => {
      const model = createValidModel({ inputLimits: { maxRequestBytes: -1 } });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'inputLimits.maxRequestBytes')).toBe(true);
    });

    it('should fail for non-integer maxPerMessage', () => {
      const model = createValidModel({ 
        inputLimits: { images: { maxPerMessage: 1.5 } }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'inputLimits.images.maxPerMessage')).toBe(true);
    });

    it('should fail for invalid resize maxWidth', () => {
      const model = createValidModel({ 
        inputLimits: { images: { resize: { maxWidth: -100 } } }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'inputLimits.images.resize.maxWidth')).toBe(true);
    });

    it('should fail for invalid jpegQuality', () => {
      const model = createValidModel({ 
        inputLimits: { images: { resize: { jpegQuality: 150 } } }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'inputLimits.images.resize.jpegQuality')).toBe(true);
    });
  });

  describe('costTiers validation', () => {
    it('should pass with valid costTiers', () => {
      const model = createValidModel({ 
        costTiers: [
          { inputTokensAbove: 100000, input: 0.5, output: 1.0, cacheRead: 0.25, cacheWrite: 0.25 }
        ]
      });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for non-array costTiers', () => {
      const model = createValidModel({ costTiers: 'invalid' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'costTiers')).toBe(true);
    });

    it('should fail for invalid tier inputTokensAbove', () => {
      const model = createValidModel({ 
        costTiers: [{ inputTokensAbove: -1, input: 0.5, output: 1.0, cacheRead: 0.25, cacheWrite: 0.25 }]
      });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field.includes('inputTokensAbove'))).toBe(true);
    });
  });

  describe('sessionAffinityFormat validation', () => {
    it('should pass for openai', () => {
      const model = createValidModel({ sessionAffinityFormat: 'openai' });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should pass for openai-nosession', () => {
      const model = createValidModel({ sessionAffinityFormat: 'openai-nosession' });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should pass for openrouter', () => {
      const model = createValidModel({ sessionAffinityFormat: 'openrouter' });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for invalid value', () => {
      const model = createValidModel({ sessionAffinityFormat: 'invalid' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'sessionAffinityFormat')).toBe(true);
    });
  });

  describe('thinkingBudgetField validation', () => {
    it('should pass for valid values', () => {
      for (const val of ['thinking_token_budget', 'thinking_budget', 'thinking_budget_tokens']) {
        const model = createValidModel({ thinkingBudgetField: val });
        const result = validateModel(model);
        expect(result.valid).toBe(true);
      }
    });

    it('should fail for invalid value', () => {
      const model = createValidModel({ thinkingBudgetField: 'invalid' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'thinkingBudgetField')).toBe(true);
    });
  });

  describe('thinkingLevelMap validation', () => {
    it('should pass with integer values', () => {
      const model = createValidModel({ 
        thinkingLevelMap: { low: 1000, high: 4000 }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should warn for non-integer values', () => {
      const model = createValidModel({ 
        thinkingLevelMap: { low: 1000.5 }
      });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
      expect(result.warnings.some(w => w.field.includes('thinkingLevelMap'))).toBe(true);
    });

    it('should fail for non-object', () => {
      const model = createValidModel({ thinkingLevelMap: 'invalid' });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'thinkingLevelMap')).toBe(true);
    });
  });

  describe('compat validation', () => {
    it('should pass with valid object', () => {
      const model = createValidModel({ compat: { supportsStore: true } });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for array', () => {
      const model = createValidModel({ compat: [] });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'compat')).toBe(true);
    });
  });

  describe('headers validation', () => {
    it('should pass with valid object', () => {
      const model = createValidModel({ headers: { 'X-Custom': 'value' } });
      const result = validateModel(model);
      expect(result.valid).toBe(true);
    });

    it('should fail for array', () => {
      const model = createValidModel({ headers: [] });
      const result = validateModel(model);
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'headers')).toBe(true);
    });
  });
});

describe('validateAllModels', () => {
  it('should pass for valid models', () => {
    const models = {
      test: {
        'model-1': {
          id: 'model-1',
          name: 'Model 1',
          api: 'openai-completions',
          provider: 'test',
          baseUrl: 'https://api.example.com/v1',
          reasoning: false,
          input: ['text'],
          cost: { input: 1.0, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 },
          contextWindow: 128000,
          maxTokens: 8192,
        },
      },
    };

    const result = validateAllModels(models);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('should fail for invalid models', () => {
    const models = {
      test: {
        'model-1': {
          id: 'model-1',
          name: 'Model 1',
          api: 'openai-completions',
          provider: 'test',
          baseUrl: 'https://api.example.com/v1',
          reasoning: false,
          input: ['text'],
          cost: { input: 1.0, output: 2.0, cacheRead: 0.5, cacheWrite: 0.5 },
          contextWindow: -1, // invalid
          maxTokens: 8192,
        },
      },
    };

    const result = validateAllModels(models);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors[0].field).toContain('test.model-1.contextWindow');
  });

  it('should collect errors with provider and modelId prefix', () => {
    const models = {
      provider1: {
        model1: { id: 'model1', name: 'M1', api: 'api', provider: 'p1', baseUrl: 'url', input: ['text'], cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, contextWindow: -1, maxTokens: 1 },
      },
      provider2: {
        model2: { id: 'model2', name: 'M2', api: 'api', provider: 'p2', baseUrl: 'url', input: ['text'], cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, contextWindow: -1, maxTokens: 1 },
      },
    };

    const result = validateAllModels(models);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBe(2);
    expect(result.errors[0].field).toContain('provider1.model1.contextWindow');
    expect(result.errors[1].field).toContain('provider2.model2.contextWindow');
  });
});