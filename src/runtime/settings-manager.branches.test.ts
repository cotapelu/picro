import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SettingsManager, type SettingsStorage } from './settings-manager.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function createManager(initial: Partial<any> = {}) {
  return SettingsManager.inMemory(initial);
}

/** In-memory storage with independent global/project slots (mirrors settings-manager.test.ts). */
class InMemoryStorage implements SettingsStorage {
  global: string | undefined;
  project: string | undefined;
  /** scope whose next withLock() must throw */
  throwOnScope: 'global' | 'project' | null = null;
  /** value thrown when throwOnScope matches (may be a non-Error) */
  throwValue: unknown = new Error('storage unavailable');
  writes: Array<{ scope: string; content: string }> = [];

  withLock(scope: 'global' | 'project', fn: (current: string | undefined) => string | undefined): void {
    if (this.throwOnScope === scope) {
      throw this.throwValue;
    }
    const current = scope === 'global' ? this.global : this.project;
    const next = fn(current);
    if (next !== undefined) {
      if (scope === 'global') {
        this.global = next;
      } else {
        this.project = next;
      }
      this.writes.push({ scope, content: next });
    }
  }
}

function createTempRoot(): string {
  const dir = join(tmpdir(), `settings-fs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('SettingsManager branch coverage', () => {
  describe('getSteeringMode and setSteeringMode', () => {
    it('returns default one-at-a-time when not set', () => {
      const mgr = createManager({});
      expect(mgr.getSteeringMode()).toBe('one-at-a-time');
    });

    it('returns value when set to all', () => {
      const mgr = createManager({ steeringMode: 'all' });
      expect(mgr.getSteeringMode()).toBe('all');
    });

    it('setSteeringMode updates global and persists', () => {
      const mgr = createManager();
      mgr.setSteeringMode('all');
      expect(mgr.getSteeringMode()).toBe('all');
    });
  });

  describe('getFollowUpMode and setFollowUpMode', () => {
    it('returns default one-at-a-time when not set', () => {
      const mgr = createManager({});
      expect(mgr.getFollowUpMode()).toBe('one-at-a-time');
    });

    it('returns value when set to all', () => {
      const mgr = createManager({ followUpMode: 'all' });
      expect(mgr.getFollowUpMode()).toBe('all');
    });

    it('setFollowUpMode updates global', () => {
      const mgr = createManager();
      mgr.setFollowUpMode('all');
      expect(mgr.getFollowUpMode()).toBe('all');
    });
  });

  describe('getDefaultProvider and setDefaultProvider', () => {
    it('returns undefined when not set', () => {
      const mgr = createManager({});
      expect(mgr.getDefaultProvider()).toBeUndefined();
    });

    it('returns value when set', () => {
      const mgr = createManager({ defaultProvider: 'openai' });
      expect(mgr.getDefaultProvider()).toBe('openai');
    });

    it('setDefaultProvider marks modified and persists', () => {
      const mgr = createManager();
      mgr.setDefaultProvider('anthropic');
      expect(mgr.getDefaultProvider()).toBe('anthropic');
    });
  });

  describe('getTheme and setTheme', () => {
    it('returns undefined when not set', () => {
      const mgr = createManager({});
      expect(mgr.getTheme()).toBeUndefined();
    });

    it('returns value when set', () => {
      const mgr = createManager({ theme: 'dark' });
      expect(mgr.getTheme()).toBe('dark');
    });

    it('setTheme updates global', () => {
      const mgr = createManager();
      mgr.setTheme('light');
      expect(mgr.getTheme()).toBe('light');
    });
  });

  describe('getDefaultThinkingLevel and setDefaultThinkingLevel', () => {
    it('returns undefined when not set', () => {
      const mgr = createManager({});
      expect(mgr.getDefaultThinkingLevel()).toBeUndefined();
    });

    it('returns value when set to high', () => {
      const mgr = createManager({ defaultThinkingLevel: 'high' });
      expect(mgr.getDefaultThinkingLevel()).toBe('high');
    });

    it('setDefaultThinkingLevel accepts xhigh', () => {
      const mgr = createManager();
      mgr.setDefaultThinkingLevel('xhigh');
      expect(mgr.getDefaultThinkingLevel()).toBe('xhigh');
    });

    it('setDefaultThinkingLevel accepts minimal', () => {
      const mgr = createManager();
      mgr.setDefaultThinkingLevel('minimal');
      expect(mgr.getDefaultThinkingLevel()).toBe('minimal');
    });
  });

  describe('getTransport and setTransport', () => {
    it('returns sse by default', () => {
      const mgr = createManager({});
      expect(mgr.getTransport()).toBe('sse');
    });

    it('returns overridden value', () => {
      const mgr = createManager({ transport: 'websocket' });
      expect(mgr.getTransport()).toBe('websocket');
    });

    it('setTransport updates global', () => {
      const mgr = createManager();
      mgr.setTransport('polling');
      expect(mgr.getTransport()).toBe('polling');
    });
  });

  describe('Compaction settings', () => {
    describe('getCompactionEnabled', () => {
      it('returns true by default', () => {
        const mgr = createManager({});
        expect(mgr.getCompactionEnabled()).toBe(true);
      });

      it('returns false when explicitly disabled', () => {
        const mgr = createManager({ compaction: { enabled: false } });
        expect(mgr.getCompactionEnabled()).toBe(false);
      });

      it('returns true when only other compaction fields set', () => {
        const mgr = createManager({ compaction: { reserveTokens: 100 } });
        expect(mgr.getCompactionEnabled()).toBe(true);
      });
    });

    describe('setCompactionEnabled', () => {
      it('creates compaction object if missing', () => {
        const mgr = createManager({});
        mgr.setCompactionEnabled(false);
        expect(mgr.getCompactionEnabled()).toBe(false);
      });

      it('updates existing compaction.enabled', () => {
        const mgr = createManager({ compaction: { enabled: true, reserveTokens: 100 } });
        mgr.setCompactionEnabled(false);
        expect(mgr.getCompactionEnabled()).toBe(false);
        // other field preserved?
        expect(mgr.getCompactionReserveTokens()).toBe(100);
      });
    });

    describe('getCompactionReserveTokens', () => {
      it('returns default 16384 when not set', () => {
        const mgr = createManager({});
        expect(mgr.getCompactionReserveTokens()).toBe(16384);
      });

      it('returns overridden value', () => {
        const mgr = createManager({ compaction: { reserveTokens: 5000 } });
        expect(mgr.getCompactionReserveTokens()).toBe(5000);
      });
    });

    describe('getCompactionKeepRecentTokens', () => {
      it('returns default 20000 when not set', () => {
        const mgr = createManager({});
        expect(mgr.getCompactionKeepRecentTokens()).toBe(20000);
      });

      it('returns overridden value', () => {
        const mgr = createManager({ compaction: { keepRecentTokens: 10000 } });
        expect(mgr.getCompactionKeepRecentTokens()).toBe(10000);
      });
    });

    describe('getCompactionSettings', () => {
      it('returns aggregated settings with defaults', () => {
        const mgr = createManager({});
        const settings = mgr.getCompactionSettings();
        expect(settings.enabled).toBe(true);
        expect(settings.reserveTokens).toBe(16384);
        expect(settings.keepRecentTokens).toBe(20000);
      });

      it('returns overridden values', () => {
        const mgr = createManager({ compaction: { enabled: false, reserveTokens: 8000, keepRecentTokens: 12000 } });
        const settings = mgr.getCompactionSettings();
        expect(settings.enabled).toBe(false);
        expect(settings.reserveTokens).toBe(8000);
        expect(settings.keepRecentTokens).toBe(12000);
      });
    });
  });

  describe('BranchSummary settings', () => {
    describe('getBranchSummarySettings', () => {
      it('returns defaults when not set', () => {
        const mgr = createManager({});
        const settings = mgr.getBranchSummarySettings();
        expect(settings.reserveTokens).toBe(16384);
        expect(settings.skipPrompt).toBe(false);
      });

      it('returns overridden values', () => {
        const mgr = createManager({ branchSummary: { reserveTokens: 5000, skipPrompt: true } });
        const settings = mgr.getBranchSummarySettings();
        expect(settings.reserveTokens).toBe(5000);
        expect(settings.skipPrompt).toBe(true);
      });
    });
  });

  describe('Retry settings', () => {
    describe('getRetryEnabled', () => {
      it('returns true by default', () => {
        const mgr = createManager({});
        expect(mgr.getRetryEnabled()).toBe(true);
      });

      it('returns false when disabled', () => {
        const mgr = createManager({ retry: { enabled: false } });
        expect(mgr.getRetryEnabled()).toBe(false);
      });
    });

    describe('setRetryEnabled', () => {
      it('creates retry object if missing', () => {
        const mgr = createManager({});
        mgr.setRetryEnabled(false);
        expect(mgr.getRetryEnabled()).toBe(false);
      });

      it('updates existing retry.enabled', () => {
        const mgr = createManager({ retry: { enabled: true, maxRetries: 5 } });
        mgr.setRetryEnabled(false);
        expect(mgr.getRetryEnabled()).toBe(false);
      });
    });

    describe('getRetrySettings', () => {
      it('returns defaults when not set', () => {
        const mgr = createManager({});
        const s = mgr.getRetrySettings();
        expect(s.enabled).toBe(true);
        expect(s.maxRetries).toBe(3);
        expect(s.baseDelayMs).toBe(2000);
        expect(s.maxDelayMs).toBe(60000);
      });

      it('returns overridden values', () => {
        const mgr = createManager({ retry: { enabled: false, maxRetries: 10, baseDelayMs: 1000, maxDelayMs: 30000 } });
        const s = mgr.getRetrySettings();
        expect(s.enabled).toBe(false);
        expect(s.maxRetries).toBe(10);
        expect(s.baseDelayMs).toBe(1000);
        expect(s.maxDelayMs).toBe(30000);
      });
    });
  });

  describe('getHideThinkingBlock and setHideThinkingBlock', () => {
    it('returns false by default', () => {
      const mgr = createManager({});
      expect(mgr.getHideThinkingBlock()).toBe(false);
    });

    it('returns true when set', () => {
      const mgr = createManager({ hideThinkingBlock: true });
      expect(mgr.getHideThinkingBlock()).toBe(true);
    });

    it('setHideThinkingBlock updates global', () => {
      const mgr = createManager();
      mgr.setHideThinkingBlock(true);
      expect(mgr.getHideThinkingBlock()).toBe(true);
    });
  });

  describe('getShellPath and setShellPath', () => {
    it('returns undefined by default', () => {
      const mgr = createManager({});
      expect(mgr.getShellPath()).toBeUndefined();
    });

    it('returns value when set', () => {
      const mgr = createManager({ shellPath: '/bin/bash' });
      expect(mgr.getShellPath()).toBe('/bin/bash');
    });

    it('setShellPath updates global', () => {
      const mgr = createManager();
      mgr.setShellPath('/bin/zsh');
      expect(mgr.getShellPath()).toBe('/bin/zsh');
    });

    it('setShellPath accepts undefined to clear', () => {
      const mgr = createManager({ shellPath: '/bin/bash' });
      mgr.setShellPath(undefined);
      expect(mgr.getShellPath()).toBeUndefined();
    });
  });

  describe('getQuietStartup and setQuietStartup', () => {
    it('returns false by default', () => {
      const mgr = createManager({});
      expect(mgr.getQuietStartup()).toBe(false);
    });

    it('returns true when set', () => {
      const mgr = createManager({ quietStartup: true });
      expect(mgr.getQuietStartup()).toBe(true);
    });

    it('setQuietStartup updates global', () => {
      const mgr = createManager();
      mgr.setQuietStartup(true);
      expect(mgr.getQuietStartup()).toBe(true);
    });
  });

  describe('getShellCommandPrefix and setShellCommandPrefix', () => {
    it('returns undefined by default', () => {
      const mgr = createManager({});
      expect(mgr.getShellCommandPrefix()).toBeUndefined();
    });

    it('returns value when set', () => {
      const mgr = createManager({ shellCommandPrefix: 'eval ' });
      expect(mgr.getShellCommandPrefix()).toBe('eval ');
    });

    it('setShellCommandPrefix updates global', () => {
      const mgr = createManager();
      mgr.setShellCommandPrefix('prefix');
      expect(mgr.getShellCommandPrefix()).toBe('prefix');
    });
  });

  describe('getEnableInstallTelemetry and setEnableInstallTelemetry', () => {
    it('returns true by default', () => {
      const mgr = createManager({});
      expect(mgr.getEnableInstallTelemetry()).toBe(true);
    });

    it('returns false when disabled', () => {
      const mgr = createManager({ enableInstallTelemetry: false });
      expect(mgr.getEnableInstallTelemetry()).toBe(false);
    });

    it('setEnableInstallTelemetry updates global', () => {
      const mgr = createManager();
      mgr.setEnableInstallTelemetry(false);
      expect(mgr.getEnableInstallTelemetry()).toBe(false);
    });
  });

  describe('getPackages and setPackages', () => {
    it('returns empty array by default', () => {
      const mgr = createManager({});
      expect(mgr.getPackages()).toEqual([]);
    });

    it('returns copy of packages array', () => {
      const mgr = createManager({ packages: ['a', 'b'] });
      expect(mgr.getPackages()).toEqual(['a', 'b']);
    });

    it('setPackages updates global', () => {
      const mgr = createManager();
      mgr.setPackages(['x', 'y']);
      expect(mgr.getPackages()).toEqual(['x', 'y']);
    });

    it('setPackages returns a copy (immutable)', () => {
      const mgr = createManager();
      mgr.setPackages(['a']);
      const p = mgr.getPackages();
      p.push('b'); // mutate copy
      expect(mgr.getPackages()).toEqual(['a']); // original unchanged
    });
  });

  describe('getExtensionPaths and setExtensionPaths', () => {
    it('returns empty array by default', () => {
      const mgr = createManager({});
      expect(mgr.getExtensionPaths()).toEqual([]);
    });

    it('setExtensionPaths updates global', () => {
      const mgr = createManager();
      mgr.setExtensionPaths(['/ext1', '/ext2']);
      expect(mgr.getExtensionPaths()).toEqual(['/ext1', '/ext2']);
    });
  });

  describe('getSkillPaths and setSkillPaths', () => {
    it('returns empty array by default', () => {
      const mgr = createManager({});
      expect(mgr.getSkillPaths()).toEqual([]);
    });

    it('setSkillPaths updates global', () => {
      const mgr = createManager();
      mgr.setSkillPaths(['/skill1']);
      expect(mgr.getSkillPaths()).toEqual(['/skill1']);
    });
  });

  describe('getEnableSkillCommands and setEnableSkillCommands', () => {
    it('returns true by default', () => {
      const mgr = createManager({});
      expect(mgr.getEnableSkillCommands()).toBe(true);
    });

    it('returns false when disabled', () => {
      const mgr = createManager({ enableSkillCommands: false });
      expect(mgr.getEnableSkillCommands()).toBe(false);
    });

    it('setEnableSkillCommands updates global', () => {
      const mgr = createManager();
      mgr.setEnableSkillCommands(false);
      expect(mgr.getEnableSkillCommands()).toBe(false);
    });
  });

  describe('Terminal settings', () => {
    describe('getShowImages', () => {
      it('returns true by default', () => {
        const mgr = createManager({});
        expect(mgr.getShowImages()).toBe(true);
      });

      it('returns false when disabled', () => {
        const mgr = createManager({ terminal: { showImages: false } });
        expect(mgr.getShowImages()).toBe(false);
      });
    });

    describe('setShowImages', () => {
      it('creates terminal object if missing', () => {
        const mgr = createManager({});
        mgr.setShowImages(false);
        expect(mgr.getShowImages()).toBe(false);
      });

      it('updates existing terminal.showImages', () => {
        const mgr = createManager({ terminal: { showImages: true, imageWidthCells: 80 } });
        mgr.setShowImages(false);
        expect(mgr.getShowImages()).toBe(false);
        expect(mgr.getImageWidthCells()).toBe(80);
      });
    });

    describe('getImageWidthCells', () => {
      it('returns default 60 when not set', () => {
        const mgr = createManager({});
        expect(mgr.getImageWidthCells()).toBe(60);
      });

      it('returns clamped value when set', () => {
        const mgr = createManager({ terminal: { imageWidthCells: 100 } });
        expect(mgr.getImageWidthCells()).toBe(100);
      });



      it('floor decimal values', () => {
        const mgr = createManager({ terminal: { imageWidthCells: 10.7 } });
        expect(mgr.getImageWidthCells()).toBe(10);
      });
    });

    describe('setImageWidthCells', () => {
      it('creates terminal object if missing', () => {
        const mgr = createManager({});
        mgr.setImageWidthCells(80);
        expect(mgr.getImageWidthCells()).toBe(80);
      });

      it('clamps to minimum 1', () => {
        const mgr = createManager({});
        mgr.setImageWidthCells(0);
        expect(mgr.getImageWidthCells()).toBe(1);
      });

      it('floors decimal values', () => {
        const mgr = createManager({});
        mgr.setImageWidthCells(12.9);
        expect(mgr.getImageWidthCells()).toBe(12);
      });
    });
  });

  describe('getEnabledModels and setEnabledModels', () => {
    it('returns undefined when not set', () => {
      const mgr = createManager({});
      expect(mgr.getEnabledModels()).toBeUndefined();
    });

    it('returns array when set', () => {
      const mgr = createManager({ enabledModels: ['gpt-4', 'claude-3'] });
      expect(mgr.getEnabledModels()).toEqual(['gpt-4', 'claude-3']);
    });

    it('setEnabledModels updates global and returns copy', () => {
      const mgr = createManager();
      mgr.setEnabledModels(['model1']);
      expect(mgr.getEnabledModels()).toEqual(['model1']);
    });
  });

  describe('getDoubleEscapeAction and setDoubleEscapeAction', () => {
    it('returns tree by default', () => {
      const mgr = createManager({});
      expect(mgr.getDoubleEscapeAction()).toBe('tree');
    });

    it('returns fork when set', () => {
      const mgr = createManager({ doubleEscapeAction: 'fork' });
      expect(mgr.getDoubleEscapeAction()).toBe('fork');
    });

    it('setDoubleEscapeAction updates global', () => {
      const mgr = createManager();
      mgr.setDoubleEscapeAction('none');
      expect(mgr.getDoubleEscapeAction()).toBe('none');
    });
  });

  describe('getCodeBlockIndent', () => {
    it('returns two spaces by default', () => {
      const mgr = createManager({});
      expect(mgr.getCodeBlockIndent()).toBe('  ');
    });

    it('returns overridden value', () => {
      const mgr = createManager({ markdown: { codeBlockIndent: '\t' } });
      expect(mgr.getCodeBlockIndent()).toBe('\t');
    });
  });

  describe('Session directory handling', () => {
    it('getSessionDir returns undefined when not set', () => {
      const mgr = createManager({});
      expect(mgr.getSessionDir()).toBeUndefined();
    });

    it('getSessionDir expands ~ to homedir', () => {
      const mgr = createManager({ sessionDir: '~' });
      const result = mgr.getSessionDir();
      expect(result).not.toBe('~');
      expect(result).toContain('/'); // contains path separator
    });

    it('getSessionDir expands ~/path', () => {
      const mgr = createManager({ sessionDir: '~/sessions' });
      const result = mgr.getSessionDir();
      expect(result).not.toBe('~/sessions');
      expect(result.endsWith('/sessions')).toBe(true);
    });

    it('getSessionDir returns absolute path as-is', () => {
      const mgr = createManager({ sessionDir: '/absolute/path' });
      expect(mgr.getSessionDir()).toBe('/absolute/path');
    });
  });

  describe('Advanced nested settings access', () => {
    it('getSessionDir handles ~ correctly', () => {
      const mgr = createManager({ sessionDir: '~/test' });
      const dir = mgr.getSessionDir();
      expect(dir).not.toBe('~/test');
    });
  });

  describe('Session directory handling (extra)', () => {
    it('getSessionDir returns the raw value when it is an empty string', () => {
      const mgr = createManager({ sessionDir: '' });
      expect(mgr.getSessionDir()).toBe('');
    });
  });

  // ==========================================================================
  // Scope merging / load error handling
  // ==========================================================================

  describe('SettingsManager - scope merging', () => {
    it('deep-merges nested objects coming from global and project scopes', () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ compaction: { reserveTokens: 4000, keepRecentTokens: 999 } });
      storage.project = JSON.stringify({ compaction: { enabled: false } });
      const mgr = SettingsManager.fromStorage(storage);
      expect(mgr.getCompactionEnabled()).toBe(false);
      expect(mgr.getCompactionReserveTokens()).toBe(4000);
      expect(mgr.getCompactionKeepRecentTokens()).toBe(999);
    });

    it('replaces (not merges) arrays when project overrides global', () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ packages: ['a', 'b'] });
      storage.project = JSON.stringify({ packages: ['c'] });
      const mgr = SettingsManager.fromStorage(storage);
      expect(mgr.getPackages()).toEqual(['c']);
    });

    it('lets a null project value replace a global object', () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ compaction: { reserveTokens: 10 } });
      storage.project = JSON.stringify({ compaction: null });
      const mgr = SettingsManager.fromStorage(storage);
      expect(mgr.getCompactionReserveTokens()).toBe(16384);
    });

    it('applyOverrides ignores undefined values', () => {
      const mgr = createManager({ theme: 'dark' });
      mgr.applyOverrides({ theme: undefined });
      expect(mgr.getTheme()).toBe('dark');
    });

    it('applyOverrides deep-merges nested objects onto current settings', () => {
      const mgr = createManager({ compaction: { reserveTokens: 4000 } });
      mgr.applyOverrides({ compaction: { enabled: false } } as any);
      expect(mgr.getCompactionReserveTokens()).toBe(4000);
      expect(mgr.getCompactionEnabled()).toBe(false);
    });
  });

  describe('SettingsManager - load failures', () => {
    it('returns empty settings when stored content is an empty string', () => {
      const storage = new InMemoryStorage();
      storage.global = '';
      const mgr = SettingsManager.fromStorage(storage);
      expect(mgr.getGlobalSettings()).toEqual({});
    });

    it('falls back to defaults when stored settings fail validation', () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ defaultProvider: 123 });
      const mgr = SettingsManager.fromStorage(storage);
      expect(mgr.getDefaultProvider()).toBeUndefined();
      expect(mgr.getGlobalSettings()).toEqual({});
    });

    it('collects storage errors and drains them only once', () => {
      const storage = new InMemoryStorage();
      storage.throwOnScope = 'global';
      storage.throwValue = new Error('disk on fire');
      const mgr = SettingsManager.fromStorage(storage);
      const errors = mgr.drainErrors();
      expect(errors).toHaveLength(1);
      expect(errors[0].scope).toBe('global');
      expect(errors[0].error.message).toContain('disk on fire');
      expect(mgr.drainErrors()).toEqual([]);
    });

    it('reload() picks up external changes and keeps modified tracking empty', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ theme: 'dark' });
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setTheme('light');
      await mgr.flush();
      storage.global = JSON.stringify({ theme: 'solarized' });
      await mgr.reload();
      expect(mgr.getTheme()).toBe('solarized');
    });

    it('reload() normalizes non-Error failures into Error objects', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ theme: 'dark' });
      const mgr = SettingsManager.fromStorage(storage);
      storage.throwOnScope = 'global';
      storage.throwValue = 'plain string failure';
      await mgr.reload();
      const errors = mgr.drainErrors();
      expect(errors).toHaveLength(1);
      expect(errors[0].scope).toBe('global');
      expect(errors[0].error).toBeInstanceOf(Error);
      expect(errors[0].error.message).toBe('plain string failure');
    });

    it('reload() records project scope errors and keeps the last good project settings', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ theme: 'dark' });
      storage.project = JSON.stringify({ theme: 'dim' });
      const mgr = SettingsManager.fromStorage(storage);
      storage.throwOnScope = 'project';
      storage.throwValue = new Error('project file vanished');
      await mgr.reload();
      const errors = mgr.drainErrors();
      expect(errors.map(e => e.scope)).toEqual(['project']);
      expect(mgr.getTheme()).toBe('dim');
    });

    it('does not persist anything when global settings failed to load', async () => {
      const storage = new InMemoryStorage();
      storage.throwOnScope = 'global';
      storage.throwValue = new Error('disk on fire');
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setTheme('light');
      await mgr.flush();
      expect(storage.writes).toHaveLength(0);
      expect(mgr.getTheme()).toBe('light');
    });

    it('records write failures through the flush queue', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      storage.throwOnScope = 'global';
      storage.throwValue = new Error('write failed');
      mgr.setTheme('dark');
      await mgr.flush();
      const errors = mgr.drainErrors();
      expect(errors).toHaveLength(1);
      expect(errors[0].scope).toBe('global');
      expect(errors[0].error.message).toContain('write failed');
    });
  });

  describe('SettingsManager - persistence details', () => {
    it('persists only the modified nested key and keeps on-disk siblings', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ compaction: { reserveTokens: 9000, keepRecentTokens: 100 } });
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setCompactionEnabled(false);
      await mgr.flush();
      const persisted = JSON.parse(storage.global!);
      expect(persisted.compaction).toEqual({ reserveTokens: 9000, keepRecentTokens: 100, enabled: false });
    });

    it('replaces non-nested fields wholesale instead of merging them', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ packages: ['a', 'b'] });
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setPackages(['c']);
      await mgr.flush();
      const persisted = JSON.parse(storage.global!);
      expect(persisted.packages).toEqual(['c']);
    });

    it('migrates legacy queueMode while persisting', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ queueMode: 'all' });
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setDefaultProvider('openai');
      await mgr.flush();
      const persisted = JSON.parse(storage.global!);
      expect(persisted.steeringMode).toBe('all');
      expect(persisted.queueMode).toBeUndefined();
      expect(persisted.defaultProvider).toBe('openai');
    });

    it('migrates legacy websockets=true to transport websocket while persisting', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ websockets: true });
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setDefaultModel('gpt-4o');
      await mgr.flush();
      const persisted = JSON.parse(storage.global!);
      expect(persisted.transport).toBe('websocket');
      expect(persisted.websockets).toBeUndefined();
    });

    it('migrates legacy websockets=false to transport sse while persisting', async () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ websockets: false });
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setDefaultModel('gpt-4o');
      await mgr.flush();
      const persisted = JSON.parse(storage.global!);
      expect(persisted.transport).toBe('sse');
    });

    it('writes nothing to storage when the settings are unchanged', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setToolDisabled('bash', true);
      mgr.setToolDisabled('bash', true); // second call returns early: already disabled
      await mgr.flush();
      expect(storage.writes).toHaveLength(1);
    });

    it('persists project-scope modifications separately from global scope', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      (mgr as any).markProjectModified('theme');
      (mgr as any).saveProjectSettings({ theme: 'project-theme' });
      await mgr.flush();
      expect(mgr.getTheme()).toBe('project-theme');
      expect(JSON.parse(storage.project!).theme).toBe('project-theme');
      expect(storage.writes.filter(w => w.scope === 'global')).toHaveLength(0);
    });

    it('merges project-scope nested modifications with on-disk values', async () => {
      const storage = new InMemoryStorage();
      storage.project = JSON.stringify({ terminal: { showImages: true, imageWidthCells: 40 } });
      const mgr = SettingsManager.fromStorage(storage);
      (mgr as any).markProjectModified('terminal', 'imageWidthCells');
      (mgr as any).saveProjectSettings({ terminal: { showImages: false, imageWidthCells: 20 } });
      await mgr.flush();
      const persisted = JSON.parse(storage.project!);
      expect(persisted.terminal).toEqual({ showImages: true, imageWidthCells: 20 });
    });

    it('skips project persistence when project settings failed to load', async () => {
      const storage = new InMemoryStorage();
      storage.throwOnScope = 'project';
      const mgr = SettingsManager.fromStorage(storage);
      // The constructor already drained the load error; a failed project save
      // must not add a second one.
      expect(mgr.drainErrors().map(e => e.scope)).toEqual(['project']);
      (mgr as any).markProjectModified('theme');
      (mgr as any).saveProjectSettings({ theme: 'x' });
      await mgr.flush();
      expect(storage.writes.filter(w => w.scope === 'project')).toHaveLength(0);
      expect(mgr.drainErrors()).toEqual([]);
    });
  });

  describe('SettingsManager - change listeners', () => {
    it('notifies listeners with the scope and modified fields', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      const calls: Array<{ scope: string; fields: string[] }> = [];
      const unsubscribe = mgr.onChange((scope, fields) => calls.push({ scope, fields: [...fields] }));
      mgr.setTheme('dark');
      await mgr.flush();
      expect(calls).toHaveLength(1);
      expect(calls[0].scope).toBe('global');
      expect(calls[0].fields).toEqual(['theme']);
      unsubscribe();
    });

    it('stops notifying after the listener is removed', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      const calls: string[] = [];
      const unsubscribe = mgr.onChange((_scope, fields) => calls.push(String([...fields][0])));
      mgr.setTheme('dark');
      await mgr.flush();
      unsubscribe();
      mgr.setTheme('light');
      await mgr.flush();
      expect(calls).toEqual(['theme']);
    });

    it('keeps persisting when a listener throws', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      mgr.onChange(() => { throw new Error('listener boom'); });
      mgr.setTheme('dark');
      await mgr.flush();
      expect(JSON.parse(storage.global!).theme).toBe('dark');
    });

    it('notifies for every modified field of a compound setter', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      const calls: string[][] = [];
      mgr.onChange((_scope, fields) => calls.push([...fields].sort()));
      mgr.setDefaultModelAndProvider('gpt-4o', 'openai');
      await mgr.flush();
      expect(calls).toEqual([['defaultModel', 'defaultProvider']]);
    });
  });

  // ==========================================================================
  // File-backed storage (locks, mkdir, stale locks)
  // ==========================================================================

  describe('SettingsManager - file storage', () => {
    let root: string;
    let cwd: string;
    let agentDir: string;

    beforeEach(() => {
      root = createTempRoot();
      cwd = join(root, 'project');
      agentDir = join(root, 'agent');
      mkdirSync(cwd, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    function settingsPath(): string {
      return join(agentDir, 'settings.json');
    }

    it('create() writes settings.json under the agent dir and releases the lock', async () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      mgr.setDefaultProvider('anthropic');
      await mgr.flush();
      expect(existsSync(settingsPath())).toBe(true);
      expect(JSON.parse(readFileSync(settingsPath(), 'utf8')).defaultProvider).toBe('anthropic');
      expect(existsSync(`${settingsPath()}.lock`)).toBe(false);
    });

    it('merges consecutive writes into the same file', async () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      mgr.setDefaultProvider('openai');
      await mgr.flush();
      mgr.setDefaultModel('gpt-4o');
      await mgr.flush();
      const persisted = JSON.parse(readFileSync(settingsPath(), 'utf8'));
      expect(persisted.defaultProvider).toBe('openai');
      expect(persisted.defaultModel).toBe('gpt-4o');
    });

    it('creates the agent dir when it does not exist and writes settings', async () => {
      // Đã sửa: withLock mkdir trước khi tạo lock file ⇒ write đầu tiên thành
      // công thay vì fail "Failed to acquire lock".
      const freshAgentDir = join(root, 'fresh', 'agent');
      const mgr = SettingsManager.create(cwd, freshAgentDir);
      mgr.setTheme('dark');
      await mgr.flush();
      const errors = mgr.drainErrors();
      expect(errors.some(e => e.error.message.includes('Failed to acquire lock for settings'))).toBe(false);
      expect(existsSync(join(freshAgentDir, 'settings.json'))).toBe(true);
    });

    it('creates the project .pi dir when it does not exist and writes settings', async () => {
      // Đã sửa: dir được tạo trước lock ⇒ không còn lỗi lock ở write đầu tiên.
      const mgr = SettingsManager.create(cwd, agentDir);
      (mgr as any).markProjectModified('theme');
      (mgr as any).saveProjectSettings({ theme: 'project-theme' });
      await mgr.flush();
      const errors = mgr.drainErrors();
      expect(errors.some(e => e.error.message.includes('Failed to acquire lock for settings'))).toBe(false);
      expect(existsSync(join(cwd, '.pi', 'settings.json'))).toBe(true);
    });

    it('still writes project settings once the .pi directory exists', async () => {
      mkdirSync(join(cwd, '.pi'), { recursive: true });
      const mgr = SettingsManager.create(cwd, agentDir);
      (mgr as any).markProjectModified('theme');
      (mgr as any).saveProjectSettings({ theme: 'project-theme' });
      await mgr.flush();
      const projectPath = join(cwd, '.pi', 'settings.json');
      expect(JSON.parse(readFileSync(projectPath, 'utf8')).theme).toBe('project-theme');
      expect(mgr.drainErrors()).toEqual([]);
    });

    it('steals a stale lock file that contains no PID', async () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      writeFileSync(`${settingsPath()}.lock`, '');
      mgr.setDefaultProvider('openai');
      await mgr.flush();
      expect(JSON.parse(readFileSync(settingsPath(), 'utf8')).defaultProvider).toBe('openai');
      expect(existsSync(`${settingsPath()}.lock`)).toBe(false);
    });

    it('steals a stale lock file whose content is not a PID', async () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      writeFileSync(`${settingsPath()}.lock`, 'not-a-pid\n');
      mgr.setDefaultProvider('openai');
      await mgr.flush();
      expect(JSON.parse(readFileSync(settingsPath(), 'utf8')).defaultProvider).toBe('openai');
      expect(existsSync(`${settingsPath()}.lock`)).toBe(false);
    });

    it('steals a lock file left behind by a dead process', async () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      // 2147483647 is above pid_max on this machine, so process.kill always ESRCH.
      writeFileSync(`${settingsPath()}.lock`, '2147483647\n');
      mgr.setDefaultProvider('openai');
      await mgr.flush();
      expect(JSON.parse(readFileSync(settingsPath(), 'utf8')).defaultProvider).toBe('openai');
      expect(existsSync(`${settingsPath()}.lock`)).toBe(false);
    });

    it('reports a lock error when a live process owns the lock file', async () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      writeFileSync(`${settingsPath()}.lock`, `${process.pid}\n`);
      mgr.setTheme('dark');
      await mgr.flush();
      const errors = mgr.drainErrors();
      expect(errors.some(e => e.error.message.includes('Failed to acquire lock for settings'))).toBe(true);
    });

    it('does not steal (nor remove) a lock file owned by a live process', async () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      writeFileSync(`${settingsPath()}.lock`, `${process.pid}\n`);
      mgr.setTheme('dark');
      await mgr.flush();
      expect(existsSync(`${settingsPath()}.lock`)).toBe(true);
      expect(existsSync(settingsPath())).toBe(false);
    });
  });

  // ==========================================================================
  // Remaining getters / setters
  // ==========================================================================

  describe('SettingsManager - remaining getters and setters', () => {
    it('getHttpIdleTimeoutMs returns the fixed 30s timeout', () => {
      expect(createManager({}).getHttpIdleTimeoutMs()).toBe(30000);
    });

    it('getTreeFilterMode always reports none', () => {
      expect(createManager({}).getTreeFilterMode()).toBe('none');
    });

    it('getGlobalSettings and getProjectSettings return clones', () => {
      const storage = new InMemoryStorage();
      storage.global = JSON.stringify({ theme: 'dark' });
      const mgr = SettingsManager.fromStorage(storage);
      const global = mgr.getGlobalSettings();
      global.theme = 'mutated';
      expect(mgr.getTheme()).toBe('dark');
      expect(mgr.getProjectSettings()).toEqual({});
    });

    it('lastChangelogVersion round-trips', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      expect(mgr.getLastChangelogVersion()).toBeUndefined();
      mgr.setLastChangelogVersion('1.2.3');
      await mgr.flush();
      expect(mgr.getLastChangelogVersion()).toBe('1.2.3');
      expect(JSON.parse(storage.global!).lastChangelogVersion).toBe('1.2.3');
    });

    it('defaultModel round-trips', () => {
      const mgr = createManager();
      expect(mgr.getDefaultModel()).toBeUndefined();
      mgr.setDefaultModel('claude-3-5-sonnet');
      expect(mgr.getDefaultModel()).toBe('claude-3-5-sonnet');
    });

    it('setDefaultModelAndProvider persists both fields', async () => {
      const storage = new InMemoryStorage();
      const mgr = SettingsManager.fromStorage(storage);
      mgr.setDefaultModelAndProvider('gpt-4o', 'openai');
      await mgr.flush();
      const persisted = JSON.parse(storage.global!);
      expect(persisted).toEqual({ defaultModel: 'gpt-4o', defaultProvider: 'openai' });
      expect(mgr.getDefaultModel()).toBe('gpt-4o');
      expect(mgr.getDefaultProvider()).toBe('openai');
    });

    it('getDisabledTools returns a copy of the stored array', () => {
      // Đã sửa: trả bản sao như getPackages()/getSkillPaths() — mutate kết quả
      // không được mutate state của settings.
      const mgr = createManager({ disabledTools: ['bash'] });
      const tools = mgr.getDisabledTools();
      tools.push('edit');
      expect(mgr.getDisabledTools()).toEqual(['bash']);
    });

    it('setToolDisabled adds, ignores duplicates, removes and clears unknown names', () => {
      const mgr = createManager({ disabledTools: ['bash'] });
      mgr.setToolDisabled('bash', true);
      expect(mgr.getDisabledTools()).toEqual(['bash']);
      mgr.setToolDisabled('edit', true);
      expect(mgr.getDisabledTools()).toEqual(['bash', 'edit']);
      mgr.setToolDisabled('bash', false);
      expect(mgr.getDisabledTools()).toEqual(['edit']);
      mgr.setToolDisabled('not-present', false);
      expect(mgr.getDisabledTools()).toEqual(['edit']);
    });

    it('promptGuidelines default is empty and round-trips', () => {
      const mgr = createManager();
      expect(mgr.getPromptGuidelines()).toEqual([]);
      mgr.setPromptGuidelines(['be terse']);
      expect(mgr.getPromptGuidelines()).toEqual(['be terse']);
    });

    it('getWarnings returns a copy of disabledWarnings', () => {
      const mgr = createManager({ disabledWarnings: ['w1'] });
      const warnings = mgr.getWarnings();
      warnings.push('w2');
      expect(mgr.getWarnings()).toEqual(['w1']);
    });

    it('getWarnings defaults to an empty array', () => {
      expect(createManager({}).getWarnings()).toEqual([]);
    });

    it('compaction summarize defaults to true and round-trips', () => {
      const mgr = createManager();
      expect(mgr.getCompactionSummarize()).toBe(true);
      mgr.setCompactionSummarize(false);
      expect(mgr.getCompactionSummarize()).toBe(false);
    });

    it('getCompactionSummarize honours a stored false value', () => {
      expect(createManager({ compaction: { summarize: false } }).getCompactionSummarize()).toBe(false);
    });

    it('getCompactionSettings exposes summarize and summaryModelId', () => {
      const mgr = createManager({ compaction: { summarize: false, summaryModelId: 'small-model' } });
      const settings = mgr.getCompactionSettings();
      expect(settings.summarize).toBe(false);
      expect(settings.summaryModelId).toBe('small-model');
    });

    it('getShowHardwareCursor defaults to false and round-trips', () => {
      const mgr = createManager();
      expect(mgr.getShowHardwareCursor()).toBe(false);
      mgr.setShowHardwareCursor(true);
      expect(mgr.getShowHardwareCursor()).toBe(true);
    });

    it('getClearOnShrink defaults to true and round-trips', () => {
      const mgr = createManager();
      expect(mgr.getClearOnShrink()).toBe(true);
      mgr.setClearOnShrink(false);
      expect(mgr.getClearOnShrink()).toBe(false);
    });

    it('getShowTerminalProgress defaults to false and round-trips', () => {
      const mgr = createManager();
      expect(mgr.getShowTerminalProgress()).toBe(false);
      mgr.setShowTerminalProgress(true);
      expect(mgr.getShowTerminalProgress()).toBe(true);
      expect(createManager({ terminal: { showTerminalProgress: true } }).getShowTerminalProgress()).toBe(true);
    });

    it('getEditorPaddingX defaults to 1 and round-trips', () => {
      const mgr = createManager();
      expect(mgr.getEditorPaddingX()).toBe(1);
      mgr.setEditorPaddingX(4);
      expect(mgr.getEditorPaddingX()).toBe(4);
    });

    it('getAutocompleteMaxVisible defaults to 10 and round-trips', () => {
      const mgr = createManager();
      expect(mgr.getAutocompleteMaxVisible()).toBe(10);
      mgr.setAutocompleteMaxVisible(25);
      expect(mgr.getAutocompleteMaxVisible()).toBe(25);
    });

    it('autocomplete provider and source round-trip including undefined', () => {
      const mgr = createManager({ autocompleteProvider: 'prov', autocompleteSource: 'src' });
      expect(mgr.getAutocompleteProvider()).toBe('prov');
      expect(mgr.getAutocompleteSource()).toBe('src');
      mgr.setAutocompleteProvider(undefined);
      mgr.setAutocompleteSource(undefined);
      expect(mgr.getAutocompleteProvider()).toBeUndefined();
      expect(mgr.getAutocompleteSource()).toBeUndefined();
    });

    it('getThinkingBudgets is undefined by default and returned when set', () => {
      expect(createManager({}).getThinkingBudgets()).toBeUndefined();
      const budgets = { minimal: 100, low: 500, medium: 2000, high: 8000 };
      expect(createManager({ thinkingBudgets: budgets }).getThinkingBudgets()).toEqual(budgets);
    });

    it('getImageWidthCells falls back to 60 for non-finite values', () => {
      expect(createManager({ terminal: { imageWidthCells: Number.POSITIVE_INFINITY } }).getImageWidthCells()).toBe(60);
      expect(createManager({ terminal: { imageWidthCells: Number.NaN } }).getImageWidthCells()).toBe(60);
      expect(createManager({ terminal: { imageWidthCells: 'wide' as any } }).getImageWidthCells()).toBe(60);
    });

    it('rejects a non-positive imageWidthCells when loading settings', () => {
      // settings-validator rejects imageWidthCells <= 0, so the stored value is
      // dropped and the getter falls back to the 60-cell default.
      expect(createManager({ terminal: { imageWidthCells: -25 } }).getImageWidthCells()).toBe(60);
      expect(createManager({ terminal: { imageWidthCells: 0 } }).getImageWidthCells()).toBe(60);
    });

    it('array getters return copies of the stored arrays', () => {
      const mgr = createManager({ packages: ['a'], extensions: ['/e1'], skills: ['/s1'], enabledModels: ['m1'] });
      mgr.getPackages().push('b');
      mgr.getExtensionPaths().push('/e2');
      mgr.getSkillPaths().push('/s2');
      expect(mgr.getPackages()).toEqual(['a']);
      expect(mgr.getExtensionPaths()).toEqual(['/e1']);
      expect(mgr.getSkillPaths()).toEqual(['/s1']);
      expect(mgr.getEnabledModels()).toEqual(['m1']);
    });

    it('setEnabledModels(undefined) clears the stored list', () => {
      const mgr = createManager({ enabledModels: ['m1'] });
      mgr.setEnabledModels(undefined);
      expect(mgr.getEnabledModels()).toBeUndefined();
    });

    it('setShellCommandPrefix(undefined) clears the stored prefix', () => {
      const mgr = createManager({ shellCommandPrefix: 'eval ' });
      mgr.setShellCommandPrefix(undefined);
      expect(mgr.getShellCommandPrefix()).toBeUndefined();
    });
  });

  // ==========================================================================
  // Project trust store integration
  // ==========================================================================

  describe('SettingsManager - project trust', () => {
    let root: string;
    let cwd: string;
    let agentDir: string;

    beforeEach(() => {
      root = createTempRoot();
      cwd = join(root, 'project');
      agentDir = join(root, 'agent');
      mkdirSync(cwd, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it('defaults to false without a trust store', () => {
      expect(createManager({}).isProjectTrusted()).toBe(false);
    });

    it('honours the projectTrusted setting when no trust store exists', () => {
      expect(createManager({ projectTrusted: true }).isProjectTrusted()).toBe(true);
    });

    it('delegates to the trust store and persists the decision', () => {
      const mgr = SettingsManager.create(cwd, agentDir);
      expect(mgr.isProjectTrusted()).toBe(false);
      mgr.setProjectTrusted(true);
      expect(mgr.isProjectTrusted()).toBe(true);
      expect(existsSync(join(agentDir, 'trust.json'))).toBe(true);
      const stored = JSON.parse(readFileSync(join(agentDir, 'trust.json'), 'utf8'));
      expect(stored[cwd]).toBe(true);
    });

    it('a stored trust decision wins over the settings flag', () => {
      writeFileSync(join(agentDir, 'trust.json'), JSON.stringify({ [cwd]: false }));
      const mgr = SettingsManager.create(cwd, agentDir);
      (mgr as any).globalSettings.projectTrusted = true;
      expect(mgr.isProjectTrusted()).toBe(false);
    });
  });
});
