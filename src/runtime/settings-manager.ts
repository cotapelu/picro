// SPDX-License-Identifier: Apache-2.0
/**
 * Settings Manager - Quản lý settings với file locking
 *
 * Global vs Project scope, file locking, deep merge, async flush queue.
 *
 * Iteration 92: tách types → settings-types.ts, merge/migration → settings-merge.ts,
 * storage + load helpers → settings-storage.ts (file-level max-lines).
 * Public API (SettingsManager + type re-exports) giữ nguyên.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { join } from "node:path";
import { homedir } from "node:os";
import { ProjectTrustStore } from "./trust-manager.js";
import {
  DEFAULT_IMAGE_WIDTH_CELLS,
  DEFAULT_COMPACTION_RESERVE_TOKENS,
  DEFAULT_COMPACTION_KEEP_RECENT_TOKENS,
  DEFAULT_BRANCH_SUMMARY_RESERVE_TOKENS,
  DEFAULT_RETRY_MAX_RETRIES,
  DEFAULT_RETRY_BASE_DELAY_MS,
  DEFAULT_RETRY_MAX_DELAY_MS,
  DEFAULT_HTTP_IDLE_TIMEOUT_MS,
  type Settings,
  type SettingsScope,
  type SettingsError,
  type PackageSource,
  type ThinkingBudgetsSettings,
} from "./settings-types.js";
import { deepMergeSettings, mergeScopedSettingsContent } from "./settings-merge.js";
import {
  FileSettingsStorage,
  InMemorySettingsStorage,
  tryLoadSettingsFromStorage,
  type SettingsStorage,
} from "./settings-storage.js";
import { ModifiedFieldsTracker } from "./settings-tracker.js";

// Re-export public types (contract bất biến cho consumers; additive: kèm DEFAULT_* constants).
export * from "./settings-types.js";
export type { SettingsStorage } from "./settings-storage.js";

// ============================================================================
// SettingsManager Class
// ============================================================================

export class SettingsManager {
  private storage: SettingsStorage;
  private globalSettings: Settings;
  private projectSettings: Settings;
  private settings: Settings;
  private tracker = new ModifiedFieldsTracker();
  private globalSettingsLoadError: Error | null = null;
  // Dormant state: production không đọc (saveProjectSettings chưa có caller),
  // nhưng test white-box khóa hành vi — giữ ở mức protected.
  protected projectSettingsLoadError: Error | null = null;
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
    const globalLoad = tryLoadSettingsFromStorage(storage, "global");
    const projectLoad = tryLoadSettingsFromStorage(storage, "project");
    const initialErrors: SettingsError[] = [];
    if (globalLoad.error) initialErrors.push({ scope: "global", error: globalLoad.error });
    if (projectLoad.error) initialErrors.push({ scope: "project", error: projectLoad.error });

    return new SettingsManager(
      storage, globalLoad.settings, projectLoad.settings,
      globalLoad.error, projectLoad.error, initialErrors, cwd, agentDir
    );
  }

  static inMemory(settings: Partial<Settings> = {}): SettingsManager {
    const storage = new InMemorySettingsStorage();
    storage.withLock("global", () => JSON.stringify(settings, null, 2));
    return SettingsManager.fromStorage(storage, "", "");
  }
  getGlobalSettings(): Settings { return structuredClone(this.globalSettings); }
  getProjectSettings(): Settings { return structuredClone(this.projectSettings); }
  async reload(): Promise<void> {
    await this.writeQueue;
    const globalLoad = tryLoadSettingsFromStorage(this.storage, "global");
    if (!globalLoad.error) {
      this.globalSettings = globalLoad.settings;
      this.globalSettingsLoadError = null;
    } else {
      this.globalSettingsLoadError = globalLoad.error;
      this.recordError("global", globalLoad.error);
    }

    this.tracker.clearAll();

    const projectLoad = tryLoadSettingsFromStorage(this.storage, "project");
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

  private markModified(field: keyof Settings, nestedKey?: string): void { this.tracker.mark(field, nestedKey); }

  protected markProjectModified(field: keyof Settings, nestedKey?: string): void { this.tracker.markProject(field, nestedKey); }

  /** Setter chuẩn cho field scope global: gán + đánh dấu modified + xếp hàng ghi. */
  private setGlobalField<K extends keyof Settings>(field: K, value: Settings[K]): void {
    this.globalSettings[field] = value;
    this.markModified(field);
    this.save();
  }

  private recordError(scope: SettingsScope, error: unknown): void {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    this.errors.push({ scope, error: normalizedError });
  }

  private enqueueWrite(scope: SettingsScope, task: () => void): void {
    this.writeQueue = this.writeQueue
      .then(() => {
        task();
        this.tracker.clearScope(scope);
      })
      .catch((error) => {
        this.recordError(scope, error);
      });
  }

  private persistScopedSettings(
    scope: SettingsScope,
    snapshotSettings: Settings,
    modifiedFields: Set<keyof Settings>,
    modifiedNestedFields: Map<keyof Settings, Set<string>>
  ): void {
    this.storage.withLock(scope, (current) =>
      mergeScopedSettingsContent(current, snapshotSettings, modifiedFields, modifiedNestedFields),
    );
    // Notify change listeners
    const changedFields = new Set(modifiedFields);
    for (const listener of this.changeListeners) {
      try { listener(scope, changedFields); } catch { /* One failing listener must not break the notify loop. */ }
    }
  }

  private save(): void {
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

    if (this.globalSettingsLoadError) {
      return;
    }

    const snapshotGlobalSettings = structuredClone(this.globalSettings);
    const snapshot = this.tracker.snapshotGlobal();

    this.enqueueWrite("global", () => {
      this.persistScopedSettings("global", snapshotGlobalSettings, snapshot.fields, snapshot.nested);
    });
  }

  protected saveProjectSettings(settings: Settings): void {
    this.projectSettings = structuredClone(settings);
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

    if (this.projectSettingsLoadError) {
      return;
    }

    const snapshotProjectSettings = structuredClone(this.projectSettings);
    const snapshot = this.tracker.snapshotProject();
    this.enqueueWrite("project", () => {
      this.persistScopedSettings("project", snapshotProjectSettings, snapshot.fields, snapshot.nested);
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
  getLastChangelogVersion(): string | undefined { return this.settings.lastChangelogVersion; }
  setLastChangelogVersion(version: string): void { this.setGlobalField("lastChangelogVersion", version); }
  getSessionDir(): string | undefined {
    const sessionDir = this.settings.sessionDir;
    if (!sessionDir) return sessionDir;
    if (sessionDir === "~") return homedir();
    if (sessionDir.startsWith("~/")) return join(homedir(), sessionDir.slice(2));
    return sessionDir;
  }
  getDefaultProvider(): string | undefined { return this.settings.defaultProvider; }
  setDefaultProvider(provider: string): void { this.setGlobalField("defaultProvider", provider); }
  getDefaultModel(): string | undefined { return this.settings.defaultModel; }
  setDefaultModel(modelId: string): void { this.setGlobalField("defaultModel", modelId); }
  getSteeringMode(): "all" | "one-at-a-time" { return this.settings.steeringMode || "one-at-a-time"; }
  setSteeringMode(mode: "all" | "one-at-a-time"): void { this.setGlobalField("steeringMode", mode); }
  getFollowUpMode(): "all" | "one-at-a-time" { return this.settings.followUpMode || "one-at-a-time"; }
  setFollowUpMode(mode: "all" | "one-at-a-time"): void { this.setGlobalField("followUpMode", mode); }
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
  getTheme(): string | undefined { return this.settings.theme; }
  setTheme(theme: string): void { this.setGlobalField("theme", theme); }
  getDefaultThinkingLevel(): "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | undefined { return this.settings.defaultThinkingLevel; }
  setDefaultThinkingLevel(level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh"): void {
    this.setGlobalField("defaultThinkingLevel", level);
  }
  getPromptGuidelines(): string[] { return this.settings.promptGuidelines ?? []; }
  setPromptGuidelines(guidelines: string[]): void { this.setGlobalField("promptGuidelines", guidelines); }
  getTransport(): "sse" | "websocket" | "polling" { return this.settings.transport ?? "sse"; }
  setTransport(transport: "sse" | "websocket" | "polling"): void {
    this.setGlobalField("transport", transport);
  }
  getCompactionEnabled(): boolean { return this.settings.compaction?.enabled ?? true; }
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
  getCompactionSummarize(): boolean { return this.settings.compaction?.summarize ?? true; }
  setCompactionSummarize(summarize: boolean): void {
    if (!this.globalSettings.compaction) {
      this.globalSettings.compaction = {};
    }
    this.globalSettings.compaction.summarize = summarize;
    this.markModified("compaction", "summarize");
    this.save();
  }
  getCompactionReserveTokens(): number { return this.settings.compaction?.reserveTokens ?? DEFAULT_COMPACTION_RESERVE_TOKENS; }
  getCompactionKeepRecentTokens(): number { return this.settings.compaction?.keepRecentTokens ?? DEFAULT_COMPACTION_KEEP_RECENT_TOKENS; }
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
   * Otherwise use fixed defaults (16384 reserve / 20000 keepRecent) so auto-compaction
   * triggers earlier on large-context models instead of scaling 12.5% / 15% of window.
   */
  getCompactionSettingsForModel(_model?: { contextWindow?: number }): { enabled: boolean; reserveTokens: number; keepRecentTokens: number; summarize?: boolean; summaryModelId?: string } {
    const base = this.getCompactionSettings();
    
    // User explicit values take precedence; otherwise fixed defaults (earlier trigger)
    const userReserveTokens = this.settings.compaction?.reserveTokens;
    const userKeepRecentTokens = this.settings.compaction?.keepRecentTokens;
    
    const reserveTokens = userReserveTokens !== undefined 
      ? userReserveTokens 
      : DEFAULT_COMPACTION_RESERVE_TOKENS; // 16384 fixed
    const keepRecentTokens = userKeepRecentTokens !== undefined
      ? userKeepRecentTokens
      : DEFAULT_COMPACTION_KEEP_RECENT_TOKENS; // 20000 fixed
    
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
  getRetryEnabled(): boolean { return this.settings.retry?.enabled ?? true; }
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
  getHideThinkingBlock(): boolean { return this.settings.hideThinkingBlock ?? false; }
  setHideThinkingBlock(hide: boolean): void { this.setGlobalField("hideThinkingBlock", hide); }
  getHttpIdleTimeoutMs(): number { return DEFAULT_HTTP_IDLE_TIMEOUT_MS; }
  getShowHardwareCursor(): boolean { return this.settings.showHardwareCursor ?? false; }
  setShowHardwareCursor(show: boolean): void { this.setGlobalField("showHardwareCursor", show); }
  getClearOnShrink(): boolean { return this.settings.terminal?.clearOnShrink ?? true; }
  setClearOnShrink(clear: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.clearOnShrink = clear;
    this.markModified("terminal", "clearOnShrink");
    this.save();
  }
  getEditorPaddingX(): number { return this.settings.editorPaddingX ?? 1; }
  setEditorPaddingX(padding: number): void { this.setGlobalField("editorPaddingX", padding); }
  getAutocompleteMaxVisible(): number { return this.settings.autocompleteMaxVisible ?? 10; }
  setAutocompleteMaxVisible(max: number): void { this.setGlobalField("autocompleteMaxVisible", max); }
  getAutocompleteProvider(): string | undefined { return this.settings.autocompleteProvider; }
  setAutocompleteProvider(provider: string | undefined): void {
    this.setGlobalField("autocompleteProvider", provider);
  }
  getAutocompleteSource(): string | undefined { return this.settings.autocompleteSource; }
  setAutocompleteSource(source: string | undefined): void {
    this.setGlobalField("autocompleteSource", source);
  }
  getShellPath(): string | undefined { return this.settings.shellPath; }
  setShellPath(path: string | undefined): void { this.setGlobalField("shellPath", path); }
  getQuietStartup(): boolean { return this.settings.quietStartup ?? false; }
  setQuietStartup(quiet: boolean): void { this.setGlobalField("quietStartup", quiet); }
  getShellCommandPrefix(): string | undefined { return this.settings.shellCommandPrefix; }
  setShellCommandPrefix(prefix: string | undefined): void {
    this.setGlobalField("shellCommandPrefix", prefix);
  }
  getEnableInstallTelemetry(): boolean { return this.settings.enableInstallTelemetry ?? true; }
  setEnableInstallTelemetry(enabled: boolean): void {
    this.setGlobalField("enableInstallTelemetry", enabled);
  }
  getPackages(): PackageSource[] { return [...(this.settings.packages ?? [])]; }
  setPackages(packages: PackageSource[]): void { this.setGlobalField("packages", packages); }
  getExtensionPaths(): string[] { return [...(this.settings.extensions ?? [])]; }
  setExtensionPaths(paths: string[]): void { this.setGlobalField("extensions", paths); }
  getSkillPaths(): string[] { return [...(this.settings.skills ?? [])]; }
  setSkillPaths(paths: string[]): void { this.setGlobalField("skills", paths); }
  getEnableSkillCommands(): boolean { return this.settings.enableSkillCommands ?? true; }
  setEnableSkillCommands(enabled: boolean): void { this.setGlobalField("enableSkillCommands", enabled); }
  /**
   * Các cảnh báo người dùng đã tắt.
   *
   * Bản cũ là stub luôn trả [], nên "tắt cảnh báo X trong settings" không có
   * hiệu lực: mọi cảnh báo vẫn hiện dù người dùng đã tắt.
   */
  getWarnings(): string[] { return [...(this.settings.disabledWarnings ?? [])]; }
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
  getShowImages(): boolean { return this.settings.terminal?.showImages ?? true; }
  setShowImages(show: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.showImages = show;
    this.markModified("terminal", "showImages");
    this.save();
  }
  getShowTerminalProgress(): boolean { return this.settings.terminal?.showTerminalProgress ?? false; }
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
      return DEFAULT_IMAGE_WIDTH_CELLS;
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
  getEnabledModels(): string[] | undefined { return this.settings.enabledModels; }
  setEnabledModels(patterns: string[] | undefined): void { this.setGlobalField("enabledModels", patterns); }
  getDoubleEscapeAction(): "fork" | "tree" | "none" { return this.settings.doubleEscapeAction ?? "tree"; }
  setDoubleEscapeAction(action: "fork" | "tree" | "none"): void {
    this.setGlobalField("doubleEscapeAction", action);
  }
  getThinkingBudgets(): ThinkingBudgetsSettings | undefined { return this.settings.thinkingBudgets; }
  getCodeBlockIndent(): string { return this.settings.markdown?.codeBlockIndent ?? "  "; }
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