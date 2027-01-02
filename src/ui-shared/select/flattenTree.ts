// flattenTree — tách từ component TreeSelector.tsx (logic thuần).
// Làm phẳng cây phiên: ưu tiên nhánh chứa lá hoạt động lên trước, tính indent,
// connector và gutter cho từng nút. Không node/process/Ink/React.

/** Nút trong cây phiên (bề mặt tối thiểu mà picro cần). */
export interface SessionEntry {
  id: string;
  type: string;
  parentId?: string | null;
  timestamp?: string;
  message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string };
  command?: string;
  toolCallId?: string;
  toolName?: string;
  customType?: string;
  content?: unknown;
  summary?: string;
  modelId?: string;
  thinkingLevel?: string;
  tokensBefore?: number;
  label?: string;
  path?: string;
  replacement?: string | null;
  targetId?: string;
}

export interface SessionTreeNode {
  entry: SessionEntry;
  children: SessionTreeNode[];
  label?: string;
  labelTimestamp?: string;
}

export interface FlatNode {
  node: SessionTreeNode;
  indent: number;
  showConnector: boolean;
  isLast: boolean;
  gutters: Array<{ position: number; show: boolean }>;
  isVirtualRootChild: boolean;
}

export type ToolCallInfo = { name: string; arguments: Record<string, unknown> };

/** Trích text thuần từ nội dung một entry. */
export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const block of content) {
    if (block !== undefined && block !== null && typeof block === "object" && "type" in block && (block as { type: string }).type === "text") {
      out += (block as { text?: string }).text ?? "";
    }
  }
  return out;
}

/** Cha gần nhất của `id` có mặt trong danh sách hiển thị, hoặc null. */
export function findVisibleParent(
  allFlat: FlatNode[],
  visible: FlatNode[],
  id: string,
): string | null {
  const visibleIds = new Set(visible.map((f) => f.node.entry.id));
  const byId = new Map(allFlat.map((f) => [f.node.entry.id, f]));
  let current = byId.get(id)?.node.entry.parentId ?? null;
  while (current !== null) {
    if (visibleIds.has(current)) return current;
    current = byId.get(current)?.node.entry.parentId ?? null;
  }
  return null;
}

/** Gộp cây thành danh sách phẳng, ưu tiên nhánh chứa lá hoạt động lên trước. */
/* eslint-disable complexity */
/** Gộp cây thành danh sách phẳng, ưu tiên nhánh chứa lá hoạt động lên trước. */
/* eslint-disable complexity */
type StackItem = [SessionTreeNode, number, boolean, boolean, boolean, Array<{ position: number; show: boolean }>, boolean];

function computeContainsActive(roots: SessionTreeNode[], leafId: string | null): Map<SessionTreeNode, boolean> {
  const containsActive = new Map<SessionTreeNode, boolean>();
  const all: SessionTreeNode[] = [];
  const pre = [...roots];
  while (pre.length > 0) {
    const node = pre.pop();
    if (!node) continue;
    all.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child !== undefined) pre.push(child);
    }
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const node = all[i];
    if (node === undefined) continue;
    let has = leafId !== null && node.entry.id === leafId;
    for (const child of node.children) if (containsActive.get(child) === true) has = true;
    containsActive.set(node, has);
  }
  return containsActive;
}

function recordToolCallBlocks(entry: SessionEntry, toolCalls: Map<string, ToolCallInfo>): void {
  if (entry.type === "message" && entry.message?.role === "assistant" && Array.isArray(entry.message.content)) {
    for (const block of entry.message.content as unknown[]) {
      if (block !== undefined && block !== null && typeof block === "object" && (block as { type?: string }).type === "toolCall") {
        const tc = block as { id?: string; name?: string; arguments?: Record<string, unknown> };
        if (tc.id) toolCalls.set(tc.id, { name: tc.name ?? "tool", arguments: tc.arguments ?? {} });
      }
    }
  }
}

function pushChildFrames(
  orderedChildren: SessionTreeNode[],
  childIndent: number,
  multipleChildren: boolean,
  childGutters: Array<{ position: number; show: boolean }>,
  stack: StackItem[],
): void {
  for (let i = orderedChildren.length - 1; i >= 0; i--) {
    const child = orderedChildren[i];
    if (child === undefined) continue;
    const childIsLast = i === orderedChildren.length - 1;
    stack.push([
      child,
      childIndent,
      multipleChildren,
      multipleChildren,
      childIsLast,
      childGutters,
      false,
    ]);
  }
}

export function flattenTree(roots: SessionTreeNode[], leafId: string | null): FlatNode[] {
  const result: FlatNode[] = [];
  const toolCalls = new Map<string, ToolCallInfo>();
  const multipleRoots = roots.length > 1;
  const containsActive = computeContainsActive(roots, leafId);

  const stack: StackItem[] = [];

  // Root chứa lá hoạt động lên trước.
  const orderedRoots = [...roots].sort((a, b) => Number(containsActive.get(b)) - Number(containsActive.get(a)));
  for (let i = orderedRoots.length - 1; i >= 0; i--) {
    const root = orderedRoots[i];
    if (root === undefined) continue;
    const isLast = i === orderedRoots.length - 1;
    stack.push([root, multipleRoots ? 1 : 0, multipleRoots, multipleRoots, isLast, [], multipleRoots]);
  }

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    const [node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild] = frame;
    const entry = node.entry;

    recordToolCallBlocks(entry, toolCalls);

    result.push({ node, indent, showConnector, isLast, gutters, isVirtualRootChild });

    const children = node.children;
    const multipleChildren = children.length > 1;
    const orderedChildren = [...children].sort(
      (a, b) => Number(containsActive.get(b)) - Number(containsActive.get(a)),
    );

    let childIndent: number;
    if (multipleChildren) childIndent = indent + 1;
    else if (justBranched && indent > 0) childIndent = indent + 1;
    else childIndent = indent;

    const connectorDisplayed = showConnector && !isVirtualRootChild;
    const displayIndent = multipleRoots ? Math.max(0, indent - 1) : indent;
    const connectorPosition = Math.max(0, displayIndent - 1);
    const childGutters = connectorDisplayed
      ? [...gutters, { position: connectorPosition, show: !isLast }]
      : gutters;

    pushChildFrames(orderedChildren, childIndent, multipleChildren, childGutters, stack);
  }
  return result;
}
