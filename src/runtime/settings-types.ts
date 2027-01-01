// SPDX-License-Identifier: Apache-2.0
/**
 * Settings types + default constants (tách từ settings-manager.ts — Iteration 92,
 * file-level max-lines). Public API giữ nguyên qua re-export trong settings-manager.ts.
 */

export const DEFAULT_IMAGE_WIDTH_CELLS = 60;
// Named constants replacing magic numbers
export const DEFAULT_COMPACTION_RESERVE_TOKENS = 16384;
export const DEFAULT_COMPACTION_KEEP_RECENT_TOKENS = 20000;
export const DEFAULT_BRANCH_SUMMARY_RESERVE_TOKENS = 16384;
export const DEFAULT_RETRY_MAX_RETRIES = 3;
export const DEFAULT_RETRY_BASE_DELAY_MS = 2000;
export const DEFAULT_RETRY_MAX_DELAY_MS = 60000;
export const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 30000;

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

export interface SettingsError {
  scope: SettingsScope;
  error: Error;
}