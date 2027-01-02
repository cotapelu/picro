// SPDX-License-Identifier: Apache-2.0

/**
 * Session-domain slash-command handlers (tree/fork/trust/resume/new/delete/
 * sessions/compact/reload + helpers) extracted from interactive-controller-base.ts
 * (iteration 131 slice 4b-1 — God Object split, flat-module pattern iter 129/130/4a).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors (CommandDeps bag).
 * Internal helpers (confirmDeleteSession/deleteSession/resetAfterDelete/
 * getSessionFilePath/getSessionId/findTargetSession/switchToSession/
 * formatSessionList/resolveSessionManagerView) are module functions called
 * directly with the same deps. Base keeps the commandDispatch table; its
 * session entries call these functions with `this._cmdDeps`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { OverlayRequest } from './types.js';
import type { PlatformAdapter } from './utils/platform.js';
// Type-only imports (erased at runtime — no value cycle): types defined+exported by base.
import type { ChatMessage, ToastItem } from './interactive-controller-base.js';
import { openSessionSelector, type SessionMgmtDeps } from './interactive-session-mgmt.js';
import { loadTranscriptFromSession, resetTranscriptCaches, type TranscriptDeps } from './interactive-transcript-ops.js';
import { refreshStatusFromSession, type StatusDeps } from './interactive-status.js';
import { buildTreeOverlayRequest, buildForkOverlayRequest, buildTrustOverlayRequest } from './slash-command-helpers.js';

export interface CommandDeps {
  runtime: AgentSessionRuntimeInterface;
  messages: ChatMessage[];
  onMessageCallback: ((messages: ChatMessage[]) => void) | null;
  history: string[];
  platform: PlatformAdapter;
  addToast: (message: string, type?: ToastItem['type']) => void;
  requestOverlay: (request: OverlayRequest) => void;
  isStreaming: () => boolean;
  resubscribeToRuntime: () => void;
  _transcriptDeps: TranscriptDeps;
  _statusDeps: StatusDeps;
  _sessionMgmtDeps: SessionMgmtDeps;
}

export async function handleTree(deps: CommandDeps): Promise<void> {
    const request = buildTreeOverlayRequest(
      (deps.runtime as any).getTree?.(),
      (deps.runtime as any).getLeafId?.() ?? null
    );
    if (!request) {
      deps.addToast('Phiên chưa có mục nào.', 'info');
      return;
    }
    deps.requestOverlay(request);
  }

export async function handleFork(deps: CommandDeps): Promise<void> {
    const request = buildForkOverlayRequest(
      (deps.runtime as any).getUserMessagesForForking?.() ?? []
    );
    if (!request) {
      deps.addToast('Không có tin nhắn người dùng để fork.', 'info');
      return;
    }
    deps.requestOverlay(request);
  }

export async function handleTrust(deps: CommandDeps): Promise<void> {
    deps.requestOverlay(buildTrustOverlayRequest());
  }

export async function handleResume(deps: CommandDeps): Promise<void> {
    await openSessionSelector(deps._sessionMgmtDeps);
  }

export async function handleNew(deps: CommandDeps): Promise<void> {
    const result = await deps.runtime.newSession();
    if (result.cancelled) {
      deps.addToast('New session cancelled', 'info');
      return;
    }
    deps.messages = [];
    resetTranscriptCaches(deps._transcriptDeps);
    deps.onMessageCallback?.(deps.messages);
    deps.resubscribeToRuntime();
    deps.addToast('New session created', 'success');
  }

export async function handleDelete(deps: CommandDeps): Promise<void> {
    // G-01 (GDPR): từ chối xóa khi phiên đang stream — append kế tiếp qua
    // _persist sẽ tái tạo file vừa unlink ⇒ erasure không đạt kỳ vọng.
    if (deps.isStreaming()) {
      deps.addToast(
        'Không thể xóa phiên khi agent đang xử lý. Dừng/Ctrl-C trước rồi thử lại.',
        'error',
      );
      return;
    }
    const sessionFile = getSessionFilePath(deps, );
    if (!sessionFile) {
      deps.addToast('Phiên hiện tại không có tệp trên đĩa (in-memory).', 'info');
      return;
    }
    const sessionId = getSessionId(deps, ) ?? sessionFile;
    const confirmed = await confirmDeleteSession(deps, sessionId);
    if (!confirmed) {
      deps.addToast('Đã hủy xóa phiên.', 'info');
      return;
    }
    try {
      const ok = await deleteSession(deps, );
      if (!ok) {
        deps.addToast('Không thể xóa phiên.', 'error');
        return;
      }
      resetAfterDelete(deps, );
      deps.addToast(`Đã xóa phiên "${sessionId}".`, 'success');
    } catch (err: any) {
      deps.addToast(`Xóa phiên thất bại: ${err?.message || String(err)}`, 'error');
    }
  }

  /** Xác nhận xóa phiên qua platform (tách khỏi handleDelete để giảm complexity). */
export async function confirmDeleteSession(deps: CommandDeps, sessionId: string): Promise<boolean> {
    const confirmed = await deps.platform?.confirm?.(
      `XÓA VĨNH VIẢN phiên "${sessionId}"? File JSONL sẽ bị xóa không khôi phục được. (y/N)`,
    );
    return Boolean(confirmed);
  }

  /** Reset trạng thái controller sau khi xóa phiên (tách khỏi handleDelete). */
export function resetAfterDelete(deps: CommandDeps): void {
    deps.messages = [];
    resetTranscriptCaches(deps._transcriptDeps);
    deps.onMessageCallback?.(deps.messages);
    deps.history = [];
    deps.resubscribeToRuntime();
  }

  /** Lấy đường dẫn file phiên hiện tại (tách khỏi handleDelete để giảm complexity). */
export function getSessionFilePath(deps: CommandDeps): string | undefined {
    const sessionManager = deps.runtime.sessionManager as {
      getSessionFile?: () => string | undefined;
    } | undefined;
    return sessionManager?.getSessionFile?.();
  }

  /** Lấy ID phiên hiện tại (tách khỏi handleDelete để giảm complexity). */
export function getSessionId(deps: CommandDeps): string | undefined {
    const sessionManager = deps.runtime.sessionManager as {
      getSessionId?: () => string;
    } | undefined;
    return sessionManager?.getSessionId?.();
  }

  /** Xóa phiên hiện tại (tách khỏi handleDelete để giảm complexity). */
export function deleteSession(deps: CommandDeps): boolean | undefined {
    const sessionManager = deps.runtime.sessionManager as {
      deleteSession?: () => boolean;
    } | undefined;
    return sessionManager?.deleteSession?.();
  }

export async function handleSessions(deps: CommandDeps, args?: string): Promise<void> {
    const { entries, currentId, currentCwd } = resolveSessionManagerView(deps, );

    if (!args) {
      deps.addToast(formatSessionList(entries, currentId, currentCwd), 'info');
      return;
    }

    const targetId = args.trim();
    const target = await findTargetSession(deps, targetId);
    if (!target) {
      deps.addToast(`Session not found: ${targetId}`, 'error');
      return;
    }

    await switchToSession(deps, target);
  }

  /** Format session list message (tách khỏi handleSessions để giảm complexity). */
export function formatSessionList(entries: any[], currentId: string, currentCwd: string): string {
    let msg = 'Sessions:\n';
    for (const entry of entries) {
      const marker = entry.id === currentId ? ' (current)' : '';
      msg += `  • ${entry.id}${marker}\n`;
    }
    msg += `\nCurrent cwd: ${currentCwd}`;
    msg += '\nUsage: /sessions <session-id> to switch';
    return msg;
  }

  /** Tìm session mục tiêu (tách khỏi handleSessions để giảm complexity). */
export async function findTargetSession(deps: CommandDeps, targetId: string): Promise<any | undefined> {
    const sessions = typeof deps.runtime.listSessions === 'function'
      ? await deps.runtime.listSessions()
      : [];
    return sessions.find(
      (s: any) => s.id === targetId || s.id.startsWith(targetId),
    );
  }

  /** Chuyển sang session mục tiêu (tách khỏi handleSessions để giảm complexity). */
export async function switchToSession(deps: CommandDeps, target: any): Promise<void> {
    const sessionFile = target.path;
    if (sessionFile && deps.runtime.switchSession) {
      const result = await deps.runtime.switchSession(sessionFile);
      if (result?.cancelled) {
        deps.addToast('Session switch cancelled', 'info');
      } else {
        loadTranscriptFromSession(deps._transcriptDeps);
        deps.resubscribeToRuntime();
        refreshStatusFromSession(deps._statusDeps);
        deps.addToast(`Switched to session: ${target.id}`, 'success');
      }
    } else {
      deps.addToast('Session switch not supported', 'error');
    }
  }

export function resolveSessionManagerView(deps: CommandDeps): { entries: any[]; currentId: string; currentCwd: string } {
    const sessionMgr = deps.runtime.sessionManager as {
      getEntries?: () => any[];
      getSessionId?: () => string;
      getCwd?: () => string;
    } | undefined;
    return {
      entries: sessionMgr?.getEntries?.() || [],
      currentId: sessionMgr?.getSessionId?.() || '',
      currentCwd: sessionMgr?.getCwd?.() || deps.runtime.cwd,
    };
  }

  /** /compact [ngữ cảnh] — nén ngữ cảnh ngay. */
export async function handleCompactCommand(deps: CommandDeps, args?: string): Promise<void> {
    const session = deps.runtime.session as any;
    if (typeof session?.compact !== 'function') {
      deps.addToast('Phiên hiện tại không hỗ trợ nén ngữ cảnh.', 'error');
      return;
    }
    try {
      await session.compact(args ? { customInstructions: args } : undefined);
      loadTranscriptFromSession(deps._transcriptDeps);
      deps.addToast('Compaction completed', 'success');
    } catch (error) {
      deps.addToast(`Nén ngữ cảnh thất bại: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  /** /reload — nạp lại tài nguyên (skills, extensions, themes…). */
export async function handleReloadCommand(deps: CommandDeps): Promise<void> {
    const session = deps.runtime.session as any;
    if (typeof session?.reload === 'function') {
      try {
        await session.reload();
        deps.addToast('Đã nạp lại tài nguyên.', 'success');
        return;
      } catch (error) {
        deps.addToast(`Nạp lại thất bại: ${error instanceof Error ? error.message : String(error)}`, 'error');
        return;
      }
    }
    deps.addToast('Phiên hiện tại không hỗ trợ nạp lại.', 'error');
  }
