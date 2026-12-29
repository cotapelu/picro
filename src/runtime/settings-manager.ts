// SPDX-License-Identifier: Apache-2.0
/**
 * Settings Manager - Quản lý settings với file locking
 * 
 * Học từ legacy mà KHÔNG copy code:
 * - Global vs Project scope
 * - File locking với proper-lockfile
 * - Deep merge settings
 * - Async flush queue
 */
/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, no-magic-numbers, @typescript-eslint/no-explicit-any */

import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { validateOrThrow } from "../runtime/settings-validator.js";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { ProjectTrustStore } from "./trust-manager.js";

// Named constants replacing magic numbers
const LOCK_RETRY_DELAY_MS = 50;
const DEFAULT_COMPACTION_RESERVE_TOKENS = 16384;
const DEFAULT_COMPACTION_KEEP_RECENT_TOKENS = 20000;
const DEFAULT_CONTEXT_WINDOW = 128000;
const COMPACTION_RESERVE_RATIO = 0.125;
const COMPACTION_KEEP_RECENT_RATIO = 0.15;
const DEFAULT_BRANCH_SUMMARY_RESERVE_TOKENS = 16384;
const DEFAULT_RETRY_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 2000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60000;
const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 30000;

// ============================================================================
// Types
// ============================================================================

export interface CompactionSettings {
  enabled?: boolean;
  reserveTokens?: number;
  keepRecentTokens?: number;
  summarize?: boolean;
  summaryModelId?: string;
}

export interface BranchSummarySettings {
  reserveTokens?: number;
  skipPrompt?: boolean;
}

export interface RetrySettings {
  enabled?: boolean;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface TerminalSettings {
  showImages?: boolean;
  imageWidthCells?: number;
  clearOnShrink?: boolean;
  showTerminalProgress?: boolean;
}

export interface ImageSettings {
  autoResize?: boolean;
  blockImages?: boolean;
}

export interface ThinkingBudgetsSettings {
  minimal?: number;
  low?: number;
  medium?: number;
  high?: number;
}

export interface MarkdownSettings {
  codeBlockIndent?: string;
}

export type PackageSource = string | {
  source: string;
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
};

export interface Settings {
  lastChangelogVersion?: string;
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  transport?: "sse" | "websocket" | "polling";
  steeringMode?: "all" | "one-at-a-time";
  followUpMode?: "all" | "one-at-a-time";
  disabledTools?: string[];
  theme?: string;
  compaction?: CompactionSettings;
  branchSummary?: BranchSummarySettings;
  retry?: RetrySettings;
  hideThinkingBlock?: boolean;
  shellPath?: string;
  quietStartup?: boolean;
  shellCommandPrefix?: string;
  npmCommand?: string[];
  collapseChangelog?: boolean;
  enableInstallTelemetry?: boolean;
  packages?: PackageSource[];
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
  enableSkillCommands?: boolean;
  terminal?: TerminalSettings;
  images?: ImageSettings;
  enabledModels?: string[];
  doubleEscapeAction?: "fork" | "tree" | "none";
  treeFilterMode?: "default" | "no-tools" | "user-only" | "labeled-only" | "all";
  thinkingBudgets?: ThinkingBudgetsSettings;
  editorPaddingX?: number;
  autocompleteMaxVisible?: number;
  showHardwareCursor?: boolean;
  autocompleteProvider?: string;
  autocompleteSource?: string;
  markdown?: MarkdownSettings;
  sessionDir?: string;
  projectTrusted?: boolean;
  /** Additional guidelines to add to system prompt */
  promptGuidelines?: string[];
  /** Identifiers of warnings the user dismissed; getWarnings() reports these. */
  disabledWarnings?: string[];
}

export type SettingsScope = "global" | "project";

// ============================================================================
// Deep Merge
// ============================================================================

function deepMergeSettings(base: Settings, overrides: Settings): Settings {
  const result: Settings = { ...base };

  for (const key of Object.keys(overrides) as (keyof Settings)[]) {
    const overrideValue = overrides[key];
    const baseValue = base[key];

    if (overrideValue === undefined) {
      continue;
    }

    if (
      typeof overrideValue === "object" &&
      overrideValue !== null &&
      !Array.isArray(overrideValue) &&
      typeof baseValue === "object" &&
      baseValue !== null &&
      !Array.isArray(baseValue)
    ) {
      (result as Record<string, unknown>)[key] = { ...baseValue, ...overrideValue };
    } else {
      (result as Record<string, unknown>)[key] = overrideValue;
    }
  }

  return result;
}

// ============================================================================
// Storage Backend
// ============================================================================

export interface SettingsStorage {
  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void;
}

export interface SettingsError {
  scope: SettingsScope;
  error: Error;
}

class FileSettingsStorage implements SettingsStorage {
  private globalSettingsPath: string;
  private projectSettingsPath: string;

  constructor(cwd: string, agentDir: string) {
    this.globalSettingsPath = join(agentDir, "settings.json");
    this.projectSettingsPath = join(cwd, ".pi", "settings.json");
  }

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const path = scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;
    const lockPath = path + ".lock";
    const dir = dirname(path);

    // Phải tạo dir TRƯỚC khi tạo lock file: openSync(lockPath, "wx") fail với
    // ENOENT (không phải EEXIST) khi dir chưa tồn tại ⇒ mọi write đầu tiên
    // (agent dir / cwd/.pi chưa có) đều fail "Failed to acquire lock".
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      // Để read/write phía dưới báo lỗi thật nếu dir không tạo được.
    }

    const acquireLock = (): number | undefined => {
      try {
        const fd = openSync(lockPath, "wx");
        // Write PID
        try { writeFileSync(lockPath, `${process.pid}\n`); } catch {}
        return fd;
      } catch (err: any) {
        if (err.code === "EEXIST") {
          // Check for stale lock
          try {
            const pidStr = readFileSync(lockPath, "utf8").trim();
            const pid = parseInt(pidStr, 10);
            // A lock file that exists but holds no PID (crash between creating the
            // file and writing the PID) can never be recognised as stale below and
            // would block every settings write forever.
            if (pidStr.length === 0 || isNaN(pid)) {
              unlinkSync(lockPath);
              return acquireLock();
            }
            try {
              process.kill(pid, 0); // test if process exists
            } catch (killErr: any) {
              // Only ESRCH means "no such process". EPERM means the lock belongs
              // to another user and is still live, so it must not be stolen.
              if (killErr?.code === "ESRCH") {
                unlinkSync(lockPath);
                return acquireLock();
              }
            }
          } catch {
            // ignore read errors
          }
        }
        return undefined;
      }
    };

    const maxRetries = 5;
    let lockFd: number | undefined;
    for (let i = 0; i < maxRetries; i++) {
      lockFd = acquireLock();
      if (lockFd !== undefined) break;
      // Retry after delay — sync sleep without busy-wait (blocks thread, no CPU spin)
      const delay = LOCK_RETRY_DELAY_MS * (i + 1);
      const sab = new SharedArrayBuffer(4);
      const ia = new Int32Array(sab);
      Atomics.wait(ia, 0, 0, delay);
    }
    if (lockFd === undefined) {
      throw new Error(`Failed to acquire lock for settings: ${path}`);
    }

    try {
      const fileExists = existsSync(path);
      const current = fileExists ? readFileSync(path, "utf-8") : undefined;
      const next = fn(current);
      if (next !== undefined) {
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true });
        }
        writeFileSync(path, next, "utf-8");
      }
    } finally {
      closeSync(lockFd);
      if (existsSync(lockPath)) {
        try { unlinkSync(lockPath); } catch {}
      }
    }
  }
}

class InMemorySettingsStorage implements SettingsStorage {
  private global: string | undefined;
  private project: string | undefined;

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const current = scope === "global" ? this.global : this.project;
    const next = fn(current);
    if (next !== undefined) {
      if (scope === "global") {
        this.global = next;
      } else {
        this.project = next;
      }
    }
  }
}

// ============================================================================
// SettingsManager Class
// ============================================================================

export class SettingsManager {
  private storage: SettingsStorage;
  private globalSettings: Settings;
  private projectSettings: Settings;
  private settings: Settings;
  private modifiedFields = new Set<keyof Settings>();
  private modifiedNestedFields = new Map<keyof Settings, Set<string>>();
  private modifiedProjectFields = new Set<keyof Settings>();
  private modifiedProjectNestedFields = new Map<keyof Settings, Set<string>>();
  private globalSettingsLoadError: Error | null = null;
  private projectSettingsLoadError: Error | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private errors: SettingsError[];
  private changeListeners: Array<(scope: SettingsScope, fields: Set<keyof Settings>) => void> = [];
  private trustStore: ProjectTrustStore | null = null;
  private cwd: string;

  private constructor(
    storage: SettingsStorage,
    initialGlobal: Settings,
    initialProject: Settings,
    globalLoadError: Error | null = null,
    projectLoadError: Error | null = null,
    initialErrors: SettingsError[] = [],
    cwd: string = "",
    agentDir: string = ""
  ) {
    this.storage = storage;
    this.globalSettings = initialGlobal;
    this.projectSettings = initialProject;
    this.globalSettingsLoadError = globalLoadError;
    this.projectSettingsLoadError = projectLoadError;
    this.errors = [...initialErrors];
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
    this.cwd = cwd;
    if (agentDir) {
      this.trustStore = new ProjectTrustStore(agentDir);
    }
  }

  static create(cwd: string, agentDir: string = join(homedir(), ".pi", "agent")): SettingsManager {
    const storage = new FileSettingsStorage(cwd, agentDir);
    return SettingsManager.fromStorage(storage, cwd, agentDir);
  }

  static fromStorage(storage: SettingsStorage, cwd: string = "", agentDir: string = ""): SettingsManager {
    const globalLoad = SettingsManager.tryLoadFromStorage(storage, "global");
    const projectLoad = SettingsManager.tryLoadFromStorage(storage, "project");
    const initialErrors: SettingsError[] = [];
    if (globalLoad.error) {
      initialErrors.push({ scope: "global", error: globalLoad.error });
    }
    if (projectLoad.error) {
      initialErrors.push({ scope: "project", error: projectLoad.error });
    }

    return new SettingsManager(
      storage,
      globalLoad.settings,
      projectLoad.settings,
      globalLoad.error,
      projectLoad.error,
      initialErrors,
      cwd,
      agentDir
    );
  }

  static inMemory(settings: Partial<Settings> = {}): SettingsManager {
    const storage = new InMemorySettingsStorage();
    storage.withLock("global", () => JSON.stringify(settings, null, 2));
    return SettingsManager.fromStorage(storage, "", "");
  }

  private static loadFromStorage(storage: SettingsStorage, scope: SettingsScope): Settings {
    let content: string | undefined;
    storage.withLock(scope, (current) => {
      content = current;
      return undefined;
    });

    if (!content) {
      return {};
    }
    try {
      const parsed = JSON.parse(content) as Settings;
      validateOrThrow(parsed);
      return parsed;
    } catch {
      return {};
    }
  }

  private static tryLoadFromStorage(
    storage: SettingsStorage,
    scope: SettingsScope
  ): { settings: Settings; error: Error | null } {
    try {
      return { settings: SettingsManager.loadFromStorage(storage, scope), error: null };
    } catch (error) {
      return { settings: {}, error: error as Error };
    }
  }

  private static migrateSettings(settings: Record<string, unknown>): Settings {
    // Migrate queueMode -> steeringMode
    if ("queueMode" in settings && !("steeringMode" in settings)) {
      settings.steeringMode = settings.queueMode;
      delete settings.queueMode;
    }

    // Migrate legacy websockets boolean -> transport enum
    if (!("transport" in settings) && typeof settings.websockets === "boolean") {
      settings.transport = settings.websockets ? "websocket" : "sse";
      delete settings.websockets;
    }

    return settings;
  }

  getGlobalSettings(): Settings {
    return structuredClone(this.globalSettings);
  }

  getProjectSettings(): Settings {
    return structuredClone(this.projectSettings);
  }

  async reload(): Promise<void> {
    await this.writeQueue;
    const globalLoad = SettingsManager.tryLoadFromStorage(this.storage, "global");
    if (!globalLoad.error) {
      this.globalSettings = globalLoad.settings;
      this.globalSettingsLoadError = null;
    } else {
      this.globalSettingsLoadError = globalLoad.error;
      this.recordError("global", globalLoad.error);
    }

    this.modifiedFields.clear();
    this.modifiedNestedFields.clear();
    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();

    const projectLoad = SettingsManager.tryLoadFromStorage(this.storage, "project");
    if (!projectLoad.error) {
      this.projectSettings = projectLoad.settings;
      this.projectSettingsLoadError = null;
    } else {
      this.projectSettingsLoadError = projectLoad.error;
      this.recordError("project", projectLoad.error);
    }

    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  applyOverrides(overrides: Partial<Settings>): void {
    this.settings = deepMergeSettings(this.settings, overrides);
  }

  private markModified(field: keyof Settings, nestedKey?: string): void {
    this.modifiedFields.add(field);
    if (nestedKey) {
      if (!this.modifiedNestedFields.has(field)) {
        this.modifiedNestedFields.set(field, new Set());
      }
      this.modifiedNestedFields.get(field)!.add(nestedKey);
    }
  }

  private markProjectModified(field: keyof Settings, nestedKey?: string): void { // eslint-disable-line no-unused-private-class-members
    this.modifiedProjectFields.add(field);
    if (nestedKey) {
      if (!this.modifiedProjectNestedFields.has(field)) {
        this.modifiedProjectNestedFields.set(field, new Set());
      }
      this.modifiedProjectNestedFields.get(field)!.add(nestedKey);
    }
  }

  private recordError(scope: SettingsScope, error: unknown): void {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    this.errors.push({ scope, error: normalizedError });
  }

  private clearModifiedScope(scope: SettingsScope): void {
    if (scope === "global") {
      this.modifiedFields.clear();
      this.modifiedNestedFields.clear();
      return;
    }
    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();
  }

  private enqueueWrite(scope: SettingsScope, task: () => void): void {
    this.writeQueue = this.writeQueue
      .then(() => {
        task();
        this.clearModifiedScope(scope);
      })
      .catch((error) => {
        this.recordError(scope, error);
      });
  }

  private cloneModifiedNestedFields(source: Map<keyof Settings, Set<string>>): Map<keyof Settings, Set<string>> {
    const snapshot = new Map<keyof Settings, Set<string>>();
    for (const [key, value] of source.entries()) {
      snapshot.set(key, new Set(value));
    }
    return snapshot;
  }

  private persistScopedSettings(
    scope: SettingsScope,
    snapshotSettings: Settings,
    modifiedFields: Set<keyof Settings>,
    modifiedNestedFields: Map<keyof Settings, Set<string>>
  ): void {
    this.storage.withLock(scope, (current) => {
      const currentFileSettings = current
        ? SettingsManager.migrateSettings(JSON.parse(current) as Record<string, unknown>)
        : {};
      const mergedSettings: Settings = { ...currentFileSettings };

      for (const field of modifiedFields) {
        const value = snapshotSettings[field];
        if (modifiedNestedFields.has(field) && typeof value === "object" && value !== null) {
          const nestedModified = modifiedNestedFields.get(field)!;
          const baseNested = (currentFileSettings[field] as Record<string, unknown>) ?? {};
          const inMemoryNested = value as Record<string, unknown>;
          const mergedNested = { ...baseNested };
          for (const nestedKey of nestedModified) {
            mergedNested[nestedKey] = inMemoryNested[nestedKey];
          }
          (mergedSettings as Record<string, unknown>)[field] = mergedNested;
        } else {
          (mergedSettings as Record<string, unknown>)[field] = value;
        }
      }

      return JSON.stringify(mergedSettings, null, 2);
    });
    // Notify change listeners
    const changedFields = new Set(modifiedFields);
    for (const listener of this.changeListeners) {
      try { listener(scope, changedFields); } catch {}
    }
  }

  private save(): void {
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

    if (this.globalSettingsLoadError) {
      return;
    }

    const snapshotGlobalSettings = structuredClone(this.globalSettings);
    const modifiedFields = new Set(this.modifiedFields);
    const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedNestedFields);

    this.enqueueWrite("global", () => {
      this.persistScopedSettings("global", snapshotGlobalSettings, modifiedFields, modifiedNestedFields);
    });
  }

  private saveProjectSettings(settings: Settings): void { // eslint-disable-line no-unused-private-class-members
    this.projectSettings = structuredClone(settings);
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

    if (this.projectSettingsLoadError) {
      return;
    }

    const snapshotProjectSettings = structuredClone(this.projectSettings);
    const modifiedFields = new Set(this.modifiedProjectFields);
    const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedProjectNestedFields);
    this.enqueueWrite("project", () => {
      this.persistScopedSettings("project", snapshotProjectSettings, modifiedFields, modifiedNestedFields);
    });
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  drainErrors(): SettingsError[] {
    const drained = [...this.errors];
    this.errors = [];
    return drained;
  }

  // ============================================================================
  // Getters/Setters
  // ============================================================================

  getLastChangelogVersion(): string | undefined {
    return this.settings.lastChangelogVersion;
  }

  setLastChangelogVersion(version: string): void {
    this.globalSettings.lastChangelogVersion = version;
    this.markModified("lastChangelogVersion");
    this.save();
  }

  getSessionDir(): string | undefined {
    const sessionDir = this.settings.sessionDir;
    if (!sessionDir) return sessionDir;
    if (sessionDir === "~") return homedir();
    if (sessionDir.startsWith("~/")) return join(homedir(), sessionDir.slice(2));
    return sessionDir;
  }

  getDefaultProvider(): string | undefined {
    return this.settings.defaultProvider;
  }

  setDefaultProvider(provider: string): void {
    this.globalSettings.defaultProvider = provider;
    this.markModified("defaultProvider");
    this.save();
  }

  getDefaultModel(): string | undefined {
    return this.settings.defaultModel;
  }

  setDefaultModel(modelId: string): void {
    this.globalSettings.defaultModel = modelId;
    this.markModified("defaultModel");
    this.save();
  }

  getSteeringMode(): "all" | "one-at-a-time" {
    return this.settings.steeringMode || "one-at-a-time";
  }

  setSteeringMode(mode: "all" | "one-at-a-time"): void {
    this.globalSettings.steeringMode = mode;
    this.markModified("steeringMode");
    this.save();
  }

  getFollowUpMode(): "all" | "one-at-a-time" {
    return this.settings.followUpMode || "one-at-a-time";
  }

  setFollowUpMode(mode: "all" | "one-at-a-time"): void {
    this.globalSettings.followUpMode = mode;
    this.markModified("followUpMode");
    this.save();
  }

  // Tool management
  getDisabledTools(): string[] {
    // Trả BẢN SAO như getPackages()/getSkillPaths() — trả mảng nội bộ thì
    // caller mutate được state của settings.
    return [...(this.settings.disabledTools || [])];
  }

  setToolDisabled(name: string, disabled: boolean): void {
    const current = this.settings.disabledTools || [];
    let updated: string[];
    if (disabled) {
      if (current.includes(name)) return; // already disabled
      updated = [...current, name];
    } else {
      updated = current.filter(t => t !== name);
    }
    this.globalSettings.disabledTools = updated;
    this.markModified('disabledTools');
    this.save();
  }

  getTheme(): string | undefined {
    return this.settings.theme;
  }

  setTheme(theme: string): void {
    this.globalSettings.theme = theme;
    this.markModified("theme");
    this.save();
  }

  getDefaultThinkingLevel(): "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | undefined {
    return this.settings.defaultThinkingLevel;
  }

  setDefaultThinkingLevel(level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh"): void {
    this.globalSettings.defaultThinkingLevel = level;
    this.markModified("defaultThinkingLevel");
    this.save();
  }

  getPromptGuidelines(): string[] {
    return this.settings.promptGuidelines ?? [];
  }

  setPromptGuidelines(guidelines: string[]): void {
    this.globalSettings.promptGuidelines = guidelines;
    this.markModified("promptGuidelines");
    this.save();
  }

  getTransport(): "sse" | "websocket" | "polling" {
    return this.settings.transport ?? "sse";
  }

  setTransport(transport: "sse" | "websocket" | "polling"): void {
    this.globalSettings.transport = transport;
    this.markModified("transport");
    this.save();
  }

  getCompactionEnabled(): boolean {
    return this.settings.compaction?.enabled ?? true;
  }

  setCompactionEnabled(enabled: boolean): void {
    if (!this.globalSettings.compaction) {
      this.globalSettings.compaction = {};
    }
    this.globalSettings.compaction.enabled = enabled;
    this.markModified("compaction", "enabled");
    this.save();
  }

  /**
   * Có dùng LLM thật để tóm tắt khi nén ngữ cảnh không.
   * Mặc định bật (pi-mono); tắt thì dùng bản tóm tắt stub tiết kiệm token.
   */
  getCompactionSummarize(): boolean {
    return this.settings.compaction?.summarize ?? true;
  }

  setCompactionSummarize(summarize: boolean): void {
    if (!this.globalSettings.compaction) {
      this.globalSettings.compaction = {};
    }
    this.globalSettings.compaction.summarize = summarize;
    this.markModified("compaction", "summarize");
    this.save();
  }

  getCompactionReserveTokens(): number {
    return this.settings.compaction?.reserveTokens ?? DEFAULT_COMPACTION_RESERVE_TOKENS;
  }

  getCompactionKeepRecentTokens(): number {
    return this.settings.compaction?.keepRecentTokens ?? DEFAULT_COMPACTION_KEEP_RECENT_TOKENS;
  }

  getCompactionSettings(): { enabled: boolean; reserveTokens: number; keepRecentTokens: number; summarize?: boolean; summaryModelId?: string } {
    return {
      enabled: this.getCompactionEnabled(),
      reserveTokens: this.getCompactionReserveTokens(),
      keepRecentTokens: this.getCompactionKeepRecentTokens(),
      // Mặc định BẬT: compaction gọi LLM thật để tóm tắt (pi-mono), chỉ tắt
      // khi người dùng chủ động tắt hoặc không có model/API key.
      summarize: this.settings.compaction?.summarize ?? true,
      summaryModelId: this.settings.compaction?.summaryModelId,
    };
  }

  /**
   * Get compaction settings derived from model's contextWindow.
   * If user has explicit values in settings, those take precedence.
   * Otherwise calculate as percentage of contextWindow:
   * - reserveTokens: 12.5% (1/8) of contextWindow
   * - keepRecentTokens: 15% of contextWindow
   */
  getCompactionSettingsForModel(model?: { contextWindow?: number }): { enabled: boolean; reserveTokens: number; keepRecentTokens: number; summarize?: boolean; summaryModelId?: string } {
    const base = this.getCompactionSettings();
    const contextWindow = model?.contextWindow ?? DEFAULT_CONTEXT_WINDOW; // fallback default
    
    // User explicit values take precedence
    const userReserveTokens = this.settings.compaction?.reserveTokens;
    const userKeepRecentTokens = this.settings.compaction?.keepRecentTokens;
    
    const reserveTokens = userReserveTokens !== undefined 
      ? userReserveTokens 
      : Math.round(contextWindow * COMPACTION_RESERVE_RATIO); // 12.5%
    const keepRecentTokens = userKeepRecentTokens !== undefined
      ? userKeepRecentTokens
      : Math.round(contextWindow * COMPACTION_KEEP_RECENT_RATIO); // 15%
    
    return {
      ...base,
      reserveTokens,
      keepRecentTokens,
    };
  }

  getBranchSummarySettings(): { reserveTokens: number; skipPrompt: boolean } {
    return {
      reserveTokens: this.settings.branchSummary?.reserveTokens ?? DEFAULT_BRANCH_SUMMARY_RESERVE_TOKENS,
      skipPrompt: this.settings.branchSummary?.skipPrompt ?? false,
    };
  }

  getRetryEnabled(): boolean {
    return this.settings.retry?.enabled ?? true;
  }

  setRetryEnabled(enabled: boolean): void {
    if (!this.globalSettings.retry) {
      this.globalSettings.retry = {};
    }
    this.globalSettings.retry.enabled = enabled;
    this.markModified("retry", "enabled");
    this.save();
  }

  getRetrySettings(): { enabled: boolean; maxRetries: number; baseDelayMs: number; maxDelayMs: number } {
    return {
      enabled: this.getRetryEnabled(),
      maxRetries: this.settings.retry?.maxRetries ?? DEFAULT_RETRY_MAX_RETRIES,
      baseDelayMs: this.settings.retry?.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
      maxDelayMs: this.settings.retry?.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
    };
  }

  getHideThinkingBlock(): boolean {
    return this.settings.hideThinkingBlock ?? false;
  }

  setHideThinkingBlock(hide: boolean): void {
    this.globalSettings.hideThinkingBlock = hide;
    this.markModified("hideThinkingBlock");
    this.save();
  }

  getHttpIdleTimeoutMs(): number {
    return DEFAULT_HTTP_IDLE_TIMEOUT_MS;
  }

  getShowHardwareCursor(): boolean {
    return this.settings.showHardwareCursor ?? false;
  }

  setShowHardwareCursor(show: boolean): void {
    this.globalSettings.showHardwareCursor = show;
    this.markModified("showHardwareCursor");
    this.save();
  }

  getClearOnShrink(): boolean {
    return this.settings.terminal?.clearOnShrink ?? true;
  }

  setClearOnShrink(clear: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.clearOnShrink = clear;
    this.markModified("terminal", "clearOnShrink");
    this.save();
  }

  getEditorPaddingX(): number {
    return this.settings.editorPaddingX ?? 1;
  }

  setEditorPaddingX(padding: number): void {
    this.globalSettings.editorPaddingX = padding;
    this.markModified("editorPaddingX");
    this.save();
  }

  getAutocompleteMaxVisible(): number {
    return this.settings.autocompleteMaxVisible ?? 10;
  }

  setAutocompleteMaxVisible(max: number): void {
    this.globalSettings.autocompleteMaxVisible = max;
    this.markModified("autocompleteMaxVisible");
    this.save();
  }

  getAutocompleteProvider(): string | undefined {
    return this.settings.autocompleteProvider;
  }

  setAutocompleteProvider(provider: string | undefined): void {
    this.globalSettings.autocompleteProvider = provider;
    this.markModified("autocompleteProvider");
    this.save();
  }

  getAutocompleteSource(): string | undefined {
    return this.settings.autocompleteSource;
  }

  setAutocompleteSource(source: string | undefined): void {
    this.globalSettings.autocompleteSource = source;
    this.markModified("autocompleteSource");
    this.save();
  }

  getShellPath(): string | undefined {
    return this.settings.shellPath;
  }

  setShellPath(path: string | undefined): void {
    this.globalSettings.shellPath = path;
    this.markModified("shellPath");
    this.save();
  }

  getQuietStartup(): boolean {
    return this.settings.quietStartup ?? false;
  }

  setQuietStartup(quiet: boolean): void {
    this.globalSettings.quietStartup = quiet;
    this.markModified("quietStartup");
    this.save();
  }

  getShellCommandPrefix(): string | undefined {
    return this.settings.shellCommandPrefix;
  }

  setShellCommandPrefix(prefix: string | undefined): void {
    this.globalSettings.shellCommandPrefix = prefix;
    this.markModified("shellCommandPrefix");
    this.save();
  }

  getEnableInstallTelemetry(): boolean {
    return this.settings.enableInstallTelemetry ?? true;
  }

  setEnableInstallTelemetry(enabled: boolean): void {
    this.globalSettings.enableInstallTelemetry = enabled;
    this.markModified("enableInstallTelemetry");
    this.save();
  }

  getPackages(): PackageSource[] {
    return [...(this.settings.packages ?? [])];
  }

  setPackages(packages: PackageSource[]): void {
    this.globalSettings.packages = packages;
    this.markModified("packages");
    this.save();
  }

  getExtensionPaths(): string[] {
    return [...(this.settings.extensions ?? [])];
  }

  setExtensionPaths(paths: string[]): void {
    this.globalSettings.extensions = paths;
    this.markModified("extensions");
    this.save();
  }

  getSkillPaths(): string[] {
    return [...(this.settings.skills ?? [])];
  }

  setSkillPaths(paths: string[]): void {
    this.globalSettings.skills = paths;
    this.markModified("skills");
    this.save();
  }

  getEnableSkillCommands(): boolean {
    return this.settings.enableSkillCommands ?? true;
  }

  setEnableSkillCommands(enabled: boolean): void {
    this.globalSettings.enableSkillCommands = enabled;
    this.markModified("enableSkillCommands");
    this.save();
  }

  /**
   * Các cảnh báo người dùng đã tắt.
   *
   * Bản cũ là stub luôn trả [], nên "tắt cảnh báo X trong settings" không có
   * hiệu lực: mọi cảnh báo vẫn hiện dù người dùng đã tắt.
   */
  getWarnings(): string[] {
    return [...(this.settings.disabledWarnings ?? [])];
  }

  isProjectTrusted(): boolean {
    if (this.trustStore && this.cwd) {
      const decision = this.trustStore.get(this.cwd);
      if (decision !== null) {
        return decision;
      }
    }
    return this.settings.projectTrusted ?? false;
  }

  setProjectTrusted(trusted: boolean): void {
    this.globalSettings.projectTrusted = trusted;
    this.markModified("projectTrusted");
    this.save();
    if (this.trustStore && this.cwd) {
      this.trustStore.set(this.cwd, trusted);
    }
  }

  setDefaultModelAndProvider(modelId: string, provider: string): void {
    this.globalSettings.defaultModel = modelId;
    this.globalSettings.defaultProvider = provider;
    this.markModified("defaultModel");
    this.markModified("defaultProvider");
    this.save();
  }

  getShowImages(): boolean {
    return this.settings.terminal?.showImages ?? true;
  }

  setShowImages(show: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.showImages = show;
    this.markModified("terminal", "showImages");
    this.save();
  }

  getShowTerminalProgress(): boolean {
    return this.settings.terminal?.showTerminalProgress ?? false;
  }

  setShowTerminalProgress(show: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.showTerminalProgress = show;
    this.markModified("terminal", "showTerminalProgress");
    this.save();
  }

  getImageWidthCells(): number {
    const width = this.settings.terminal?.imageWidthCells;
    if (typeof width !== "number" || !Number.isFinite(width)) {
      return 60;
    }
    return Math.max(1, Math.floor(width));
  }

  setImageWidthCells(width: number): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.imageWidthCells = Math.max(1, Math.floor(width));
    this.markModified("terminal", "imageWidthCells");
    this.save();
  }

  getEnabledModels(): string[] | undefined {
    return this.settings.enabledModels;
  }

  setEnabledModels(patterns: string[] | undefined): void {
    this.globalSettings.enabledModels = patterns;
    this.markModified("enabledModels");
    this.save();
  }

  getDoubleEscapeAction(): "fork" | "tree" | "none" {
    return this.settings.doubleEscapeAction ?? "tree";
  }

  setDoubleEscapeAction(action: "fork" | "tree" | "none"): void {
    this.globalSettings.doubleEscapeAction = action;
    this.markModified("doubleEscapeAction");
    this.save();
  }

  getThinkingBudgets(): ThinkingBudgetsSettings | undefined {
    return this.settings.thinkingBudgets;
  }

  getCodeBlockIndent(): string {
    return this.settings.markdown?.codeBlockIndent ?? "  ";
  }

  onChange(listener: (scope: SettingsScope, fields: Set<keyof Settings>) => void): () => void {
    this.changeListeners.push(listener);
    return () => {
      this.changeListeners = this.changeListeners.filter(l => l !== listener);
    };
  }

  getTreeFilterMode(): string {
    // Return 'none' by default; could be 'gitignore' etc.
    return 'none';
  }
}