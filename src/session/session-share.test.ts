// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for session-share.ts
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, unlinkSync, existsSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

describe('Session Share - Structure', () => {
  it('should create temp directory', () => {
    // Test that temp directory is created
    const testDir = mkdtempSync(join(tmpdir(), 'pi-share-test-'));
    expect(existsSync(testDir)).toBe(true);
    rmSync(testDir, { recursive: true, force: true });
  });

  it('should have shareSession function exported', async () => {
    const mod = await import('./session-share.js');
    expect(typeof mod.shareSession).toBe('function');
  });
});

// Note: tryShareViaRadius and shareViaGist are internal functions, not exported.
// Full integration tests for shareSession require:
// - gh CLI authentication
// - Radius authentication
// - Network access
// These are tested manually and via e2e tests, not unit tests.