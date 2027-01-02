// SPDX-License-Identifier: Apache-2.0

/**
 * Config/model slash-command handlers (thinking/scoped-models/changelog/settings/
 * model/theme/tools/name + model helpers) extracted from interactive-controller-base.ts
 * (iteration 131 slice 4b-2 — God Object split, flat-module pattern).
 *
 * Bodies verbatim; `this.X` became explicit `deps` (CommandDeps from
 * interactive-commands-deps.ts). Model helpers (setModelByArg/setModelOnSession/
 * showModelOverlay/findModelByArg) are module functions called directly.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { CommandDeps } from './interactive-commands-deps.js';
import { refreshStatusFromSession, getCurrentThinkingLevel, getAvailableThinkingLevels } from './interactive-status.js';
import { buildThemeOverlayRequest, buildThemeApply, buildToolsStatus, buildToolsToggle } from './interactive-theme-tools-helpers.js';

const CHANGELOG_PREVIEW_LINES = 40;

export async function handleThinking(deps: CommandDeps, args?: string): Promise<void> {
    const valid = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
    if (args && valid.includes(args)) {
      deps.runtime.setThinkingLevel(args as any);
      refreshStatusFromSession(deps._statusDeps);
      deps.addToast(`Cấp độ suy nghĩ: ${args}`, 'success');
      return;
    }
    deps.requestOverlay({
      kind: 'thinking',
      props: {
        current: getCurrentThinkingLevel(deps._statusDeps),
        levels: getAvailableThinkingLevels(deps._statusDeps),
      },
    });
  }

export async function handleScopedModels(deps: CommandDeps): Promise<void> {
    const session = deps.runtime.session as any;
    const scoped: any[] = session?._scopedModels ?? session?.scopedModels ?? [];
    if (scoped.length === 0) {
      deps.addToast('Không có mô hình nào bị giới hội.', 'info');
      return;
    }
    const models = scoped.map((m: any) => ({
      id: m.id,
      provider: m.provider,
      name: m.name,
    }));
    deps.requestOverlay({ kind: 'model', props: { current: session?.model?.id, models } });
  }

export async function handleChangelog(deps: CommandDeps): Promise<void> {
    try {
      const fs = deps.fs;
      if (!fs.dirname || !fs.fileUrlToPath)
        throw new Error('fs adapter lacks dirname/fileUrlToPath');
      const here = fs.dirname(fs.fileUrlToPath(import.meta.url));
      const changelogPath = fs.resolve(here, '../../CHANGELOG.md');
      const text = await fs.readFile(changelogPath);
      deps.addToast(text.split('\n').slice(0, CHANGELOG_PREVIEW_LINES).join('\n'), 'info');
    } catch {
      deps.addToast('Chưa có changelog trong bản build này.', 'info');
    }
  }

export async function handleSettings(deps: CommandDeps): Promise<void> {
    deps.requestOverlay({
      kind: 'settings',
      props: { settings: deps.buildSettingRows() },
    });
  }

export async function handleModel(deps: CommandDeps, args?: string): Promise<void> {
    const session = deps.runtime.session;
    const registry =
      (deps.runtime.services?.modelRegistry) ?? (deps.runtime as any).modelRegistry;
    if (args) {
      await setModelByArg(deps, registry, args, session);
      return;
    }
    showModelOverlay(deps, registry, session);
  }

  /** Set model từ đối số lệnh (tách khỏi handleModel để giảm complexity). */
export async function setModelByArg(deps: CommandDeps, registry: any, args: string, session: any): Promise<void> {
    const match = findModelByArg(registry, args);
    if (!match) {
      deps.addToast(`Không tìm thấy mô hình: ${args}`, 'error');
      return;
    }
    const ok = await setModelOnSession(deps, session, match);
    if (!ok) return;
    refreshStatusFromSession(deps._statusDeps);
    deps.addToast(`Đã đổi mô hình: ${match.provider}/${match.id}`, 'success');
    deps.loadTranscript();
  }

  /** Hiển thị overlay chọn model (tách khỏi handleModel để giảm complexity). */
export function showModelOverlay(deps: CommandDeps, registry: any, session: any): void {
    const all: any[] = registry?.getAll?.() || [];
    const models = all.map((m: any) => ({
      id: m.id,
      provider: m.provider,
      name: m.name,
    }));
    deps.requestOverlay({
      kind: 'model',
      props: { current: session?.model?.id || 'none', models },
    });
  }

  /** Tìm model theo đối số lệnh (tách khỏi handleModel để giảm complexity). */
export function findModelByArg(registry: any, args: string): any | undefined {
    const [provider, ...rest] = args.split('/');
    const id = rest.join('/');
    return (registry?.getAll?.() ?? []).find(
      (m: any) => m.id === id && (m.provider ?? provider) === (provider || m.provider),
    );
  }

  /** Set model trên session (tách khỏi handleModel để giảm complexity). Trả về true nếu đã set thành công. */
export async function setModelOnSession(deps: CommandDeps, session: any, match: any): Promise<boolean> {
    if (typeof session?.setModel === 'function') {
      await session.setModel(match);
      return true;
    }
    if (typeof (deps.runtime as any).setModel === 'function') {
      await (deps.runtime as any).setModel(match);
      return true;
    }
    deps.addToast('Phiên hiện tại không hỗ trợ đổi mô hình.', 'error');
    return false;
  }

export async function handleTheme(deps: CommandDeps, args?: string): Promise<void> {
    const settings = deps.runtime.settings;
    if (!args) {
      deps.requestOverlay(buildThemeOverlayRequest(settings));
      return;
    }
    const result = buildThemeApply(args, settings);
    if (result.applied && result.theme) {
      void deps.applyTheme(result.theme);
    }
  }

export async function handleTools(deps: CommandDeps, args?: string): Promise<void> {
    const settings = deps.runtime.settings;
    if (!args) {
      const { active, disabled } = buildToolsStatus(
        settings,
        deps.runtime.session as { getActiveTools?: () => string[] } | undefined
      );
      deps.addToast(
        `Active: ${active.join(', ') || 'none'}. Disabled: ${disabled.join(', ') || 'none'}`,
        'info',
      );
      return;
    }
    const parts = args.split(' ');
    const action = parts[0];
    if (action === undefined) return;
    const toolName = parts.slice(1).join(' ');
    const result = buildToolsToggle(action, toolName, settings);
    deps.addToast(result.message, result.success ? 'success' : 'error');
  }

  /** /name <tên> — đặt tên phiên. */
export async function handleNameCommand(deps: CommandDeps, args?: string): Promise<void> {
    const name = (args ?? '').trim();
    const sessionManager = deps.runtime.sessionManager as any;
    if (!name) {
      const current = sessionManager?.getSessionName?.();
      deps.addToast(current ? `Tên phiên: ${current}` : 'Phiên chưa có tên. Dùng /name <tên>.', 'info');
      return;
    }
    if (typeof sessionManager?.setSessionName === 'function') {
      sessionManager.setSessionName(name);
      deps.addToast(`Đã đặt tên phiên: ${name}`, 'success');
    } else if (typeof (deps.runtime.session as any)?.setSessionName === 'function') {
      (deps.runtime.session as any).setSessionName(name);
      deps.addToast(`Đã đặt tên phiên: ${name}`, 'success');
    } else {
      deps.addToast('Phiên hiện tại không hỗ trợ đặt tên.', 'error');
    }
  }
