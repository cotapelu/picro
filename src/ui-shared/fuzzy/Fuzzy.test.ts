// SPDX-License-Identifier: Apache-2.0
/**
 * Fuzzy matching and ranking.
 *
 * fuzzyMatch() requires every query character to appear in order, then scores
 * the found positions: consecutive runs and word starts are rewarded, late and
 * spread-out matches are punished, and a query that letter/digit-swaps into the
 * text ("abc123" vs "123abc") still matches with a small penalty. fuzzyFilter()
 * ANDs whitespace/slash-separated tokens over the same scorer and returns the
 * survivors sorted best-first.
 */

import { describe, it, expect } from 'vitest';
import { fuzzyMatch, fuzzyFilter } from './Fuzzy.js';

describe('fuzzyMatch - matching', () => {
  it('matches an exact query', () => {
    expect(fuzzyMatch('abc', 'abc')).toEqual({ matches: true, score: expect.closeTo(-139.7, 5) });
  });

  it('matches a substring anywhere in the text', () => {
    const result = fuzzyMatch('abc', 'xxabcxx');
    expect(result.matches).toBe(true);
    expect(result.score).toBeCloseTo(-14.1, 5);
  });

  it('matches characters that are spread out', () => {
    const result = fuzzyMatch('abc', 'axbxc');
    expect(result.matches).toBe(true);
    expect(result.score).toBeCloseTo(-10.4, 5);
  });

  it('requires the query characters to appear in order', () => {
    expect(fuzzyMatch('cba', 'abc')).toEqual({ matches: false, score: 0 });
    expect(fuzzyMatch('acb', 'abc')).toEqual({ matches: false, score: 0 });
  });

  it('reports no match when a query character is absent', () => {
    expect(fuzzyMatch('xyz', 'abc')).toEqual({ matches: false, score: 0 });
  });

  it('rejects a query longer than the text', () => {
    expect(fuzzyMatch('abcd', 'abc')).toEqual({ matches: false, score: 0 });
  });

  it('matches any text for an empty query', () => {
    expect(fuzzyMatch('', 'abc')).toEqual({ matches: true, score: 0 });
    expect(fuzzyMatch('', '')).toEqual({ matches: true, score: 0 });
  });

  it('never matches an empty text with a non-empty query', () => {
    expect(fuzzyMatch('a', '')).toEqual({ matches: false, score: 0 });
  });

  it('is case-insensitive on both sides', () => {
    expect(fuzzyMatch('ABC', 'abc').matches).toBe(true);
    expect(fuzzyMatch('abc', 'ABC').matches).toBe(true);
    expect(fuzzyMatch('AbC', 'aBc').score).toBeCloseTo(fuzzyMatch('abc', 'abc').score, 5);
  });
});

describe('fuzzyMatch - scoring', () => {
  it('prefers an exact match over any other alignment', () => {
    expect(fuzzyMatch('abc', 'abc').score).toBeLessThan(fuzzyMatch('abc', 'xxabcxx').score);
    // An exact match takes a flat -100 bonus.
    expect(fuzzyMatch('abc', 'abc').score).toBeCloseTo(-139.7, 5);
    expect(fuzzyMatch('abc', 'abc123').score).toBeCloseTo(-39.7, 5);
  });

  it('prefers a match at the start of the text', () => {
    const atStart = fuzzyMatch('ab', 'ab').score;
    const later = fuzzyMatch('ab', 'xab').score;
    expect(atStart).toBeCloseTo(-124.9, 5);
    expect(later).toBeCloseTo(-4.7, 5);
    expect(atStart).toBeLessThan(later);
  });

  it('rewards a consecutive run', () => {
    const consecutive = fuzzyMatch('abc', 'xxabcxx').score;
    const spread = fuzzyMatch('abc', 'axbxc').score;
    expect(consecutive).toBeLessThan(spread);
    expect(consecutive).toBeCloseTo(-14.1, 5);
  });

  it('punishes gaps between matches', () => {
    const gapOne = fuzzyMatch('ab', 'a b').score;
    const gapThree = fuzzyMatch('ab', 'aXXXb').score;
    expect(gapOne).toBeCloseTo(-22.8, 5);
    expect(gapOne).toBeLessThan(gapThree);
  });

  it('rewards a match right after a separator', () => {
    const plain = fuzzyMatch('ab', 'ab').score;
    expect(fuzzyMatch('ab', 'a-b').score).toBeCloseTo(-22.8, 5);
    expect(fuzzyMatch('ab', 'a_b').score).toBeCloseTo(-22.8, 5);
    expect(fuzzyMatch('ab', 'a-b').score).toBeGreaterThan(plain);
  });

  it('takes the best alignment when the query repeats', () => {
    // "aa" over "aaa": the consecutive run scores better than the spread one.
    expect(fuzzyMatch('aa', 'aaa').score).toBeCloseTo(-24.9, 5);
    // A single "a" uses the first of the three occurrences.
    expect(fuzzyMatch('a', 'aaa').score).toBeCloseTo(-15, 5);
  });

  it('scores a late single-character match as slightly positive', () => {
    // The per-position bonus (i * 0.1) is the only term that rewards lateness,
    // and it is smaller than every penalty, so a one-character match far into
    // the text ends up positive - worse than any multi-character match.
    expect(fuzzyMatch('a', 'zazazazaz').score).toBeCloseTo(0.1, 5);
    expect(fuzzyMatch('ab', 'ab').score).toBeLessThan(fuzzyMatch('a', 'zazazazaz').score);
  });

  it('returns a score of zero for every non-match', () => {
    expect(fuzzyMatch('zz', 'abc').score).toBe(0);
    expect(fuzzyMatch('zz', '').score).toBe(0);
    expect(fuzzyMatch('abcd', 'abc').score).toBe(0);
  });
});

describe('fuzzyMatch - letter/digit swaps', () => {
  it('matches a letters-then-digits query against digits-then-letters text', () => {
    const result = fuzzyMatch('abc123', '123abc');
    expect(result.matches).toBe(true);
    expect(result.score).toBeCloseTo(-208.5, 5);
  });

  it('matches a digits-then-letters query against letters-then-digits text', () => {
    const result = fuzzyMatch('123abc', 'abc123');
    expect(result.matches).toBe(true);
    expect(result.score).toBeCloseTo(-208.5, 5);
  });

  it('prefers the direct match over the swapped one', () => {
    const direct = fuzzyMatch('abc123', 'abc123').score;
    const swapped = fuzzyMatch('abc123', '123abc').score;
    expect(direct).toBeLessThan(swapped);
    expect(direct).toBeCloseTo(-213.5, 5);
  });

  it('still applies the position score to a swapped match', () => {
    expect(fuzzyMatch('a1', '1a').matches).toBe(true);
    expect(fuzzyMatch('a1', '1a').score).toBeCloseTo(-119.9, 5);
    expect(fuzzyMatch('abc123', 'abc-123').matches).toBe(true);
  });

  it('falls back to the plain result when the swapped text does not match', () => {
    expect(fuzzyMatch('abc123', 'xyz')).toEqual({ matches: false, score: 0 });
    expect(fuzzyMatch('abc123', '123xyz')).toEqual({ matches: false, score: 0 });
  });

  it('does not attempt a swap for queries that are not letter/digit pairs', () => {
    // Pure letters, pure digits or mixed punctuation never reach the swap branch.
    expect(fuzzyMatch('abc', 'abc123').matches).toBe(true);
    expect(fuzzyMatch('123', 'abc123').matches).toBe(true);
    expect(fuzzyMatch('a-b', 'a-b').matches).toBe(true);
    expect(fuzzyMatch('12a-b3', 'anything')).toEqual({ matches: false, score: 0 });
  });
});

describe('fuzzyFilter', () => {
  const texts = (list: string[]) => fuzzyFilter(list, 'ab', (t) => t);

  it('returns the input untouched for an empty or whitespace query', () => {
    const items = ['a', 'b'];
    expect(fuzzyFilter(items, '', (t) => t)).toBe(items);
    expect(fuzzyFilter(items, '   ', (t) => t)).toBe(items);
    expect(fuzzyFilter(items, '\t\n', (t) => t)).toBe(items);
  });

  it('returns the input untouched for a query of separators only', () => {
    const items = ['a', 'b'];
    expect(fuzzyFilter(items, '/', (t) => t)).toBe(items);
    expect(fuzzyFilter(items, ' / ', (t) => t)).toBe(items);
  });

  it('keeps only items that match the query', () => {
    expect(texts(['abc', 'abd', 'xyz'])).toEqual(['abc', 'abd']);
  });

  it('splits the query on whitespace and slashes', () => {
    const items = ['src/a.ts', 'src/b.ts', 'lib/c.ts'];
    expect(fuzzyFilter(items, 'src/a', (t) => t)).toEqual(['src/a.ts']);
    expect(fuzzyFilter(items, 'src / a', (t) => t)).toEqual(['src/a.ts']);
  });

  it('requires every token to match', () => {
    expect(fuzzyFilter(['foo bar', 'foo baz'], 'foo zzz', (t) => t)).toEqual([]);
    expect(fuzzyFilter(['foo bar', 'bar foo', 'baz'], 'foo bar', (t) => t)).toEqual(['foo bar', 'bar foo']);
  });

  it('ignores runs of separators between tokens', () => {
    expect(fuzzyFilter(['foo bar', 'baz'], 'foo   bar', (t) => t)).toEqual(['foo bar']);
    expect(fuzzyFilter(['a/b', 'c'], 'a//b', (t) => t)).toEqual(['a/b']);
  });

  it('sorts the survivors best-first', () => {
    expect(fuzzyFilter(['xabcx', 'abc', 'a-b-c'], 'abc', (t) => t)).toEqual(['abc', 'a-b-c', 'xabcx']);
    expect(fuzzyFilter(['abcx', 'abc'], 'abc', (t) => t)).toEqual(['abc', 'abcx']);
  });

  it('is deterministic and stable for equal scores', () => {
    const first = fuzzyFilter(['abc', 'abd'], 'ab', (t) => t);
    const second = fuzzyFilter(['abc', 'abd'], 'ab', (t) => t);
    expect(second).toEqual(first);
    // Both items score identically, so the input order is preserved.
    expect(fuzzyFilter(['abc', 'abd'], 'ab', (t) => t)).toEqual(['abc', 'abd']);
  });

  it('ranks a substring over a scattered match', () => {
    const ranked = fuzzyFilter(['axbxcx', 'abc'], 'abc', (t) => t);
    expect(ranked).toEqual(['abc', 'axbxcx']);
  });

  it('uses the getText accessor for scoring', () => {
    const items = [{ label: 'alpha' }, { label: 'beta' }];
    expect(fuzzyFilter(items, 'alp', (i) => i.label)).toEqual([{ label: 'alpha' }]);
    expect(fuzzyFilter(items, 'zzz', (i) => i.label)).toEqual([]);
  });

  it('drops items whose text is empty when the query is not', () => {
    expect(fuzzyFilter(['x'], 'a', () => '')).toEqual([]);
    expect(fuzzyFilter(['x'], 'a', () => 'abc')).toEqual(['x']);
  });

  it('returns an empty array when nothing matches', () => {
    expect(fuzzyFilter(['aaa', 'bbb'], 'ccc', (t) => t)).toEqual([]);
    expect(fuzzyFilter([], 'abc', (t) => t)).toEqual([]);
  });

  it('does not mutate the input array', () => {
    const items = ['b', 'a'];
    const snapshot = [...items];
    fuzzyFilter(items, 'a', (t) => t);
    expect(items).toEqual(snapshot);
  });
});