// SPDX-License-Identifier: Apache-2.0
// F-19 (AUDIT.md) — validate option: extension API stub nay fail loudly với
// lỗi rõ ràng tại điểm dùng (trước: "foo is not a function" misterious).
// API thật = quyết định surface còn chờ (không trong phạm vi option này).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { tmpdir } from 'os';
import { mkdtempSync, rmSync } from 'fs';
import { loadExtensionFromFactory } from './loader.js';
import { createExtensionRuntime } from './runner.js';
import type { ExtensionFactory, ExtensionContext } from './types.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'ext-f19-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

async function captureApi(): Promise<any> {
  let captured: ExtensionContext | undefined;
  const factory: ExtensionFactory = async (context) => {
    captured = context;
    return { name: 'f19-test', path: context.extensionDir, tools: new Map(), commands: new Map() } as any;
  };
  await loadExtensionFromFactory(factory, tempDir, null, createExtensionRuntime(), '/virtual/f19');
  return captured?.api;
}

describe('F-19 extension API stub (validate option)', () => {
  it('calling an unimplemented api member throws a clear error (not "is not a function")', async () => {
    const api = await captureApi();
    expect(() => api.sendMessage('hello')).toThrow(/Extension API "sendMessage" is not implemented yet \(F-19/);
  });

  it('error message names the member + actionable guidance', async () => {
    const api = await captureApi();
    expect(() => api.registerTool({})).toThrow(/remove the api\.registerTool call/);
  });

  it('api is non-thenable (await/return không coi là thenable)', async () => {
    const api = await captureApi();
    expect(api.then).toBeUndefined();
    await expect(Promise.resolve(api)).resolves.toBe(api);
  });

  it('symbol members (Symbol.iterator…) → undefined (inspect/iteration không crash)', async () => {
    const api = await captureApi();
    expect((api as any)[Symbol.iterator]).toBeUndefined();
  });

  it("extension không chạm api vẫn load bình thường (no regression)", async () => {
    const extension = await loadExtensionFromFactory(
      async (context) => ({ name: 'plain', path: context.extensionDir, tools: new Map(), commands: new Map() }),
      tempDir, null, createExtensionRuntime(), '/virtual/plain',
    );
    expect(extension.name).toBe('plain');
  });
});