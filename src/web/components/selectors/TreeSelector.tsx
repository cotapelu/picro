// TreeSelector (Web) — điều hướng cây phiên. Chọn → bridge.navigateTree (contract).
import React, { useState } from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";

interface TreeNode {
  id?: string;
  entryId?: string;
  text?: string;
  label?: string;
  content?: string;
  children?: unknown[];
  branches?: unknown[];
}

const isTreeNode = (node: unknown): node is TreeNode =>
  node !== null && typeof node === "object";

const getNodeId = (node: TreeNode): string => String(node.id ?? node.entryId ?? "");

const getNodeText = (node: TreeNode, fallbackId: string): string =>
  String(node.text ?? node.label ?? node.content ?? fallbackId);

const getNodeChildren = (node: TreeNode): unknown[] => node.children ?? node.branches ?? [];

const walkTree = (
  node: unknown,
  depth: number,
  flat: Array<{ id: string; text: string }>,
): void => {
  if (!isTreeNode(node)) return;
  const id = getNodeId(node);
  if (id === "") return;
  const text = getNodeText(node, id);
  flat.push({ id, text: `${"  ".repeat(depth)}${text}`.trimStart() });
  for (const child of getNodeChildren(node)) walkTree(child, depth + 1, flat);
};

const flattenTree = (tree: unknown[]): Array<{ id: string; text: string }> => {
  const flat: Array<{ id: string; text: string }> = [];
  for (const root of tree) walkTree(root, 0, flat);
  return flat;
};

export const TreeSelector: React.FC<{
  bridge: HttpControllerBridge;
  tree: unknown[];
  currentLeafId?: string | null;
}> = ({ bridge, tree, currentLeafId }) => {
  const [query, setQuery] = useState("");
  const rows = React.useMemo(() => {
    const flat = flattenTree(tree);
    const q = query.trim().toLowerCase();
    return q ? flat.filter((r) => r.text.toLowerCase().includes(q)) : flat;
  }, [tree, query]);

  return (
    <div data-testid="web-overlay-tree">
      <input
        autoFocus
        value={query}
        placeholder="Tìm nhánh…"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") bridge.handleEscape();
        }}
        style={{ width: "100%", marginBottom: 8, background: "#0d1117", color: "#c9d1d9", border: "1px solid #30363d", borderRadius: 6, padding: 6 }}
      />
      {rows.map((row) => (
        <div
          key={row.id}
          role="button"
          tabIndex={0}
          data-testid="web-tree-item"
          onClick={() => void bridge.navigateTree?.(row.id)}
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            cursor: "pointer",
            color: row.id === currentLeafId ? "#58a6ff" : "#c9d1d9",
          }}
        >
          {row.text}
        </div>
      ))}
    </div>
  );
};

export default TreeSelector;