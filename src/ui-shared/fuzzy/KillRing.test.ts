// SPDX-License-Identifier: Apache-2.0
/**
 * Emacs-style kill ring.
 *
 * The ring has exactly three behaviours worth pinning: push (which either
 * appends a new entry or *accumulates* into the most recent one, prepending or
 * appending depending on the kill direction), peek (a non-destructive read of
 * the newest entry) and rotate (the yank-pop cycle). The empty-payload guard
 * and the single-entry rotate guard are the edge cases that make the ring
 * usable from a real text editor.
 */

import { describe, it, expect } from 'vitest';
import { KillRing } from './KillRing.js';

describe('KillRing', () => {
  describe('push', () => {
    it('starts empty', () => {
      const ring = new KillRing();
      expect(ring.length).toBe(0);
      expect(ring.peek()).toBeUndefined();
    });

    it('appends a new entry for a plain kill', () => {
      const ring = new KillRing();
      ring.push('first', { prepend: false });
      expect(ring.length).toBe(1);
      expect(ring.peek()).toBe('first');
    });

    it('ignores an empty payload', () => {
      const ring = new KillRing();
      ring.push('', { prepend: false });
      expect(ring.length).toBe(0);
      expect(ring.peek()).toBeUndefined();
    });

    it('ignores an empty payload even when accumulating', () => {
      const ring = new KillRing();
      ring.push('keep', { prepend: false });
      ring.push('', { prepend: false, accumulate: true });
      expect(ring.length).toBe(1);
      expect(ring.peek()).toBe('keep');
    });

    it('appends to the most recent entry when accumulating forward', () => {
      const ring = new KillRing();
      ring.push('foo', { prepend: false });
      ring.push('bar', { prepend: false, accumulate: true });
      expect(ring.length).toBe(1);
      expect(ring.peek()).toBe('foobar');
    });

    it('prepends to the most recent entry when accumulating backward', () => {
      const ring = new KillRing();
      ring.push('bar', { prepend: false });
      ring.push('foo', { prepend: true, accumulate: true });
      expect(ring.length).toBe(1);
      expect(ring.peek()).toBe('foobar');
    });

    it('starts a fresh entry when accumulating on an empty ring', () => {
      const ring = new KillRing();
      ring.push('only', { prepend: false, accumulate: true });
      expect(ring.length).toBe(1);
      expect(ring.peek()).toBe('only');
    });

    it('does not prepend onto undefined when the ring is empty', () => {
      const ring = new KillRing();
      ring.push('only', { prepend: true, accumulate: true });
      expect(ring.peek()).toBe('only');
      expect(ring.peek()).not.toContain('undefined');
    });

    it('keeps accumulating across three consecutive kills', () => {
      const ring = new KillRing();
      ring.push('a', { prepend: false });
      ring.push('b', { prepend: false, accumulate: true });
      ring.push('c', { prepend: false, accumulate: true });
      expect(ring.length).toBe(1);
      expect(ring.peek()).toBe('abc');
    });

    it('accumulates in both directions when prepending and appending alternate', () => {
      const ring = new KillRing();
      ring.push('mid', { prepend: false });
      ring.push('end', { prepend: false, accumulate: true });
      ring.push('start', { prepend: true, accumulate: true });
      expect(ring.peek()).toBe('startmidend');
    });

    it('creates a separate entry after a non-accumulating kill', () => {
      const ring = new KillRing();
      ring.push('one', { prepend: false });
      ring.push('two', { prepend: false });
      expect(ring.length).toBe(2);
      expect(ring.peek()).toBe('two');
    });

    it('accumulates onto the newest entry only, leaving older entries intact', () => {
      const ring = new KillRing();
      ring.push('one', { prepend: false });
      ring.push('two', { prepend: false });
      ring.push('!', { prepend: false, accumulate: true });
      expect(ring.length).toBe(2);
      expect(ring.peek()).toBe('two!');
      ring.rotate();
      expect(ring.peek()).toBe('one');
    });
  });

  describe('peek', () => {
    it('returns undefined on an empty ring without creating an entry', () => {
      const ring = new KillRing();
      expect(ring.peek()).toBeUndefined();
      expect(ring.length).toBe(0);
    });

    it('does not mutate the ring', () => {
      const ring = new KillRing();
      ring.push('a', { prepend: false });
      ring.push('b', { prepend: false });
      expect(ring.peek()).toBe('b');
      expect(ring.peek()).toBe('b');
      expect(ring.peek()).toBe('b');
      expect(ring.length).toBe(2);
    });
  });

  describe('rotate', () => {
    it('is a no-op on an empty ring', () => {
      const ring = new KillRing();
      ring.rotate();
      expect(ring.length).toBe(0);
      expect(ring.peek()).toBeUndefined();
    });

    it('is a no-op with a single entry', () => {
      const ring = new KillRing();
      ring.push('solo', { prepend: false });
      ring.rotate();
      expect(ring.length).toBe(1);
      expect(ring.peek()).toBe('solo');
    });

    it('moves the newest entry to the front with two entries', () => {
      const ring = new KillRing();
      ring.push('a', { prepend: false });
      ring.push('b', { prepend: false });
      ring.rotate();
      expect(ring.peek()).toBe('a');
    });

    it('cycles back to the original head after a full rotation', () => {
      const ring = new KillRing();
      ring.push('a', { prepend: false });
      ring.push('b', { prepend: false });
      ring.push('c', { prepend: false });
      expect(ring.peek()).toBe('c');
      ring.rotate();
      expect(ring.peek()).toBe('b');
      ring.rotate();
      expect(ring.peek()).toBe('a');
      ring.rotate();
      expect(ring.peek()).toBe('c');
    });

    it('preserves every entry across repeated rotations', () => {
      const ring = new KillRing();
      ring.push('a', { prepend: false });
      ring.push('b', { prepend: false });
      ring.push('c', { prepend: false });
      const seen = new Set<string>();
      for (let i = 0; i < 3; i++) {
        seen.add(ring.peek()!);
        ring.rotate();
      }
      expect(seen).toEqual(new Set(['a', 'b', 'c']));
      expect(ring.length).toBe(3);
    });

    it('rotates entries that were built by accumulation', () => {
      const ring = new KillRing();
      ring.push('x', { prepend: false });
      ring.push('y', { prepend: false, accumulate: true });
      ring.push('z', { prepend: false });
      expect(ring.peek()).toBe('z');
      ring.rotate();
      expect(ring.peek()).toBe('xy');
    });
  });

  describe('length', () => {
    it('tracks the number of distinct entries, not characters', () => {
      const ring = new KillRing();
      expect(ring.length).toBe(0);
      ring.push('aaaa', { prepend: false });
      expect(ring.length).toBe(1);
      ring.push('bbbb', { prepend: false });
      expect(ring.length).toBe(2);
    });
  });
});
