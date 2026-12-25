// Tests for highlightSearch — pure search highlighting.
import { describe, it, expect } from 'vitest';
import { highlightSearch } from './highlightSearch.js';

describe('highlightSearch', () => {
  it('returns empty for empty query', () => {
    expect(highlightSearch(['hello world'], '')).toEqual([]);
    expect(highlightSearch(['hello world'], '   ')).toEqual([]);
  });

  it('returns empty when no lines', () => {
    expect(highlightSearch([], 'hello')).toEqual([]);
  });

  it('finds single match', () => {
    const result = highlightSearch(['hello world'], 'world');
    expect(result).toEqual([{ row: 0, startCol: 6, endCol: 11 }]);
  });

  it('finds multiple matches on same line', () => {
    const result = highlightSearch(['aaa aaa'], 'aa');
    expect(result).toEqual([
      { row: 0, startCol: 0, endCol: 2 },
      { row: 0, startCol: 1, endCol: 3 },
      { row: 0, startCol: 4, endCol: 6 },
      { row: 0, startCol: 5, endCol: 7 },
    ]);
  });

  it('finds matches across multiple lines', () => {
    const result = highlightSearch(['hello world', 'world peace'], 'world');
    expect(result).toEqual([
      { row: 0, startCol: 6, endCol: 11 },
      { row: 1, startCol: 0, endCol: 5 },
    ]);
  });

  it('is case-insensitive', () => {
    const result = highlightSearch(['Hello World'], 'WORLD');
    expect(result).toEqual([{ row: 0, startCol: 6, endCol: 11 }]);
  });

  it('returns empty when no match', () => {
    expect(highlightSearch(['hello world'], 'xyz')).toEqual([]);
  });

  it('handles unicode text', () => {
    const result = highlightSearch(['xin chào thế giới'], 'chào');
    expect(result).toEqual([{ row: 0, startCol: 4, endCol: 8 }]);
  });

  it('matches query spanning word boundary (separator)', () => {
    // 'hello world': 'o' at col 4-5, space at 5-6, 'w' at 6-7 → two matches
    // because the space separates them.
    const result = highlightSearch(['hello world'], 'o w');
    expect(result).toEqual([
      { row: 0, startCol: 4, endCol: 5 },
      { row: 0, startCol: 6, endCol: 7 },
    ]);
  });

  it('does not match across line boundaries in result segments', () => {
    // Each match is confined to a single row.
    const result = highlightSearch(['hello', 'world'], 'lo');
    expect(result).toEqual([{ row: 0, startCol: 3, endCol: 5 }]);
  });
});
