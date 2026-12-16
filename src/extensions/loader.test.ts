// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { tmpdir } from 'os';
import { existsSync, mkdirSync, rmdirSync, unlinkSync, readdirSync, writeFileSync, symlinkSync } from 'node:fs';

// Import functions to test
import { loadExtensions, loadExtension, loadExtensionFromFactory, discoverAndLoadExtensions, resolveExtensionEntries } from './loader.js';
import type { ExtensionFactory } from './types.js';
import { createExtensionRuntime } from './runner.js';

// Helper to create a minimal extension object

// Helper to create a mock factory

// Temporary directory helpers
function createTempDir(): string {
  const base = join(tmpdir(), `picro-test-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
  mkdirSync(base, { recursive: true });
  return base;
}

function cleanupDir(dir: string) {
  if (existsSync(dir)) {
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          cleanupDir(fullPath);
        } else {
          unlinkSync(fullPath);
        }
      }
      rmdirSync(dir);
    } catch {
      // ignore
    }
  }
}

// Create an ES module .mjs file that can be dynamically imported
function createMjsExtensionFile(baseDir: string, name: string, tools: string[] = [], commands: string[] = []): string {
  const filePath = join(baseDir, `${name}.mjs`);
  const toolsMap = tools.map(t => `['${t}', {}]`).join(', ');
  const commandsMap = commands.map(c => `['${c}', {}]`).join(', ');
  const code = `// ES module
export default async (context) => ({
  name: '${name}',
  path: context.extensionDir,
  tools: new Map([${toolsMap}]),
  commands: new Map([${commandsMap}]),
});`;
  writeFileSync(filePath, code);
  return filePath;
}

// Create an extension **directory** with package.json type:module and index.js
function createEsModuleExtensionDir(baseDir: string, name: string, tools: string[] = [], commands: string[] = []): string {
  const extDir = join(baseDir, name);
  mkdirSync(extDir, { recursive: true });
  // package.json to mark as ES module
  writeFileSync(join(extDir, 'package.json'), JSON.stringify({ type: 'module' }));
  const indexJs = join(extDir, 'index.js');
  const toolsMap = tools.map(t => `['${t}', {}]`).join(', ');
  const commandsMap = commands.map(c => `['${c}', {}]`).join(', ');
  const code = `// ES module
export default async (context) => ({
  name: '${name}',
  path: context.extensionDir,
  tools: new Map([${toolsMap}]),
  commands: new Map([${commandsMap}]),
});`;
  writeFileSync(indexJs, code);
  return extDir;
}

// Mark a directory as ES-module-only so vite can import plain .js files from it.
function writeEsModuleMarker(dir: string): void {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
}

// Create a plain (non-.mjs) ES module extension file.
function createJsExtensionFile(baseDir: string, name: string, tools: string[] = [], commands: string[] = []): string {
  writeEsModuleMarker(baseDir);
  const filePath = join(baseDir, `${name}.js`);
  const toolsMap = tools.map(t => `['${t}', {}]`).join(', ');
  const commandsMap = commands.map(c => `['${c}', {}]`).join(', ');
  const code = `// ES module
export default async (context) => ({
  name: '${name}',
  path: context.extensionDir,
  tools: new Map([${toolsMap}]),
  commands: new Map([${commandsMap}]),
});`;
  writeFileSync(filePath, code);
  return filePath;
}

describe('Extension Loader - loadExtensionFromFactory', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = createTempDir();
  });

  afterEach(() => {
    cleanupDir(cwd);
  });

  it('should load extension from factory', async () => {
    const factory: ExtensionFactory = async (context) => ({
      name: 'factory-ext',
      path: context.extensionDir,
      tools: new Map([['factoryTool', {}]]),
      commands: new Map(),
    });

    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(factory, cwd, null, runtime, '/virtual/path');

    expect(extension).not.toBeNull();
    expect(extension.name).toBe('factory-ext');
    expect(extension.path).toBe('/virtual/path');
    expect(extension.tools.has('factoryTool')).toBe(true);
  });

  it('should pass context with correct properties', async () => {
    const factory: ExtensionFactory = async (context) => ({
      name: 'context-test',
      path: context.extensionDir,
      tools: new Map(),
      commands: new Map(),
      captured: { extensionDir: context.extensionDir, cwd: context.cwd },
    });

    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(factory, cwd, null, runtime, '/my/ext');

    expect((extension as any).captured.extensionDir).toBe('/my/ext');
    expect((extension as any).captured.cwd).toBe(cwd);
  });

  it('should provide api and log in context', async () => {
    const factory: ExtensionFactory = async (context) => {
      expect(context.api).toBeDefined();
      expect(context.log).toBeDefined();
      expect(typeof context.log.info).toBe('function');
      expect(typeof context.log.warn).toBe('function');
      expect(typeof context.log.error).toBe('function');
      return {
        name: 'log-test',
        path: context.extensionDir,
        tools: new Map(),
        commands: new Map(),
      };
    };

    const runtime = createExtensionRuntime();
    await loadExtensionFromFactory(factory, cwd, null, runtime, '/path');
  });

  it('should handle factory returning null', async () => {
    const factory: ExtensionFactory = async () => null as any;
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(factory, cwd, null, runtime, '/path');
    expect(extension).toBeNull();
  });
});

describe('Extension Loader - loadExtensions', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = createTempDir();
  });

  afterEach(() => {
    cleanupDir(cwd);
  });

  it('should return empty results for empty paths', async () => {
    const result = await loadExtensions([], cwd);
    expect(result.extensions).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.runtime).toBeDefined();
  });

  it('should load multiple extensions from .mjs files', async () => {
    const ext1 = createMjsExtensionFile(cwd, 'ext1', ['tool1'], ['cmd1']);
    const ext2 = createMjsExtensionFile(cwd, 'ext2', ['tool2'], ['cmd2']);

    const result = await loadExtensions([ext1, ext2], cwd);

    expect(result.extensions).toHaveLength(2);
    expect(result.extensions[0].name).toBe('ext1');
    expect(result.extensions[1].name).toBe('ext2');
    expect(result.errors).toEqual([]);
  });

  it('should load extension from directory with index.js (ES module)', async () => {
    const extDir = createEsModuleExtensionDir(cwd, 'my-ext', ['tool1'], ['cmd1']);

    const result = await loadExtensions([extDir], cwd);

    expect(result.extensions).toHaveLength(1);
    expect(result.extensions[0].name).toBe('my-ext');
    expect(result.errors).toEqual([]);
  });

  it('should capture errors for non-existent paths', async () => {
    const result = await loadExtensions([join(cwd, 'nonexistent.mjs')], cwd);
    expect(result.extensions).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toContain('nonexistent.mjs');
    expect(result.errors[0].error).toMatch(/does not exist|Extension path/);
  });

  it('should detect extension name collisions', async () => {
    const ext1 = createMjsExtensionFile(cwd, 'duplicate');
    const ext2 = createMjsExtensionFile(cwd, 'duplicate');

    const result = await loadExtensions([ext1, ext2], cwd);

    expect(result.extensions).toHaveLength(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].error).toContain('Duplicate extension name: duplicate');
  });

  it('should detect tool name collisions', async () => {
    const ext1 = createMjsExtensionFile(cwd, 'ext1', ['commonTool']);
    const ext2 = createMjsExtensionFile(cwd, 'ext2', ['commonTool']);

    const result = await loadExtensions([ext1, ext2], cwd);

    expect(result.extensions).toHaveLength(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].error).toContain('Duplicate tool name: commonTool');
  });

  it('should detect command name collisions', async () => {
    const ext1 = createMjsExtensionFile(cwd, 'ext1', [], ['commonCmd']);
    const ext2 = createMjsExtensionFile(cwd, 'ext2', [], ['commonCmd']);

    const result = await loadExtensions([ext1, ext2], cwd);

    expect(result.extensions).toHaveLength(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].error).toContain('Duplicate command name: commonCmd');
  });

  it('should accumulate multiple collision errors', async () => {
    createMjsExtensionFile(cwd, 'ext1', ['toolA', 'common']);
    createMjsExtensionFile(cwd, 'ext2', ['toolB', 'common'], ['cmdX']);
    createMjsExtensionFile(cwd, 'ext3', [], ['cmdX']);

    const result = await loadExtensions([
      join(cwd, 'ext1.mjs'),
      join(cwd, 'ext2.mjs'),
      join(cwd, 'ext3.mjs')
    ], cwd);

    expect(result.extensions).toHaveLength(3);
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
    expect(result.errors.some(e => e.error.includes('common'))).toBe(true);
    expect(result.errors.some(e => e.error.includes('cmdX'))).toBe(true);
  });

  it('should share runtime across all loads', async () => {
    createMjsExtensionFile(cwd, 'ext1');
    createMjsExtensionFile(cwd, 'ext2');

    const result = await loadExtensions([
      join(cwd, 'ext1.mjs'),
      join(cwd, 'ext2.mjs')
    ], cwd);

    expect(result.extensions).toHaveLength(2);
    expect(result.runtime).toBeDefined();
    expect(result.runtime.flagValues).toBeInstanceOf(Map);
    expect(result.runtime.pendingProviderRegistrations).toBeInstanceOf(Array);
  });

  it('should handle errors and successes mixed', async () => {
    // Create two valid extensions; simulate one error by passing non-existent path in between
    const ext1 = createMjsExtensionFile(cwd, 'good1');
    const ext2 = createMjsExtensionFile(cwd, 'good2');

    const result = await loadExtensions([
      join(cwd, 'bad1.mjs'), // non-existent
      ext1,
      join(cwd, 'bad2.mjs'), // non-existent
      ext2
    ], cwd);

    expect(result.extensions).toHaveLength(2);
    expect(result.errors).toHaveLength(2);
    const names = result.extensions.map(e => e.name).sort();
    expect(names).toEqual(['good1', 'good2']);
  });
});

describe('Extension Loader - discoverAndLoadExtensions', () => {
  let cwd: string;
  let agentDir: string;

  beforeEach(() => {
    cwd = createTempDir();
    agentDir = createTempDir();
  });

  afterEach(() => {
    cleanupDir(cwd);
    cleanupDir(agentDir);
  });

  it('should discover extensions from agentDir/extensions', async () => {
    const agentExtensionsDir = join(agentDir, 'extensions');
    mkdirSync(agentExtensionsDir, { recursive: true });
    // Create an extension **subdirectory** with index.js inside the extensions folder
    createEsModuleExtensionDir(agentExtensionsDir, 'agent-ext');

    const result = await discoverAndLoadExtensions({ cwd, agentDir });

    expect(result.extensions).toHaveLength(1);
    expect(result.extensions[0].name).toBe('agent-ext');
    expect(result.errors).toEqual([]);
  });

  it('should discover extensions from .pi/extensions', async () => {
    const piExtDir = join(cwd, '.pi', 'extensions');
    mkdirSync(piExtDir, { recursive: true });
    createEsModuleExtensionDir(piExtDir, 'pi-ext');

    const result = await discoverAndLoadExtensions({ cwd, agentDir });

    expect(result.extensions).toHaveLength(1);
    expect(result.extensions[0].name).toBe('pi-ext');
    expect(result.errors).toEqual([]);
  });

  it('should handle additionalPaths', async () => {
    // Create the extension directly at cwd/custom-ext and pass it as the additional path
    createEsModuleExtensionDir(cwd, 'custom-ext');

    const result = await discoverAndLoadExtensions({
      cwd,
      agentDir,
      additionalPaths: ['./custom-ext']
    });

    expect(result.extensions).toHaveLength(1);
    expect(result.extensions[0].name).toBe('custom-ext');
    expect(result.errors).toEqual([]);
  });

  it('should return empty when no extension directories exist', async () => {
    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.extensions).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it('should load extensions declared in package.json pi.extensions', async () => {
    // Create an extension **subdirectory** with package.json pi.extensions pointing to a .js file
    const agentExtensionsDir = join(agentDir, 'extensions');
    mkdirSync(agentExtensionsDir, { recursive: true });
    const extName = 'pkg-ext';
    const extDir = join(agentExtensionsDir, extName);
    mkdirSync(extDir, { recursive: true });
    // Create a sub JS file inside the extension directory referenced by pi.extensions
    const subJsPath = join(extDir, 'sub.js');
    const subContent = `module.exports = async (ctx) => ({
  name: 'pi-sub',
  path: ctx.extensionDir,
  tools: new Map([['subTool', {}]]),
  commands: new Map(),
});`;
    writeFileSync(subJsPath, subContent, 'utf-8');
    // Create package.json with pi.extensions pointing to ./sub.js
    writeFileSync(join(extDir, 'package.json'), JSON.stringify({ pi: { extensions: ['./sub.js'] } }));

    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.extensions.some(e => e.name === 'pi-sub')).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('should combine multiple sources', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    const piExtDir = join(cwd, '.pi', 'extensions');
    mkdirSync(agentExtDir);
    mkdirSync(piExtDir, { recursive: true });

    // Create extensions in standard locations (as subdirectories)
    createEsModuleExtensionDir(agentExtDir, 'agent-ext');
    createEsModuleExtensionDir(piExtDir, 'pi-ext');
    // For additionalPaths, create extension directly in cwd
    createEsModuleExtensionDir(cwd, 'custom');

    const result = await discoverAndLoadExtensions({
      cwd,
      agentDir,
      additionalPaths: ['./custom']
    });

    expect(result.extensions).toHaveLength(3);
    const names = result.extensions.map(e => e.name).sort();
    expect(names).toEqual(['agent-ext', 'custom', 'pi-ext']);
  });

  it('should pass through loadExtensions return value directly', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    mkdirSync(agentExtDir);
    // Since we now create at least one extension, result will have data
    createEsModuleExtensionDir(agentExtDir, 'ext');
    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.extensions).toHaveLength(1);
    expect(result.extensions[0].name).toBe('ext');
  });
});

describe('Extension Loader - createExtensionAPI (indirect)', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = createTempDir();
  });

  afterEach(() => {
    cleanupDir(cwd);
  });

  it('should return an extensible plain object', async () => {
    let capturedApi: any;
    const factory: ExtensionFactory = async (context) => {
      capturedApi = context.api;
      return {
        name: 'api-test',
        path: context.extensionDir,
        tools: new Map(),
        commands: new Map(),
      };
    };

    const runtime = createExtensionRuntime();
    await loadExtensionFromFactory(factory, cwd, null, runtime, '/path');

    expect(capturedApi).toBeDefined();
    expect(typeof capturedApi).toBe('object');
    capturedApi.testProp = 'value';
    expect(capturedApi.testProp).toBe('value');
  });
});

describe('Extension Loader - resolveExtensionEntries', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = createTempDir();
  });

  afterEach(() => {
    cleanupDir(cwd);
  });

  it('prefers index.ts when present', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'index.ts'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'index.js'), 'export default {}');
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([join(cwd, 'ext', 'index.ts')]);
  });

  it('falls back to index.js when only index.js is present', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'index.js'), 'export default {}');
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([join(cwd, 'ext', 'index.js')]);
  });

  it('returns null when neither index nor package.json exist', () => {
    mkdirSync(join(cwd, 'empty'), { recursive: true });
    expect(resolveExtensionEntries(join(cwd, 'empty'))).toBeNull();
    expect(resolveExtensionEntries(join(cwd, 'does-not-exist'))).toBeNull();
  });

  it('resolves declared pi.extensions entries in declaration order', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'a.js'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'b.js'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'package.json'), JSON.stringify({ pi: { extensions: ['./a.js', './b.js'] } }));
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([
      join(cwd, 'ext', 'a.js'),
      join(cwd, 'ext', 'b.js'),
    ]);
  });

  it('skips declared pi.extensions entries that do not exist', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'a.js'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'package.json'), JSON.stringify({ pi: { extensions: ['./missing.js', './a.js'] } }));
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([join(cwd, 'ext', 'a.js')]);
  });

  it('falls back to index files when every declared entry is missing', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'index.js'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'package.json'), JSON.stringify({ pi: { extensions: ['./gone.js'] } }));
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([join(cwd, 'ext', 'index.js')]);
  });

  it('falls back to index files when pi.extensions is an empty array', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'index.js'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'package.json'), JSON.stringify({ pi: { extensions: [] } }));
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([join(cwd, 'ext', 'index.js')]);
  });

  it('ignores a package.json without a pi section', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'index.js'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'package.json'), JSON.stringify({ name: 'x' }));
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([join(cwd, 'ext', 'index.js')]);
  });

  it('ignores a malformed package.json and uses the index file', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'index.js'), 'export default {}');
    writeFileSync(join(cwd, 'ext', 'package.json'), '{ not json');
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toEqual([join(cwd, 'ext', 'index.js')]);
  });

  it('returns null when pi.extensions is set but no files exist', () => {
    mkdirSync(join(cwd, 'ext'), { recursive: true });
    writeFileSync(join(cwd, 'ext', 'package.json'), JSON.stringify({ pi: { extensions: ['./gone.js'] } }));
    expect(resolveExtensionEntries(join(cwd, 'ext'))).toBeNull();
  });
});

describe('Extension Loader - loadExtension (single path)', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = createTempDir();
  });

  afterEach(() => {
    cleanupDir(cwd);
  });

  it('loads a plain .js file and points extensionDir at its parent', async () => {
    const file = createJsExtensionFile(cwd, 'js-ext', ['jsTool']);
    const runtime = createExtensionRuntime();
    const extension = await loadExtension(file, cwd, null, runtime);
    expect(extension?.name).toBe('js-ext');
    expect((extension as any).path).toBe(cwd);
    expect(extension?.tools.has('jsTool')).toBe(true);
  });

  it('keeps the file path as extensionDir for a .mjs file', async () => {
    const file = createMjsExtensionFile(cwd, 'mjs-ext');
    const extension = await loadExtension(file, cwd, null, createExtensionRuntime());
    expect((extension as any).path).toBe(file);
  });

  it('throws for a path that does not exist', async () => {
    await expect(loadExtension(join(cwd, 'nope.mjs'), cwd, null, createExtensionRuntime()))
      .rejects.toThrow(/Extension path does not exist/);
  });

  it('throws when a directory has no entry point', async () => {
    const dir = join(cwd, 'empty-ext');
    mkdirSync(dir, { recursive: true });
    await expect(loadExtension(dir, cwd, null, createExtensionRuntime()))
      .rejects.toThrow(/No extension entry point found/);
  });

  it('reports the underlying import failure', async () => {
    const file = join(cwd, 'broken.mjs');
    writeFileSync(file, 'export default ( oops');
    await expect(loadExtension(file, cwd, null, createExtensionRuntime()))
      .rejects.toThrow(/^Failed to load extension:/);
  });

  it('accepts a module that exports "extension" instead of "default"', async () => {
    const file = join(cwd, 'named.mjs');
    writeFileSync(file, "export const extension = async (ctx) => ({ name: 'named-ext', path: ctx.extensionDir, tools: new Map([['namedTool', {}]]), commands: new Map() });");
    const extension = await loadExtension(file, cwd, null, createExtensionRuntime());
    expect(extension?.name).toBe('named-ext');
    expect(extension?.tools.has('namedTool')).toBe(true);
  });

  it('accepts a non-function default export as the extension object', async () => {
    const file = join(cwd, 'obj.mjs');
    writeFileSync(file, "export default { name: 'obj-ext', path: 'fixed-path', tools: new Map([['objTool', {}]]), commands: new Map() };");
    const extension = await loadExtension(file, cwd, null, createExtensionRuntime());
    expect((extension as any).name).toBe('obj-ext');
    expect((extension as any).path).toBe('fixed-path');
    expect(extension?.tools.has('objTool')).toBe(true);
  });

  it('uses the first entry point declared in package.json for a directory', async () => {
    const dir = join(cwd, 'pkg-dir');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', pi: { extensions: ['./entry.js'] } }));
    writeFileSync(join(dir, 'entry.js'), "export default async (ctx) => ({ name: 'pkg-entry', path: ctx.extensionDir, tools: new Map(), commands: new Map() });");
    const extension = await loadExtension(dir, cwd, null, createExtensionRuntime());
    expect(extension?.name).toBe('pkg-entry');
    // a directory keeps its own path as extensionDir
    expect((extension as any).path).toBe(dir);
  });

  it('always provides log helpers in the extension context', async () => {
    const file = createMjsExtensionFile(cwd, 'ctx-ext');
    let seenLog: any;
    const factory = async (ctx: any) => {
      seenLog = ctx.log;
      return { name: 'ctx-ext', path: ctx.extensionDir, tools: new Map(), commands: new Map() };
    };
    const extension = await loadExtension(file, cwd, null, createExtensionRuntime());
    expect(extension?.name).toBe('ctx-ext');
    await loadExtensionFromFactory(factory as any, cwd, null, createExtensionRuntime(), '/p');
    expect(typeof seenLog.info).toBe('function');
    expect(typeof seenLog.warn).toBe('function');
    expect(typeof seenLog.error).toBe('function');
  });

  it('returns null from loadExtensions for a path whose factory returns null', async () => {
    const file = join(cwd, 'nullexport.mjs');
    writeFileSync(file, 'export default async () => null;');
    const result = await loadExtensions([file], cwd);
    expect(result.extensions).toEqual([]);
    expect(result.errors).toEqual([]);
  });
});

describe('Extension Loader - discoverAndLoadExtensions (discovery details)', () => {
  let cwd: string;
  let agentDir: string;

  beforeEach(() => {
    cwd = createTempDir();
    agentDir = createTempDir();
  });

  afterEach(() => {
    cleanupDir(cwd);
    cleanupDir(agentDir);
  });

  it('picks up a direct .js file inside the extensions directory', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    mkdirSync(agentExtDir, { recursive: true });
    createJsExtensionFile(agentExtDir, 'direct-js', ['directTool']);
    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.errors).toEqual([]);
    expect(result.extensions.map(e => e.name)).toEqual(['direct-js']);
    expect(result.extensions[0].tools.has('directTool')).toBe(true);
  });

  it('ignores files that are neither .js nor .ts', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    mkdirSync(agentExtDir, { recursive: true });
    writeFileSync(join(agentExtDir, 'notes.txt'), 'not an extension');
    writeFileSync(join(agentExtDir, 'README.md'), 'not an extension');
    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.extensions).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it('picks up a symlinked .js file inside the extensions directory', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    mkdirSync(agentExtDir, { recursive: true });
    const realDir = join(agentDir, 'real');
    mkdirSync(realDir, { recursive: true });
    createJsExtensionFile(realDir, 'linked-ext');
    try {
      symlinkSync(join(realDir, 'linked-ext.js'), join(agentExtDir, 'linked-ext.js'));
    } catch {
      return; // symlinks not permitted in this environment
    }
    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.errors).toEqual([]);
    expect(result.extensions.map(e => e.name)).toEqual(['linked-ext']);
  });

  it('falls back to the directory itself when it has no entry point (and reports the load error)', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    mkdirSync(agentExtDir, { recursive: true });
    mkdirSync(join(agentExtDir, 'no-entry'), { recursive: true });
    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.extensions).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].error).toContain('No extension entry point found');
  });

  it('ignores additional paths that do not exist', async () => {
    const result = await discoverAndLoadExtensions({ cwd, agentDir, additionalPaths: ['./missing-ext'] });
    expect(result.extensions).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it('loads a plain .js file passed as an additional path', async () => {
    createJsExtensionFile(cwd, 'extra-js', ['extraTool']);
    const result = await discoverAndLoadExtensions({ cwd, agentDir, additionalPaths: ['./extra-js.js'] });
    expect(result.errors).toEqual([]);
    expect(result.extensions.map(e => e.name)).toEqual(['extra-js']);
    expect(result.extensions[0].tools.has('extraTool')).toBe(true);
  });

  it('ignores an additional path with an unsupported extension', async () => {
    writeFileSync(join(cwd, 'extra.txt'), 'not an extension');
    const result = await discoverAndLoadExtensions({ cwd, agentDir, additionalPaths: ['./extra.txt'] });
    expect(result.extensions).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it('discovers individual .js files in an additional directory without an entry point', async () => {
    const dir = join(cwd, 'plain-dir');
    mkdirSync(dir, { recursive: true });
    createJsExtensionFile(dir, 'inner-a');
    createJsExtensionFile(dir, 'inner-b');
    writeFileSync(join(dir, 'ignore.txt'), 'nope');
    const result = await discoverAndLoadExtensions({ cwd, agentDir, additionalPaths: ['./plain-dir'] });
    expect(result.errors).toEqual([]);
    expect(result.extensions.map(e => e.name).sort()).toEqual(['inner-a', 'inner-b']);
  });

  it('prefers the declared entry points of an additional directory', async () => {
    const dir = join(cwd, 'entry-dir');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', pi: { extensions: ['./main.js'] } }));
    writeFileSync(join(dir, 'main.js'), "export default async (ctx) => ({ name: 'main-ext', path: ctx.extensionDir, tools: new Map(), commands: new Map() });");
    writeFileSync(join(dir, 'other.js'), "export default async (ctx) => ({ name: 'other-ext', path: ctx.extensionDir, tools: new Map(), commands: new Map() });");
    const result = await discoverAndLoadExtensions({ cwd, agentDir, additionalPaths: ['./entry-dir'] });
    expect(result.errors).toEqual([]);
    expect(result.extensions.map(e => e.name)).toEqual(['main-ext']);
  });

  it('keeps going when the extensions directory holds both a good and a broken extension', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    mkdirSync(agentExtDir, { recursive: true });
    createJsExtensionFile(agentExtDir, 'good');
    writeFileSync(join(agentExtDir, 'bad.js'), 'export default ( oops');
    const result = await discoverAndLoadExtensions({ cwd, agentDir });
    expect(result.extensions.map(e => e.name)).toEqual(['good']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].error).toContain('Failed to load extension');
  });

  it('returns an empty result when only additionalPaths are given and they are all missing', async () => {
    const result = await discoverAndLoadExtensions({ cwd, agentDir, additionalPaths: ['/definitely/not/here'] });
    expect(result.extensions).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it('passes the eventBus through to loadExtensions without breaking discovery', async () => {
    const agentExtDir = join(agentDir, 'extensions');
    mkdirSync(agentExtDir, { recursive: true });
    createEsModuleExtensionDir(agentExtDir, 'bus-ext');
    const result = await discoverAndLoadExtensions({ cwd, agentDir, eventBus: { on: () => () => {} } });
    expect(result.extensions.map(e => e.name)).toEqual(['bus-ext']);
    expect(result.errors).toEqual([]);
  });
});
