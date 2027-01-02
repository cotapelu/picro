// SPDX-License-Identifier: Apache-2.0

/**
 * Session management (selector/list/tree/scope/navigate/fork/auth) extracted
 * from interactive-controller-base.ts (iteration 131 slice 4a — God Object
 * split, flat-module pattern iter 129/130).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors (reassigned
 * fields lastSessionListFailed/sessionScope via get/set pairs; stable objects
 * runtime/env passed directly). filterAndSortSessions/fuzzyFilterSessions are
 * pure (parameterized). Base keeps 8 public-API delegates; internal callers
 * (handleResume) call openSessionSelector directly with the deps bag.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { SessionInfo, SessionScope, SessionTreeResult, SessionSortMode, SessionNameFilter, OverlayRequest } from './types.js';
import type { EnvReader } from './utils/env.js';
import { buildSessionTree, flattenSessionTree } from './utils/interactive-session-tree-helpers.js';
// Type-only import (erased at runtime — no value cycle): ToastItem defined+exported by base.
import type { ToastItem } from './interactive-controller-base.js';

export interface SessionMgmtDeps {
  runtime: AgentSessionRuntimeInterface;
  env: EnvReader;
  addToast: (message: string, type?: ToastItem['type']) => void;
  requestOverlay: (request: OverlayRequest) => void;
  getLastSessionListFailed: () => boolean;
  setLastSessionListFailed: (v: boolean) => void;
  getSessionScope: () => SessionScope;
  setSessionScope: (s: SessionScope) => void;
  loadTranscript: () => void;
}

  /** Mở SessionSelector với cây phiên đã xử lý sẵn. */
export async function openSessionSelector(deps: SessionMgmtDeps, ): Promise<void> {
    const tree = await getSessionTree(deps, deps.getSessionScope());
    if (tree.flatNodes.length === 0 && deps.getLastSessionListFailed()) return;
    deps.requestOverlay({
      kind: 'session',
      props: {
        sessions: tree.flatNodes.map((n) => n.session),
        sessionTree: tree,
        scope: deps.getSessionScope(),
      },
    });
  }

  /**
   * Danh sách phiên theo phạm vi — backend lọc theo cwd và chuẩn hóa kiểu
   * (modified: Date → ms) để cả HTTP bridge đều serialize được. Web/UI KHÔNG
   * được tự lọc (trước đây UI tự đọc thư mục làm việc — không chạy được trên Web).
   * Lỗi: toast + trả về [] (contract không trả undefined).
   */
export async function getSessions(deps: SessionMgmtDeps, scope: SessionScope): Promise<SessionInfo[]> {
    let raw: Array<{ id: string; path: string; cwd: string; modified?: Date; name?: string; firstMessage?: string; parentSessionPath?: string; messageCount?: number }>;
    try {
      raw = typeof deps.runtime.listSessions === 'function' ? await deps.runtime.listSessions() : [];
      deps.setLastSessionListFailed(false);
    } catch (err: any) {
      deps.setLastSessionListFailed(true);
      deps.addToast(`Không đọc được danh sách phiên: ${err?.message || 'lỗi'}`, 'error');
      return [];
    }
    const sessions: SessionInfo[] = raw.map((s) => ({
      id: s.id,
      name: s.name,
      cwd: s.cwd,
      modified: s.modified ? new Date(s.modified).getTime() : undefined,
      path: s.path,
      parentSessionPath: s.parentSessionPath,
      messageCount: s.messageCount,
      firstMessage: s.firstMessage,
    }));
    if (scope === 'current') {
      const cwd = deps.runtime.cwd || deps.env.cwd();
      return sessions.filter((s) => s.cwd && s.cwd === cwd);
    }
    return sessions;
  }

  /**
   * Lọc và sắp xếp các phiên (chế độ phẳng).
   */
export function filterAndSortSessions(
    sessions: SessionInfo[],
    query: string,
    sortMode: SessionSortMode,
    nameFilter: SessionNameFilter,
  ): SessionInfo[] {
    const trimmed = query.trim();

    const nameFiltered = nameFilter === "all" ? sessions : sessions.filter((s) => s.name && s.name.trim().length > 0);

    if (sortMode === "threaded" && !trimmed) {
      // Threaded mode without search: show tree structure (handled separately)
      return nameFiltered;
    }

    if (trimmed) {
      // Tìm kiếm mờ cho tất cả các chế độ sắp xếp khi có truy vấn
      // Sử dụng fuzzyFilter từ ui-shared (cần import)
      const filtered = fuzzyFilterSessions(nameFiltered, trimmed);
      return filtered;
    }

    // Không có truy vấn: sắp xếp theo chế độ
    const sorted = [...nameFiltered];
    switch (sortMode) {
      case "recent":
        sorted.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
        break;
      case "relevance":
        // Default: modified desc
        sorted.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
        break;
      default:
        sorted.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
    }
    return sorted;
  }

  /**
   * Tìm kiếm mờ sessions - dùng fuzzyFilter logic đơn giản (không phụ thuộc ui-shared).
   */
export function fuzzyFilterSessions(sessions: SessionInfo[], query: string): SessionInfo[] {
    const lowerQuery = query.toLowerCase();
    return sessions.filter((session) => {
      const namePart = session.name ? `${session.name} ` : "";
      const searchText = `${namePart}${session.id} ${session.cwd ?? ""} ${session.firstMessage ?? ""}`.toLowerCase();
      // Simple contains check - for full fuzzy, would need ui-shared
      return searchText.includes(lowerQuery);
    });
  }

  /**
   * Lấy cây phiên đã xử lý sẵn cho UI (threaded mode).
   * Backend lo toàn bộ: build tree, flatten, filter, sort.
   */
export async function getSessionTree(
    deps: SessionMgmtDeps,
    scope: SessionScope,
    query: string = "",
    sortMode: SessionSortMode = "threaded",
    nameFilter: SessionNameFilter = "all",
  ): Promise<SessionTreeResult> {
    const sessions = await getSessions(deps, scope);

    if (sortMode === "threaded" && !query.trim()) {
      const roots = buildSessionTree(sessions);
      const flatNodes = flattenSessionTree(roots);
      return { roots, flatNodes };
    }

    const filtered = filterAndSortSessions(sessions, query, sortMode, nameFilter);
    // Chế độ phẳng: bọc mỗi session vào FlatSessionNode
    const flatNodes = filtered.map((session) => ({
      session,
      depth: 0,
      isLast: true,
      ancestorContinues: [],
    }));
    return { roots: [], flatNodes };
  }

  /** Đổi phạm vi danh sách phiên (contract `setSessionScope`). */
export async function setSessionScope(deps: SessionMgmtDeps, scope: SessionScope): Promise<void> {
    deps.setSessionScope(scope);
    await openSessionSelector(deps, );
  }

  /** Điều hướng cây phiên (contract `navigateTree`) — Ink gọi runtime trực tiếp, Web qua contract. */
export async function navigateTree(deps: SessionMgmtDeps, entryId: string): Promise<void> {
    const rt = deps.runtime as unknown as { navigateTree?(id: string): Promise<{ cancelled: boolean }> };
    if (typeof rt.navigateTree !== "function") return;
    const result = await rt.navigateTree(entryId);
    if (!result.cancelled) {
      deps.loadTranscript();
    }
  }

  /** Fork phiên tại tin nhắn (contract `fork`). */
export async function fork(deps: SessionMgmtDeps, entryId: string): Promise<void> {
    const rt = deps.runtime as unknown as { fork?(id: string): Promise<{ cancelled: boolean }> };
    if (typeof rt.fork !== "function") return;
    const result = await rt.fork(entryId);
    if (!result.cancelled) {
      deps.loadTranscript();
    }
  }
