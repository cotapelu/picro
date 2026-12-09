// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for find tool (find files by glob pattern)
 */

import { describe, it, expect } from 'vitest';
import { createFindToolDefinition } from './find-tool.js';

describe('Find Tool Definition', () => {
  it('should create definition with correct schema', () => {
    const def = createFindToolDefinition('/test/cwd');
    
    expect(def.name).toBe('find');
    expect(def.description).toContain('glob pattern');
    expect(def.schema).toBeDefined();
    expect(def.schema.required).toContain('pattern');
    expect(def.execute).toBeDefined();
  });

  it('should have prompt snippet and guides', () => {
    const def = createFindToolDefinition('/test/cwd');
    
    expect(def.promptSnippet).toContain('find');
    expect(def.promptGuides).toBeDefined();
    expect(def.promptGuides?.length).toBeGreaterThan(0);
  });
});

describe('Find Tool - Schema Validation', () => {
  it('should have required properties in schema', () => {
    const def = createFindToolDefinition('/test/cwd');
    
    expect(def.schema.type).toBe('object');
    expect(def.schema.properties).toBeDefined();
    expect(def.schema.properties.pattern).toBeDefined();
    expect(def.schema.properties.pattern.type).toBe('string');
    expect(def.schema.properties.path).toBeDefined();
    expect(def.schema.properties.path.type).toBe('string');
    expect(def.schema.properties.limit).toBeDefined();
    expect(def.schema.properties.limit.type).toBe('number');
  });

  it('should have prompt guides with useful info', () => {
    const def = createFindToolDefinition('/test/cwd');
    
    expect(def.promptGuides).toBeDefined();
    expect(def.promptGuides?.some(g => g.includes('glob'))).toBe(true);
    expect(def.promptGuides?.some(g => g.includes('path'))).toBe(true);
  });
});