// Interactive session tree helpers - Pure functions, không phụ thuộc instance state
// Được tách từ InteractiveController để giảm God Object (anti-pattern #1).
// Không import tui/ink, không dùng React.

import type { FlatSessionNode, SessionInfo, SessionTreeNode } from '../types.js';

/**
 * Xây dựng cấu trúc cây từ các phiên dựa trên parentSessionPath.
 * Trả về các nút gốc sắp xếp theo hoạt động gần nhất (giảm dần).
 *
 * Guard chống cycle: session file thủ công/hỏng có thể tạo chu trình cha-con
 * (A cha của B, B cha của A) ⇒ đệ quy trần ⇒ stack overflow crash toàn bộ
 * controller. Guard bằng tập đã thăm.
 */
export function buildSessionTree(sessions: readonly SessionInfo[]): SessionTreeNode[] {
  const byPath = new Map<string, SessionTreeNode>();

  for (const session of sessions) {
    const sessionPath = sessionPathOf(session);
    byPath.set(sessionPath, { session, children: [], latestActivity: session.modified ?? 0 });
  }

  const roots: SessionTreeNode[] = [];
  linkSessionsToParents(sessions, byPath, roots);

  for (const root of roots) {
    updateLatestActivity(root);
  }

  sortNodes(roots);

  return roots;
}

/** Resolve a session's path key (path ?? id). */
function sessionPathOf(session: SessionInfo): string {
  return session.path ?? session.id;
}

/** Link nodes to parents; roots are collected in `roots`. */
function linkSessionsToParents(
  sessions: readonly SessionInfo[],
  byPath: Map<string, SessionTreeNode>,
  roots: SessionTreeNode[],
): void {
  for (const session of sessions) {
    const node = byPath.get(sessionPathOf(session));
    if (!node) continue;
    const parentPath = session.parentSessionPath;

    if (parentPath && byPath.has(parentPath)) {
      const parent = byPath.get(parentPath);
      if (parent) {
        parent.children.push(node);
      }
    } else {
      roots.push(node);
    }
  }
}

/** Tính toán latestActivity cho node và tất cả con (guard chống cycle). */
function updateLatestActivity(node: SessionTreeNode, seen: Set<SessionTreeNode> = new Set()): number {
  if (seen.has(node)) return node.session.modified ?? 0;
  seen.add(node);
  let latestActivity = node.session.modified ?? 0;
  for (const child of node.children) {
    latestActivity = Math.max(latestActivity, updateLatestActivity(child, seen));
  }
  node.latestActivity = latestActivity;
  return latestActivity;
}

/** Sắp xếp nodes theo latestActivity giảm dần, đệ quy qua con (guard chống cycle). */
function sortNodes(nodes: SessionTreeNode[], seen: Set<SessionTreeNode> = new Set()): void {
  nodes.sort((a, b) => b.latestActivity - a.latestActivity);
  for (const node of nodes) {
    if (seen.has(node)) continue;
    seen.add(node);
    sortNodes(node.children, seen);
  }
}

/**
 * Làm phẳng cây thành danh sách hiển thị với siêu dữ liệu cấu trúc cây.
 */
export function flattenSessionTree(roots: readonly SessionTreeNode[]): FlatSessionNode[] {
  const result: FlatSessionNode[] = [];

  const walk = (node: SessionTreeNode, depth: number, ancestorContinues: boolean[], isLast: boolean): void => {
    result.push({ session: node.session, depth, isLast, ancestorContinues });

    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (child === undefined) continue;
      const childIsLast = i === node.children.length - 1;
      // Chỉ hiển thị đường tiếp nối cho tổ tiên không phải gốc
      const continues = depth > 0 ? !isLast : false;
      walk(child, depth + 1, [...ancestorContinues, continues], childIsLast);
    }
  };

  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    if (root === undefined) continue;
    walk(root, 0, [], i === roots.length - 1);
  }

  return result;
}
