// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for grep tool (search file contents)
 */

import { describe, it, expect } from 'vitest';
import { createGrepToolDefinition } from './grep-tool.js';

describe('Grep Tool Definition', () => {
  it('should create definition with correct schema', () => {
    const def = createGrepToolDefinition('/test/cwd');
    
    expect(def.name).toBe('grep');
    expect(def.description).toContain('pattern');
    expect(def.schema).toBeDefined();
    expect(def.schema.required).toContain('pattern');
    expect(def.execute).toBeDefined();
  });

  it('should have prompt snippet and guides', () => {
    const def = createGrepToolDefinition('/test/cwd');
    
    expect(def.promptSnippet).toContain('grep');
    expect(def.promptGuides).toBeDefined();
    expect(def.promptGuides?.length).toBeGreaterThan(0);
  });
});

describe('Grep Tool - Schema Validation', () => {
  it('should have required properties in schema', () => {
    const def = createGrepToolDefinition('/test/cwd');
    
    expect(def.schema.type).toBe('object');
    expect(def.schema.properties).toBeDefined();
    expect(def.schema.properties.pattern).toBeDefined();
    expect(def.schema.properties.pattern.type).toBe('string');
    expect(def.schema.properties.path).toBeDefined();
    expect(def.schema.properties.path.type).toBe('string');
    expect(def.schema.properties.glob).toBeDefined();
    expect(def.schema.properties.glob.type).toBe('string');
    expect(def.schema.properties.ignoreCase).toBeDefined();
    expect(def.schema.properties.ignoreCase.type).toBe('boolean');
    expect(def.schema.properties.literal).toBeDefined();
    expect(def.schema.properties.literal.type).toBe('boolean');
    expect(def.schema.properties.context).toBeDefined();
    expect(def.schema.properties.context.type).toBe('number');
    expect(def.schema.properties.limit).toBeDefined();
    expect(def.schema.properties.limit.type).toBe('number');
  });

  it('should have prompt guides with useful info', () => {
    const def = createGrepToolDefinition('/test/cwd');
    
    expect(def.promptGuides).toBeDefined();
    expect(def.promptGuides?.some(g => g.includes('regex'))).toBe(true);
    expect(def.promptGuides?.some(g => g.includes('glob'))).toBe(true);
    expect(def.promptGuides?.some(g => g.includes('context'))).toBe(true);
  });
});