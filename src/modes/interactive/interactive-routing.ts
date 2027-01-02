// SPDX-License-Identifier: Apache-2.0

/**
 * Message routing (slash / bash / regular + bash tool-message plumbing) extracted
 * from interactive-controller-base.ts (iteration 131 slice 5 — God Object split,
 * flat-module pattern).
 *
 * Bodies verbatim; `this.X` became explicit `deps` (RoutingDeps). Base keeps the
 * public sendMessage/runCommand/handleEscape/queueFollowUp; sendMessage delegates
 * here. history is getter+setter (handleRegularMessage reassigns it); messages/
 * dirtyMessageIds are mutated in place (by-value); the rest are arrow closures.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { OverlayRequest } from './types.js';
// Type-only imports (erased at runtime — no value cycle): types defined+exported by base.
import type { ChatMessage, ToastItem } from './interactive-controller-base.js';
import { addUserMessage, emitMessages, type TranscriptDeps } from './interactive-transcript-ops.js';

export interface RoutingDeps {
  runtime: AgentSessionRuntimeInterface;
  messages: ChatMessage[];
  history: string[];
  addToast: (message: string, type?: ToastItem['type']) => void;
  requestOverlay: (request: OverlayRequest) => void;
  _transcriptDeps: TranscriptDeps;
  runCommand: (commandId: string, args?: string) => Promise<void>;
  setBashMode: (bash: boolean) => void;
  dirtyMessageIds: Set<string>;
}

const BASH_PREVIEW_MAX_LEN = 60;
const BASH_PREVIEW_HALF_LEN = 30;
const BASH_PREVIEW_LAST_LEN = 29;

export async function routeMessage(deps: RoutingDeps, text: string): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (trimmed.startsWith('/')) {
    await handleSlashMessage(deps, trimmed);
    return;
  }
  if (trimmed.startsWith('!')) {
    await handleBashMessage(deps, trimmed);
    return;
  }
  await handleRegularMessage(deps, trimmed);
}

export async function handleSlashMessage(deps: RoutingDeps, trimmed: string): Promise<void> {
    addUserMessage(deps._transcriptDeps, trimmed);
    const spaceIndex = trimmed.indexOf(' ');
    const commandId = spaceIndex === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIndex);
    const args = spaceIndex === -1 ? undefined : trimmed.slice(spaceIndex + 1).trim();
    await deps.runCommand(commandId, args);
  }

export async function handleBashMessage(deps: RoutingDeps, trimmed: string): Promise<void> {
    addUserMessage(deps._transcriptDeps, trimmed);
    const excludeFromContext = trimmed.startsWith('!!');
    const command = excludeFromContext ? trimmed.slice(2).trim() : trimmed.slice(1).trim();
    if (!command) {
      deps.addToast('Thiếu lệnh bash sau "!".', 'info');
      return;
    }
    await runBashCommand(deps, command, excludeFromContext);
  }

export async function handleRegularMessage(deps: RoutingDeps, trimmed: string): Promise<void> {
    addUserMessage(deps._transcriptDeps, trimmed);
    if (!deps.history.includes(trimmed)) {
      deps.history = [trimmed, ...deps.history].slice(0, 100);
    }

    if (!(await ensureModelConfigured(deps, ))) return;
    if (!(await ensureAuthConfigured(deps, ))) return;

    try {
      await deps.runtime.prompt(trimmed);
    } catch (err: any) {
      deps.addToast(err.message || 'Unknown error', 'error');
    }
  }

export async function ensureModelConfigured(deps: RoutingDeps, ): Promise<boolean> {
    const session = deps.runtime.session as any;
    const currentModel = deps.runtime.model ?? session?.model;
    if (session && currentModel === undefined) {
      deps.addToast('Chưa có mô hình. Vui lòng chọn mô hình ở /model.', 'info');
      deps.requestOverlay({ kind: 'model', props: {} });
      return false;
    }
    return true;
  }

export async function ensureAuthConfigured(deps: RoutingDeps, ): Promise<boolean> {
    const session = deps.runtime.session as any;
    const currentModel = deps.runtime.model ?? session?.model;
    const authCheck = deps.runtime.services?.modelRegistry?.hasConfiguredAuth;
    if (typeof authCheck !== 'function' || !currentModel) return true;
    const hasAuth = await authCheck.call(deps.runtime.services.modelRegistry, currentModel);
    if (!hasAuth) {
      deps.addToast('Chưa đăng nhập API key cho mô hình này. Vui lòng đăng nhập ở /login.', 'info');
      deps.requestOverlay({ kind: 'login', props: {} });
      return false;
    }
    return true;
  }

  /**
   * Chạy lệnh bash từ chế độ tương tác ("!" / "!!").
   * Kết quả được ghi vào session qua recordBashResult để xuất hiện trong
   * transcript và (trừ khi excludeFromContext) vào ngữ cảnh mô hình.
   */
export async function runBashCommand(deps: RoutingDeps, command: string, excludeFromContext: boolean): Promise<void> {
    const toolId = `bash-${Date.now()}`;
    pushBashToolMessage(deps, toolId, command);
    emitMessages(deps._transcriptDeps);
    try {
      await executeBashCommand(deps, command, excludeFromContext, toolId);
    } catch (err: any) {
      handleBashCommandError(deps, toolId, err?.message || 'Lỗi không rõ');
    }
    deps.setBashMode(false);
  }

export async function executeBashCommand(deps: RoutingDeps, command: string, excludeFromContext: boolean, toolId: string): Promise<void> {
    const session = deps.runtime.session as any;
    if (typeof session?.executeBash !== 'function') {
      deps.addToast('Phiên hiện tại không hỗ trợ chạy bash.', 'error');
      return;
    }
    const result = await session.executeBash(command, { excludeFromContext });
    session.recordBashResult?.(command, result.output, result.exitCode, result.cancelled ?? false, result.truncated ?? false, result.fullOutputPath, { excludeFromContext });
    updateBashToolMessage(deps, toolId, command, result.output || '(không có đầu ra)', (result.exitCode ?? 0) !== 0, false, result.durationMs);
    emitMessages(deps._transcriptDeps);
  }

export function handleBashCommandError(deps: RoutingDeps, toolId: string, errorMessage: string): void {
    const found = deps.messages.find((m) => m.id === toolId);
    if (found?.tool) {
      found.tool = { ...found.tool, output: errorMessage, isError: true, partial: false };
    }
    emitMessages(deps._transcriptDeps);
  }

  /** Push initial bash tool message (tách khỏi runBashCommand để giảm complexity). */
export function pushBashToolMessage(deps: RoutingDeps, toolId: string, command: string): void {
    deps.messages.push({
      id: toolId,
      role: 'tool',
      content: `⚙ bash: ${command.length > BASH_PREVIEW_MAX_LEN ? `${command.slice(0, BASH_PREVIEW_HALF_LEN)}…${command.slice(-BASH_PREVIEW_LAST_LEN)}` : command}`,
      timestamp: Date.now(),
      tool: { name: 'bash', args: { command }, partial: true },
    });
  }

  /** Cập nhật bash tool message sau khi chạy xong (tách khỏi runBashCommand để giảm complexity). */
export function updateBashToolMessage(deps: RoutingDeps, 
    toolId: string,
    command: string,
    output: string,
    isError: boolean,
    partial: boolean,
    durationMs?: number,
  ): void {
    const found = deps.messages.find((m) => m.id === toolId);
    if (found) {
      found.tool = {
        name: 'bash',
        args: { command },
        output,
        isError,
        partial,
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
      deps.dirtyMessageIds.add(toolId);
    }
  }
