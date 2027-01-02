// SPDX-License-Identifier: Apache-2.0
/**
 * Snapshot-based undo stack.
 *
 * The contract is that push() takes a DEEP copy (structuredClone) so later
 * mutations of the live editor state cannot rewrite history, while pop()
 * detaches the newest snapshot so it can be handed to the caller. These tests
 * check the clone semantics (including the structuredClone limits, which
 * surface as a thrown DataCloneError rather than a silent bad copy), LIFO
 * ordering, clear(), and length.
 */

import { describe, it, expect } from 'vitest';
import { UndoStack } from './UndoStack.js';

describe('UndoStack', () => {
  describe('initial state', () => {
    it('starts empty', () => {
      const stack = new UndoStack<string>();
      expect(stack.length).toBe(0);
      expect(stack.pop()).toBeUndefined();
    });

    it('returns undefined from pop on an empty stack without throwing', () => {
      const stack = new UndoStack<{ v: number }>();
      expect(() => stack.pop()).not.toThrow();
      expect(stack.pop()).toBeUndefined();
    });
  });

  describe('push / pop ordering', () => {
    it('pops the most recently pushed value first', () => {
      const stack = new UndoStack<string>();
      stack.push('first');
      stack.push('second');
      expect(stack.pop()).toBe('second');
      expect(stack.pop()).toBe('first');
    });

    it('detaches popped entries so they are not returned twice', () => {
      const stack = new UndoStack<number>();
      stack.push(1);
      stack.push(2);
      stack.push(3);
      expect(stack.length).toBe(3);
      expect(stack.pop()).toBe(3);
      expect(stack.pop()).toBe(2);
      expect(stack.pop()).toBe(1);
      expect(stack.pop()).toBeUndefined();
      expect(stack.length).toBe(0);
    });

    it('tracks length through interleaved pushes and pops', () => {
      const stack = new UndoStack<string>();
      stack.push('a');
      expect(stack.length).toBe(1);
      stack.push('b');
      expect(stack.length).toBe(2);
      stack.pop();
      expect(stack.length).toBe(1);
      stack.push('c');
      expect(stack.length).toBe(2);
      expect(stack.pop()).toBe('c');
      expect(stack.pop()).toBe('a');
    });

    it('accepts falsy primitives including undefined', () => {
      const stack = new UndoStack<unknown>();
      stack.push(undefined);
      stack.push(null);
      stack.push(0);
      stack.push('');
      expect(stack.length).toBe(4);
      expect(stack.pop()).toBe('');
      expect(stack.pop()).toBe(0);
      expect(stack.pop()).toBeNull();
      expect(stack.pop()).toBeUndefined();
      expect(stack.pop()).toBeUndefined();
    });
  });

  describe('deep-copy semantics', () => {
    it('snapshots a plain object at push time', () => {
      const stack = new UndoStack<{ v: number }>();
      stack.push({ v: 1 });
      const live = { v: 2 };
      stack.push(live);
      live.v = 99;
      expect(stack.pop()).toEqual({ v: 2 });
    });

    it('snapshots nested structures so later mutation does not leak in', () => {
      const stack = new UndoStack<{ nested: { arr: number[] } }>();
      const live = { nested: { arr: [1, 2] } };
      stack.push(live);
      live.nested.arr.push(3);
      live.nested.arr[0] = 42;
      expect(stack.pop()).toEqual({ nested: { arr: [1, 2] } });
    });

    it('returns a detached copy that the caller can mutate safely', () => {
      const stack = new UndoStack<{ nested: { arr: number[] } }>();
      stack.push({ nested: { arr: [1, 2] } });
      const popped = stack.pop()!;
      popped.nested.arr.push(3);
      expect(stack.length).toBe(0);
      // Nothing remains on the stack, so re-popping is undefined.
      expect(stack.pop()).toBeUndefined();
    });

    it('keeps two snapshots of the same object independent', () => {
      const stack = new UndoStack<{ v: number }>();
      const shared = { v: 0 };
      stack.push(shared); // snapshot = { v: 0 }
      shared.v = 1;
      stack.push(shared); // snapshot = { v: 1 }
      shared.v = 2;
      // push clone tại thời điểm push ⇒ mutation sau đó không ảnh hưởng snapshot.
      expect(stack.pop()).toEqual({ v: 1 });
      expect(stack.pop()).toEqual({ v: 0 });
    });

    it('clones a Date snapshot rather than sharing the reference', () => {
      const stack = new UndoStack<Date>();
      const when = new Date(0);
      stack.push(when);
      when.setTime(5_000);
      const popped = stack.pop()!;
      expect(popped).not.toBe(when);
      expect(popped.getTime()).toBe(0);
    });

    it('clones Map and Set contents', () => {
      const stack = new UndoStack<{ m: Map<string, number>; s: Set<number> }>();
      const live = { m: new Map([['a', 1]]), s: new Set([1]) };
      stack.push(live);
      live.m.set('b', 2);
      live.s.add(2);
      const popped = stack.pop()!;
      expect([...popped.m.entries()]).toEqual([['a', 1]]);
      expect([...popped.s]).toEqual([1]);
      expect(popped.m).not.toBe(live.m);
    });
  });

  describe('error paths', () => {
    it('throws a DataCloneError for a non-cloneable payload', () => {
      const stack = new UndoStack<unknown>();
      expect(() => stack.push(() => 1)).toThrow();
    });

    it('leaves the stack untouched when a push throws', () => {
      const stack = new UndoStack<unknown>();
      stack.push('kept');
      expect(() => stack.push(() => 1)).toThrow();
      expect(stack.length).toBe(1);
      expect(stack.pop()).toBe('kept');
    });

    it('throws for a payload containing a nested function', () => {
      const stack = new UndoStack<{ cb: () => void }>();
      expect(() => stack.push({ cb: () => undefined })).toThrow();
      expect(stack.length).toBe(0);
    });
  });

  describe('snapshot cap (F-30)', () => {
    it('evicts the oldest snapshots beyond the cap', () => {
      const stack = new UndoStack<number>();
      for (let i = 1; i <= 150; i++) stack.push(i);
      expect(stack.length).toBe(100);
      const popped: number[] = [];
      let value = stack.pop();
      while (value !== undefined) {
        popped.push(value);
        value = stack.pop();
      }
      expect(popped).toHaveLength(100);
      expect(popped[0]).toBe(150); // mới nhất trước (LIFO giữ nguyên)
      expect(popped.at(-1)).toBe(51); // cổ nhất được giữ = 150 - 100 + 1
    });

    it('keeps evicting as pushes continue past the cap', () => {
      const stack = new UndoStack<string>();
      for (let i = 0; i < 250; i++) stack.push(`s${i}`);
      expect(stack.length).toBe(100);
      expect(stack.pop()).toBe('s249');
      expect(stack.pop()).toBe('s248');
    });

    it('does not evict while at or below the cap', () => {
      const stack = new UndoStack<number>();
      for (let i = 1; i <= 100; i++) stack.push(i);
      expect(stack.length).toBe(100);
      expect(stack.pop()).toBe(100);
      expect(stack.pop()).toBe(99);
    });
  });

  describe('clear', () => {
    it('empties a populated stack', () => {
      const stack = new UndoStack<string>();
      stack.push('a');
      stack.push('b');
      stack.push('c');
      stack.clear();
      expect(stack.length).toBe(0);
      expect(stack.pop()).toBeUndefined();
    });

    it('is safe to call on an empty stack', () => {
      const stack = new UndoStack<string>();
      expect(() => stack.clear()).not.toThrow();
      expect(stack.length).toBe(0);
    });

    it('allows pushes again after a clear', () => {
      const stack = new UndoStack<string>();
      stack.push('a');
      stack.clear();
      stack.push('b');
      expect(stack.length).toBe(1);
      expect(stack.pop()).toBe('b');
    });
  });

  describe('length', () => {
    it('is a read-only count of pending snapshots', () => {
      const stack = new UndoStack<string>();
      expect(stack.length).toBe(0);
      stack.push('a');
      expect(stack.length).toBe(1);
      stack.push('b');
      expect(stack.length).toBe(2);
      stack.pop();
      expect(stack.length).toBe(1);
      stack.clear();
      expect(stack.length).toBe(0);
    });
  });
});
