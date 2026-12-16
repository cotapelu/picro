// SPDX-License-Identifier: Apache-2.0
/**
 * Flattening of the session tree for the tree selector.
 *
 * flattenTree() produces the rows the TUI draws: indent, connector flags and
 * gutters come from a single explicit stack walk, and branches that contain the
 * active (selected) leaf are promoted ahead of their siblings. These tests pin
 * that ordering, the indent/connector/gutter arithmetic and the pure helpers
 * extractText()/findVisibleParent() that share the module.
 */

import { describe, it, expect } from 'vitest';
import { extractText, findVisibleParent, flattenTree } from './flattenTree.js';
import type { SessionEntry, SessionTreeNode } from './flattenTree.js';

/** Leaf entry with no children. */
function leaf(id: string, parentId: string | null, type = 'message'): SessionTreeNode {
  return {
    entry: { id, type, parentId, message: { role: 'user', content: id } } as SessionEntry,
    children: [],
  };
}

/** Inner node with explicit children. */
function branch(id: string, parentId: string | null, children: SessionTreeNode[]): SessionTreeNode {
  return {
    entry: { id, type: 'message', parentId, message: { role: 'user', content: id } } as SessionEntry,
    children,
  };
}

/** Rows reduced to "id@indent" triples for order assertions. */
function shape(rows: ReturnType<typeof flattenTree>): Array<{ id: string; indent: number; last: boolean; connector: boolean; virtual: boolean }> {
  return rows.map((r) => ({
    id: r.node.entry.id,
    indent: r.indent,
    last: r.isLast,
    connector: r.showConnector,
    virtual: r.isVirtualRootChild,
  }));
}

describe('extractText', () => {
  it('returns a string content unchanged', () => {
    expect(extractText('plain')).toBe('plain');
    expect(extractText('')).toBe('');
  });

  it('concatenates the text blocks of an array content', () => {
    expect(extractText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('ab');
  });

  it('ignores blocks that are not text and empty text', () => {
    expect(extractText([{ type: 'image' }, null, 5, 'x'])).toBe('');
    expect(extractText([{ type: 'text' }])).toBe('');
    expect(extractText([{ type: 'text', text: 'a' }, { type: 'text' }])).toBe('a');
  });

  it('returns an empty string for non-string, non-array content', () => {
    expect(extractText(null)).toBe('');
    expect(extractText(undefined)).toBe('');
    expect(extractText(42)).toBe('');
    expect(extractText({ type: 'text', text: 'a' })).toBe('');
  });
});

describe('flattenTree - empty and single-root input', () => {
  it('returns no rows for no roots', () => {
    expect(flattenTree([], null)).toEqual([]);
    expect(flattenTree([], 'anything')).toEqual([]);
  });

  it('emits a single root row with no connector', () => {
    const rows = shape(flattenTree([leaf('a', null)], null));
    expect(rows).toEqual([{ id: 'a', indent: 0, last: true, connector: false, virtual: false }]);
  });

  it('marks a single root as last even when it is the active leaf', () => {
    const rows = flattenTree([leaf('a', null)], 'a');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.isLast).toBe(true);
    expect(rows[0]!.gutters).toEqual([]);
  });

  it('emits a lone child of one root at the root indent without a connector', () => {
    const rows = shape(flattenTree([branch('r', null, [leaf('c', 'r')])], null));
    expect(rows).toEqual([
      { id: 'r', indent: 0, last: true, connector: false, virtual: false },
      { id: 'c', indent: 0, last: true, connector: false, virtual: false },
    ]);
  });
});

describe('flattenTree - multiple roots', () => {
  it('indents every root by one and marks it as a virtual root child', () => {
    const rows = flattenTree([leaf('a', null), leaf('b', null)], null);
    expect(shape(rows)).toEqual([
      { id: 'a', indent: 1, last: false, connector: true, virtual: true },
      { id: 'b', indent: 1, last: true, connector: true, virtual: true },
    ]);
    // Virtual root children suppress their own connector, hence no gutters.
    for (const row of rows) {
      expect(row.gutters).toEqual([]);
      expect(row.showConnector).toBe(true);
      expect(row.isVirtualRootChild).toBe(true);
    }
  });

  it('promotes the root that contains the active leaf', () => {
    const rows = shape(flattenTree([leaf('a', null), branch('b', null, [leaf('b1', 'b')])], 'b1'));
    expect(rows.map((r) => r.id)).toEqual(['b', 'b1', 'a']);
    expect(rows[0]).toMatchObject({ id: 'b', indent: 1, last: false, virtual: true });
    expect(rows[1]).toMatchObject({ id: 'b1', indent: 2, last: true, connector: false, virtual: false });
    expect(rows[2]).toMatchObject({ id: 'a', indent: 1, last: true, virtual: true });
  });

  it('keeps the relative order of roots that do not contain the leaf', () => {
    const rows = flattenTree([leaf('a', null), leaf('b', null), leaf('rc', null)], 'rc');
    expect(rows.map((r) => r.node.entry.id)).toEqual(['rc', 'a', 'b']);
  });

  it('leaves a single-root tree unindented', () => {
    const rows = flattenTree([branch('a', null, [leaf('a1', 'a')])], null);
    expect(rows.map((r) => `${r.node.entry.id}@${r.indent}`)).toEqual(['a@0', 'a1@0']);
    expect(rows.every((r) => !r.isVirtualRootChild)).toBe(true);
  });
});

describe('flattenTree - nesting and indentation', () => {
  /** r -> [c1 -> [g1, g2], c2 -> [g3]] */
  const nested = () =>
    branch('r', null, [
      branch('c1', 'r', [leaf('g1', 'c1'), leaf('g2', 'c1')]),
      branch('c2', 'r', [leaf('g3', 'c2')]),
    ]);

  it('indents one level per branching level', () => {
    const rows = flattenTree([nested()], 'g1');
    expect(shape(rows)).toEqual([
      { id: 'r', indent: 0, last: true, connector: false, virtual: false },
      { id: 'c1', indent: 1, last: false, connector: true, virtual: false },
      { id: 'g1', indent: 2, last: false, connector: true, virtual: false },
      { id: 'g2', indent: 2, last: true, connector: true, virtual: false },
      { id: 'c2', indent: 1, last: true, connector: true, virtual: false },
      { id: 'g3', indent: 2, last: true, connector: false, virtual: false },
    ]);
  });

  it('emits a gutter per open branch above the row', () => {
    const rows = flattenTree([nested()], 'g1');
    // c1 is not the last child of r, so its gutter stays open on both leaves.
    expect(rows[2]!.gutters).toEqual([{ position: 0, show: true }]);
    expect(rows[3]!.gutters).toEqual([{ position: 0, show: true }]);
  });

  it('closes the gutter of a last branch', () => {
    const rows = flattenTree([nested()], 'g3');
    // g3 hangs off c2, the last child of r: its gutter is drawn closed.
    expect(rows[4]!.gutters).toEqual([{ position: 0, show: false }]);
    // The levels above still carry an open gutter from c1.
    expect(rows[2]!.gutters).toEqual([{ position: 0, show: true }]);
  });

  it('keeps a single-child chain at one indent level', () => {
    const rows = flattenTree([branch('r', null, [branch('c', 'r', [branch('d', 'c', [leaf('e', 'd')])])])], 'e');
    expect(shape(rows)).toEqual([
      { id: 'r', indent: 0, last: true, connector: false, virtual: false },
      { id: 'c', indent: 0, last: true, connector: false, virtual: false },
      { id: 'd', indent: 0, last: true, connector: false, virtual: false },
      { id: 'e', indent: 0, last: true, connector: false, virtual: false },
    ]);
  });

  it('marks only the last sibling of a branching node as last', () => {
    const rows = flattenTree([branch('r', null, [leaf('c1', 'r'), leaf('c2', 'r'), leaf('c3', 'r')])], null);
    expect(shape(rows).map((r) => `${r.id}:${r.last}`)).toEqual(['r:true', 'c1:false', 'c2:false', 'c3:true']);
    // Children of a non-connecting root carry no gutter.
    for (const row of rows) expect(row.gutters).toEqual([]);
  });

  it('promotes a middle child that holds the active leaf', () => {
    const rows = flattenTree([branch('r', null, [leaf('c3', 'r'), leaf('c2', 'r'), leaf('c1', 'r')])], 'c1');
    expect(rows.map((r) => r.node.entry.id)).toEqual(['r', 'c1', 'c3', 'c2']);
    expect(rows[1]!.isLast).toBe(false);
    expect(rows[3]!.isLast).toBe(true);
  });

  it('emits rows depth-first, children before later siblings', () => {
    const rows = flattenTree(
      [branch('r', null, [branch('a', 'r', [leaf('b', 'a'), branch('c', 'a', [leaf('d', 'c')])])])],
      'd',
    );
    expect(rows.map((r) => r.node.entry.id)).toEqual(['r', 'a', 'c', 'd', 'b']);
    expect(rows[3]!.indent).toBe(2);
    expect(rows[4]!.indent).toBe(1);
  });

  it('treats a missing active leaf as "no active branch"', () => {
    const rows = flattenTree([branch('r', null, [leaf('c1', 'r'), leaf('c2', 'r')])], 'nope');
    expect(rows.map((r) => r.node.entry.id)).toEqual(['r', 'c1', 'c2']);
    expect(rows[1]!.isLast).toBe(false);
  });
});

describe('flattenTree - message entries', () => {
  it('records tool calls from assistant message content', () => {
    const assistant: SessionTreeNode = {
      entry: {
        id: 'm1',
        type: 'message',
        parentId: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'thinking' },
            { type: 'toolCall', id: 'tc1' },
            { type: 'toolCall', id: 'tc2', name: 'read', arguments: { path: 'p' } },
            { type: 'toolCall', name: 'read', arguments: { path: 'q' } },
            { type: 'toolCall' },
          ],
        },
      } as unknown as SessionEntry,
      children: [],
    };
    const rows = flattenTree([assistant], null);
    expect(rows.map((r) => r.node.entry.id)).toEqual(['m1']);
  });

  it('skips tool-call blocks of non-assistant messages', () => {
    const entry: SessionTreeNode = {
      entry: {
        id: 'm2',
        type: 'toolResult',
        parentId: null,
        message: { role: 'tool', content: [{ type: 'toolCall', id: 'zz', name: 'x', arguments: {} }] },
      } as unknown as SessionEntry,
      children: [],
    };
    expect(flattenTree([entry], null).map((r) => r.node.entry.id)).toEqual(['m2']);
  });

  it('skips assistant messages whose content is not an array', () => {
    const entry: SessionTreeNode = {
      entry: { id: 'm3', type: 'message', parentId: null, message: { role: 'assistant', content: 'plain' } } as unknown as SessionEntry,
      children: [],
    };
    expect(flattenTree([entry], null).map((r) => r.node.entry.id)).toEqual(['m3']);
  });

  it('returns the same node objects it was given', () => {
    const root = branch('r', null, [leaf('c', 'r')]);
    const rows = flattenTree([root], null);
    expect(rows[0]!.node).toBe(root);
    expect(rows[1]!.node).toBe(root.children[0]);
  });
});

describe('findVisibleParent', () => {
  const tree = branch('r', null, [branch('a', 'r', [leaf('a1', 'a'), leaf('a2', 'a')]), branch('b', 'r', [leaf('b1', 'b')])]);
  const all = flattenTree([tree], null);

  it('returns the direct parent when it is visible', () => {
    expect(findVisibleParent(all, all, 'a1')).toBe('a');
  });

  it('skips ancestors that are filtered out', () => {
    const visible = all.filter((f) => f.node.entry.id !== 'a');
    expect(findVisibleParent(all, visible, 'a1')).toBe('r');
  });

  it('returns the nearest visible ancestor of any depth', () => {
    const visible = all.filter((f) => f.node.entry.id === 'r');
    expect(findVisibleParent(all, visible, 'a1')).toBe('r');
  });

  it('returns null when no ancestor is visible', () => {
    const visible = all.filter((f) => !['a', 'r'].includes(f.node.entry.id));
    expect(findVisibleParent(all, visible, 'a1')).toBeNull();
  });

  it('returns null for an id that is not in the flat list', () => {
    expect(findVisibleParent(all, all, 'nope')).toBeNull();
  });

  it('walks the parent chain through the full list, not the visible one', () => {
    // b1's parent b is visible, so the hidden a/b siblings do not matter.
    const visible = all.filter((f) => f.node.entry.id === 'b' || f.node.entry.id === 'b1');
    expect(findVisibleParent(all, visible, 'b1')).toBe('b');
  });

  it('returns null when the entry has no parent', () => {
    expect(findVisibleParent(all, all, 'r')).toBeNull();
  });

  it('returns null for empty inputs', () => {
    expect(findVisibleParent([], [], 'a')).toBeNull();
    expect(findVisibleParent([], [], '')).toBeNull();
  });
});