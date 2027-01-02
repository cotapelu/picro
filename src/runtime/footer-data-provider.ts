// SPDX-License-Identifier: Apache-2.0
/**
 * Footer Data Provider
 *
 * Provides read-only data for the footer UI, such as:
 * - Git branch information
 * - Extension status indicators
 * - Session statistics
 * - Other dynamic status info
 */


import type { ExtensionStatus, FooterData, GitInfo } from "../modes/interactive/types.js";

// Type dùng chung nayờ ở chỗ trung tính (modes/interactive/types.ts) để cả 2 UI
// (Ink + Web) và backend dùng chung. Re-export để tương thích ngược.
export type { ExtensionStatus, FooterData, GitInfo };

/**
 * Footer data provider interface
 */
export interface FooterDataProvider {
  /** Get current footer data */
  getData(): FooterData;
  /** Subscribe to updates */
  onChange(callback: (data: FooterData) => void): () => void;
}

/**
 * Simple footer data provider with manual updates
 */
export class DefaultFooterDataProvider implements FooterDataProvider {
  private data: FooterData = {
    extensions: [],
    custom: {},
  };
  private listeners = new Set<(data: FooterData) => void>();

  getData(): FooterData {
    return {
      ...this.data,
      extensions: [...this.data.extensions],
      custom: { ...this.data.custom },
    };
  }

  /**
   * Update git info
   */
  setGitInfo(info: GitInfo | undefined): void {
    this.data.git = info;
    this.notify();
  }

  /**
   * Set extension statuses
   */
  setExtensions(extensions: ExtensionStatus[]): void {
    this.data.extensions = extensions;
    this.notify();
  }

  /**
   * Update session info
   */
  setSession(session: FooterData['session']): void {
    this.data.session = session;
    this.notify();
  }

  /**
   * Set custom footer item
   */
  setCustom(key: string, value: string): void {
    this.data.custom[key] = value;
    this.notify();
  }

  /**
   * Remove custom footer item
   */
  removeCustom(key: string): void {
    delete this.data.custom[key];
    this.notify();
  }

  onChange(callback: (data: FooterData) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  private notify(): void {
    const data = this.getData();
    for (const listener of this.listeners) {
      try {
        listener(data);
      } catch {
        // Ignore listener errors
      }
    }
  }
}

/**
 * Create default footer data provider
 */
export function createFooterDataProvider(): DefaultFooterDataProvider {
  return new DefaultFooterDataProvider();
}

/**
 * Simple utility to read git info from command line
 * Used by modes that want to display git status in footer
 */
type GitCommandResult = { status: number | null; stdout?: string };

async function spawnGit(args: string[], cwd: string): Promise<GitCommandResult | null> {
  try {
    const { spawnSync } = await import('child_process');
    const result = spawnSync('git', args, { cwd, encoding: 'utf-8' });
    return { status: result.status, stdout: result.stdout ?? undefined };
  } catch {
    return null;
  }
}

async function getGitBranch(cwd: string): Promise<string | null> {
  const result = await spawnGit(['branch', '--show-current'], cwd);
  if (!result || result.status !== 0) return null;
  return result.stdout?.trim() || 'unknown';
}

async function isGitDirty(cwd: string): Promise<boolean> {
  const result = await spawnGit(['status', '--porcelain'], cwd);
  if (!result || result.status !== 0) return false;
  return (result.stdout?.trim().length ?? 0) > 0;
}

async function getGitAheadBehind(cwd: string): Promise<{ ahead: number; behind: number }> {
  const result = await spawnGit(['rev-list', '--count', '--left-right', '@{upstream}...HEAD'], cwd);
  if (!result || result.status !== 0 || !result.stdout) return { ahead: 0, behind: 0 };
  const parts = result.stdout.trim().split('\t');
  if (parts.length !== 2) return { ahead: 0, behind: 0 };
  const behindRaw = parts[0];
  const aheadRaw = parts[1];
  if (behindRaw === undefined || aheadRaw === undefined) return { ahead: 0, behind: 0 };
  return { behind: parseInt(behindRaw, 10) || 0, ahead: parseInt(aheadRaw, 10) || 0 };
}

export async function getGitInfo(cwd: string = process.cwd()): Promise<GitInfo | null> {
  try {
    const branch = await getGitBranch(cwd);
    if (branch === null) return null;
    const dirty = await isGitDirty(cwd);
    const aheadBehind = await getGitAheadBehind(cwd);
    return {
      branch,
      dirty,
      ahead: aheadBehind.ahead > 0 ? aheadBehind.ahead : undefined,
      behind: aheadBehind.behind > 0 ? aheadBehind.behind : undefined,
    };
  } catch {
    return null;
  }
}
