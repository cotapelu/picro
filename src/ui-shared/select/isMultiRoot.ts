// isMultiRoot — tách từ component TreeSelector.tsx (logic thuần).
import { findVisibleParent, type FlatNode } from "./flattenTree.js";

/**
 * Cây hiển thị có nhiều gốc không.
 *
 * A root is a node whose parent is not in the visible list, NOT a node at
 * indent 0: any first-level child of a branching tree also has indent 0, so the
 * old indent-based check reported "multi-root" for an ordinary session tree,
 * which shifted every row one column left and misplaced the connectors.
 */
export function isMultiRoot(visible: FlatNode[], allFlat: FlatNode[] = visible): boolean {
  let roots = 0;
  for (const flat of visible) {
    if (flat.isVirtualRootChild) {
      roots++;
    } else if (findVisibleParent(allFlat, visible, flat.node.entry.id) === null) {
      roots++;
    }
    if (roots > 1) return true;
  }
  return false;
}