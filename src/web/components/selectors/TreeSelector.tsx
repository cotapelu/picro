// TreeSelector (Web) — điều hướng cây phiên. Chọn → bridge.navigateTree (contract).
import React, { useState } from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";

export const TreeSelector: React.FC<{
  bridge: HttpControllerBridge;
  tree: unknown[];
  currentLeafId?: string | null;
}> = ({ bridge, tree, currentLeafId }) => {
  const [query, setQuery] = useState("");
  const rows = React.useMemo(() => {
    const flat: Array<{ id: string; text: string }> = [];
    const walk = (node: any, depth = 0): void => {
      if (!node || typeof node !== "object") return;
      const id = String(node.id ?? node.entryId ?? "");
      const text = String(node.text ?? node.label ?? node.content ?? id);
      if (id) flat.push({ id, text: `${"  ".repeat(depth)}${text}`.trimStart() });
      for (const child of node.children ?? node.branches ?? []) walk(child, depth + 1);
    };
    for (const root of tree) walk(root);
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