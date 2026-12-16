// SPDX-License-Identifier: Apache-2.0
/**
 * Word-boundary cursor movement (findWordBackward / findWordForward).
 *
 * Both functions lean on Intl.Segmenter (word granularity) plus a punctuation
 * class, so the interesting behaviour is in the *transitions* between segments
 * kinds: whitespace runs are skipped, word-like segments stop at their first
 * (forward) or last (backward) punctuation boundary, and non-word runs
 * (punctuation, symbols) are consumed whole. These tests pin each of those
 * transitions, plus the guards (cursor <= 0 / cursor >= length) and the
 * out-of-range cursor behaviour.
 */

import { describe, it, expect } from 'vitest';
import { findWordBackward, findWordForward } from './WordNavigation.js';

describe('findWordBackward', () => {
  describe('guards and empty input', () => {
    it('returns 0 when the cursor is already at the start', () => {
      expect(findWordBackward('hello', 0)).toBe(0);
    });

    it('returns 0 for a negative cursor', () => {
      expect(findWordBackward('hello', -5)).toBe(0);
    });

    it('returns 0 for empty text with cursor 0', () => {
      expect(findWordBackward('', 0)).toBe(0);
    });

    it('returns the cursor unchanged for empty text with a positive cursor', () => {
      // Đã sửa: clamp cursor về text.length (0 cho chuỗi rỗng) như findWordForward.
      expect(findWordBackward('', 3)).toBe(0);
    });
  });

  describe('plain words', () => {
    it('jumps to the start of a single word from its end', () => {
      expect(findWordBackward('hello', 5)).toBe(0);
    });

    it('jumps to the start of the word when the cursor is inside it', () => {
      expect(findWordBackward('hello', 2)).toBe(0);
      expect(findWordBackward('hello', 1)).toBe(0);
    });

    it('jumps to the start of the last word of two', () => {
      expect(findWordBackward('hello world', 11)).toBe(6);
    });

    it('crosses a single space to reach the previous word', () => {
      // Cursor right after the space: the space is skipped, "hello" consumed.
      expect(findWordBackward('hello world', 6)).toBe(0);
    });

    it('stays at the word start when the cursor already sits on it', () => {
      expect(findWordBackward('hello world', 5)).toBe(0);
    });

    it('subtracts only the last word when the cursor is past the end', () => {
      // Đã sửa: cursor được clamp về text.length trước khi tính (11), rồi
      // lùi qua từ cuối ("world", 5) ⇒ 6. Không còn trả 95 lạc rang ngoài chuỗi.
      expect(findWordBackward('hello world', 100)).toBe(6);
    });
  });

  describe('whitespace runs', () => {
    it('skips a run of spaces and lands on the preceding word', () => {
      // "hello   wor" -> last segment "wor" is word-like (3 columns back).
      expect(findWordBackward('hello   world', 11)).toBe(8);
    });

    it('lands on 0 when the cursor sits just after the run', () => {
      expect(findWordBackward('hello   world', 8)).toBe(0);
    });

    it('ignores leading whitespace when the cursor is past the word', () => {
      expect(findWordBackward('  lead', 6)).toBe(2);
    });

    it('collapses a whitespace-only string to 0', () => {
      expect(findWordBackward('   ', 3)).toBe(0);
    });

    it('keeps trailing whitespace as part of the consumed run', () => {
      expect(findWordBackward('ab   ', 5)).toBe(0);
    });
  });

  describe('punctuation boundaries', () => {
    it('stops after the last punctuation inside a word-like segment', () => {
      // "foo.bar" is a single word-like segment; "." is at index 3, so the
      // cursor moves to just after the dot.
      expect(findWordBackward('foo.bar', 7)).toBe(4);
    });

    it('consumes a trailing punctuation segment before the word', () => {
      // "foo." segments as ["foo" (word), "." (non-word)] -> the dot is eaten
      // and the function returns immediately (no further word subtraction).
      expect(findWordBackward('foo.bar', 4)).toBe(3);
    });

    it('moves through the word when the cursor is before the punctuation', () => {
      expect(findWordBackward('foo.bar', 3)).toBe(0);
      expect(findWordBackward('foo.bar', 1)).toBe(0);
    });

    it('consumes a punctuation-only tail', () => {
      expect(findWordBackward('end.', 4)).toBe(3);
    });

    it('consumes a run of leading dots as non-word segments', () => {
      expect(findWordBackward('...dots', 7)).toBe(3);
    });

    it('collapses a punctuation-only string to 0', () => {
      expect(findWordBackward('...', 3)).toBe(0);
    });

    it('handles comma + space between words', () => {
      // Cursor at end: "bar" is the last word-like segment (3 back).
      expect(findWordBackward('foo, bar', 8)).toBe(5);
      // Cursor inside "bar": still lands on the start of "bar".
      expect(findWordBackward('foo, bar', 7)).toBe(5);
      // Cursor after ", ": the space and the comma are both consumed.
      expect(findWordBackward('foo, bar', 5)).toBe(3);
    });

    it('handles parentheses around a word', () => {
      expect(findWordBackward('(paren)', 6)).toBe(1);
    });

    it('stops after the exclamation of the previous word', () => {
      // 'hello! world'.length = 12; cursor 13 được clamp về 12 rồi lùi ⇒ 7.
      expect(findWordBackward('hello! world', 13)).toBe(7);
    });

    it('treats inner hyphens and underscores as word characters', () => {
      // "a-b c_" -> word-like segments are "a", "b", "c_". Cursor 7 clamp về 6
      // (độ dài chuỗi) rồi lùi qua "c_" ⇒ 4.
      expect(findWordBackward('a-b c_', 7)).toBe(4);
      expect(findWordBackward('a-b c_', 6)).toBe(4);
      expect(findWordBackward('a-b c_', 5)).toBe(4);
      // Cursor at the space: the space is dropped, then "b" (1 column).
      expect(findWordBackward('a-b c_', 4)).toBe(2);
      expect(findWordBackward('a-b c_', 3)).toBe(2);
    });

    it('stops after the last bang of a punctuation run inside a word', () => {
      expect(findWordBackward('foo!!!bar', 9)).toBe(6);
    });
  });

  describe('non-ASCII text', () => {
    it('treats accented letters as one code unit', () => {
      expect(findWordBackward('café x', 6)).toBe(5);
    });

    it('treats CJK runs as word-like segments', () => {
      // "中文 测试" segments as ["中文", " ", "测试"]; the last run is 2 units.
      expect(findWordBackward('中文 测试', 5)).toBe(3);
    });

    it('handles a cursor that splits a surrogate pair', () => {
      // Cursor 1 lands between the surrogate halves: the lone surrogate is a
      // non-word, non-whitespace segment and is consumed (1 unit).
      expect(findWordBackward('😀x', 1)).toBe(0);
    });

    it('stops before a non-word emoji segment', () => {
      // "😀" is not word-like, so it is consumed whole (2 units) and the
      // function returns without touching the preceding "a".
      expect(findWordBackward('a😀b', 3)).toBe(1);
    });
  });

  describe('invariants', () => {
    it('never moves the cursor forward', () => {
      const text = 'foo, bar baz';
      for (let cursor = 0; cursor <= text.length; cursor++) {
        expect(findWordBackward(text, cursor)).toBeLessThanOrEqual(cursor);
      }
    });

    it('never returns a negative position for an in-range cursor', () => {
      const text = 'foo, bar baz';
      for (let cursor = 0; cursor <= text.length; cursor++) {
        expect(findWordBackward(text, cursor)).toBeGreaterThanOrEqual(0);
      }
    });

    it('reaches 0 when called repeatedly', () => {
      const text = 'foo, bar';
      let cursor = text.length;
      for (let step = 0; step < 10 && cursor > 0; step++) {
        cursor = findWordBackward(text, cursor);
      }
      expect(cursor).toBe(0);
    });
  });
});

describe('findWordForward', () => {
  describe('guards and empty input', () => {
    it('returns the text length when the cursor is at the end', () => {
      expect(findWordForward('hello', 5)).toBe(5);
    });

    it('returns the text length when the cursor is past the end', () => {
      expect(findWordForward('hello world', 100)).toBe(11);
    });

    it('returns 0 for empty text', () => {
      expect(findWordForward('', 0)).toBe(0);
    });

    it('returns 0 for empty text with an out-of-range cursor', () => {
      expect(findWordForward('', 3)).toBe(0);
    });
  });

  describe('plain words', () => {
    it('jumps to the end of a single word', () => {
      expect(findWordForward('hello', 0)).toBe(5);
    });

    it('jumps to the end of the first of two words', () => {
      expect(findWordForward('hello world', 0)).toBe(5);
    });

    it('skips the space and jumps to the end of the next word', () => {
      expect(findWordForward('hello world', 5)).toBe(11);
    });

    it('jumps to the end of the word under the cursor', () => {
      expect(findWordForward('hello world', 6)).toBe(11);
    });

    it('skips a run of spaces and lands at the end of the next word', () => {
      expect(findWordForward('hello   world', 5)).toBe(13);
    });

    it('returns the end of the text when only whitespace remains', () => {
      expect(findWordForward('ab   ', 2)).toBe(5);
      expect(findWordForward('  lead', 0)).toBe(6);
      expect(findWordForward('   ', 0)).toBe(3);
    });
  });

  describe('punctuation boundaries', () => {
    it('stops before the first punctuation inside a word-like segment', () => {
      expect(findWordForward('foo.bar', 0)).toBe(3);
    });

    it('consumes a leading punctuation segment then stops inside the word', () => {
      // ".bar" -> the dot is consumed (1), then "bar" is word-like with no
      // punctuation before it, so the cursor lands on its end.
      expect(findWordForward('foo.bar', 3)).toBe(4);
    });

    it('jumps to the end of the word once the cursor is past the dot', () => {
      expect(findWordForward('foo.bar', 4)).toBe(7);
    });

    it('stops before a comma between words', () => {
      expect(findWordForward('foo, bar', 0)).toBe(3);
    });

    it('consumes a comma then stops before the space', () => {
      expect(findWordForward('foo, bar', 3)).toBe(4);
    });

    it('skips the space and jumps to the end of the second word', () => {
      expect(findWordForward('foo, bar', 4)).toBe(8);
    });

    it('consumes a run of leading dots', () => {
      expect(findWordForward('...dots', 0)).toBe(3);
      expect(findWordForward('...', 0)).toBe(3);
    });

    it('consumes a leading open parenthesis', () => {
      expect(findWordForward('(paren)', 0)).toBe(1);
    });

    it('stops before the exclamation of the first word', () => {
      expect(findWordForward('hello! world', 0)).toBe(5);
    });

    it('treats inner hyphens and underscores as word characters', () => {
      expect(findWordForward('a-b c_', 0)).toBe(1);
      // Cursor on the hyphen: the hyphen is a non-word segment and is eaten,
      // then "b" (word-like, no punctuation) takes the cursor to its end.
      expect(findWordForward('a-b c_', 2)).toBe(3);
      // Cursor on the space: whitespace skipped, "c_" consumed.
      expect(findWordForward('a-b c_', 3)).toBe(6);
      expect(findWordForward('a-b c_', 4)).toBe(6);
    });

    it('stops before an inner punctuation run', () => {
      expect(findWordForward('foo!!!bar', 0)).toBe(3);
    });

    it('handles a space-padded punctuation separator', () => {
      expect(findWordForward('a . b', 0)).toBe(1);
      expect(findWordForward('a . b', 2)).toBe(3);
    });
  });

  describe('non-ASCII text', () => {
    it('treats accented letters as one code unit', () => {
      expect(findWordForward('café x', 0)).toBe(4);
    });

    it('treats CJK runs as word-like segments', () => {
      expect(findWordForward('中文 测试', 0)).toBe(2);
      expect(findWordForward('中文 测试', 2)).toBe(5);
      expect(findWordForward('中文 测试', 3)).toBe(5);
    });

    it('consumes a non-word emoji segment and stops inside the next word', () => {
      expect(findWordForward('😀x', 0)).toBe(2);
    });

    it('stops at the end of the word before a non-word emoji', () => {
      expect(findWordForward('a😀b', 0)).toBe(1);
    });
  });

  describe('invariants', () => {
    it('never moves the cursor backward', () => {
      const text = 'foo, bar baz';
      for (let cursor = 0; cursor <= text.length; cursor++) {
        expect(findWordForward(text, cursor)).toBeGreaterThanOrEqual(cursor);
      }
    });

    it('never returns a position past the text length for an in-range cursor', () => {
      const text = 'foo, bar baz';
      for (let cursor = 0; cursor <= text.length; cursor++) {
        expect(findWordForward(text, cursor)).toBeLessThanOrEqual(text.length);
      }
    });

    it('reaches the text length when called repeatedly', () => {
      const text = 'foo, bar';
      let cursor = 0;
      for (let step = 0; step < 10 && cursor < text.length; step++) {
        cursor = findWordForward(text, cursor);
      }
      expect(cursor).toBe(text.length);
    });
  });
});

describe('backward/forward symmetry', () => {
  it('moves forward and back to the same position on a simple word', () => {
    const text = 'hello';
    const forward = findWordForward(text, 0);
    expect(forward).toBe(5);
    expect(findWordBackward(text, forward)).toBe(0);
  });

  it('agrees on a punctuation boundary', () => {
    const text = 'foo.bar';
    expect(findWordForward(text, 0)).toBe(3);
    expect(findWordBackward(text, findWordForward(text, 0))).toBe(0);
  });
});
