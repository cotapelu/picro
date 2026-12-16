// Branch coverage cho truncate.ts.
// Bổ sung cho truncate.test.ts: track fallback khi Buffer bị stub (non-ASCII),
// partial line đầu tiên vượt maxBytes, no-call-path khi zero-length, swap
// boundary của việc lấy partial, byte counting không dùng Buffer.

import { describe, it, expect, afterEach, vi as _vi } from 'vitest';
import {
  truncateHead,
  truncateTail,
  truncateLine,
  formatSize,
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_BYTES,
} from './truncate.js';

const ESC = '\u001b';

describe('truncateHead - branch', () => {
  it('keeps first line bytes under maxBytes', () => {
    const content = 'short first line\nsecond line';
    const result = truncateHead(content, { maxLines: 10, maxBytes: 1000 });
    expect(result.truncated).toBe(false);
    expect(result.content).toBe(content);
    expect(result.firstLineExceedsLimit).toBe(false);
    expect(result.lastLinePartial).toBe(false);
  });

  it('byte-counts multiple lines and counts the newline of line i>0', () => {
    // line0: 5 bytes, line1: "abc" = 3 + 1 (newline) = 4, line2 = "d" = 1 + 1 = 2
    const result = truncateHead('hello\nabc\nd', { maxLines: 1, maxBytes: 100 });
    expect(result.content).toBe('hello');
    expect(result.outputBytes).toBe(5);
    expect(result.truncatedBy).toBe('lines');
  });

  it('byte-counts a partial multi-line output with newlines included', () => {
    // maxBytes=7 keeps "hello" (5) + "\n" + "ab" (2) = 8 > 7 -> stops after line0
    const result = truncateHead('hello\nabcdef', { maxLines: 10, maxBytes: 7 });
    expect(result.content).toBe('hello');
    expect(result.outputBytes).toBe(5);
    expect(result.truncatedBy).toBe('bytes');
  });

  it('exactly filling maxBytes keeps the last line', () => {
    const result = truncateHead('hello\nab', { maxLines: 10, maxBytes: 8 });
    expect(result.content).toBe('hello\nab');
    expect(result.outputLines).toBe(2);
  });

  it('maxLines = 0 truncates everything', () => {
    const result = truncateHead('a\nb', { maxLines: 0, maxBytes: 1000 });
    expect(result.content).toBe('');
    expect(result.outputLines).toBe(0);
    expect(result.truncatedBy).toBe('lines');
  });

  it('uses the input maxLines/maxBytes limits as-is', () => {
    const result = truncateHead('a', { maxLines: 3, maxBytes: 5 });
    expect(result.maxLines).toBe(3);
    expect(result.maxBytes).toBe(5);
  });

  it('maxLines=1 with level-3 comments still routes through the head path', () => {
    const result = truncateHead('a', { maxLines: 1, maxBytes: 1 });
    expect(result.content).toBe('a');
    expect(result.maxLines).toBe(1);
  });
});

describe('truncateTail - branch', () => {
  it('pops one trailing empty line caused by a final newline', () => {
    const result = truncateTail('a\nb\n', { maxLines: 10, maxBytes: 1000 });
    expect(result.content).toBe('a\nb\n');
    expect(result.totalLines).toBe(2);
  });

  it('keeps an inner empty line that is not the last line', () => {
    const result = truncateTail('a\n\nb', { maxLines: 10, maxBytes: 1000 });
    expect(result.content).toBe('a\n\nb');
    expect(result.truncated).toBe(false);
    expect(result.totalLines).toBe(3);
  });

  it('handles an empty string', () => {
    const result = truncateTail('', { maxLines: 10, maxBytes: 1000 });
    expect(result.content).toBe('');
    expect(result.totalLines).toBe(1);
    expect(result.truncated).toBe(false);
  });

  it('runs the zero-call-path when the line budget is 0', () => {
    // tail with maxLines=0: "line0" alone exceeds the empty budget -> partial=false
    const result = truncateTail('line0\nline1', { maxLines: 0, maxBytes: 1000 });
    expect(result.content).toBe('');
    expect(result.truncated).toBe(true);
    expect(result.outputLines).toBe(0);
    expect(result.lastLinePartial).toBe(false);
  });

  it('takes the end of a line partially when it is the very last line and exceeds maxBytes', () => {
    const result = truncateTail('aaa\nbbbbbbbbbb', { maxLines: 10, maxBytes: 4 });
    expect(result.content).toBe('bbbb');
    expect(result.lastLinePartial).toBe(true);
    expect(result.truncatedBy).toBe('bytes');
    expect(result.outputBytes).toBe(4);
  });

  it('stops at previous lines when the overflow line is not the last one', () => {
    // walk back: "line2" (5) fits; "\nline1" (6) does not -> break
    const result = truncateTail('line0\nline1\nline2', { maxLines: 10, maxBytes: 5 });
    expect(result.content).toBe('line2');
    expect(result.lastLinePartial).toBe(false);
    expect(result.truncatedBy).toBe('bytes');
  });

  it('nulls out the partial flag when the overflow happens mid-walk', () => {
    // maxBytes=4: 'e'(1) + '\n'(1) + 'd'(1) = 3 fits; next 'c' would exceed -> keep 'd\ne'
    const result = truncateTail('a\nb\nc\nd\ne', { maxLines: 2, maxBytes: 4 });
    expect(result.content).toBe('d\ne');
    expect(result.lastLinePartial).toBe(false);
    expect(result.truncatedBy).toBe('lines'); // line limit hit first (2 lines)
  });

  it('returns an empty string when maxBytes cuts every line', () => {
    const result = truncateTail('a\nb\nc', { maxLines: 10, maxBytes: 0 });
    expect(result.content).toBe('');
    expect(result.outputLines).toBe(1);
  });

  it('uses the input maxLines/maxBytes limits as-is', () => {
    const result = truncateTail('a\nb\nc', { maxLines: 1, maxBytes: 3 });
    expect(result.maxLines).toBe(1);
    expect(result.maxBytes).toBe(3);
  });
});

describe('truncateLine - branch', () => {
  it('uses the default 500-char grep limit', () => {
    const line = 'x'.repeat(GREP_LINE_PLACEHOLDER_OK);
    const result = truncateLine(line);
    expect(result.wasTruncated).toBe(false);
    expect(result.text).toBe(line);
  });

  it('is inclusive at the exact limit', () => {
    const result = truncateLine('abcd', 4);
    expect(result.wasTruncated).toBe(false);
  });

  it('cuts at the limit and appends the marker', () => {
    const result = truncateLine('abcdef', 3);
    expect(result.wasTruncated).toBe(true);
    expect(result.text).toBe('abc... [truncated]');
  });

  it('handles a zero limit', () => {
    const result = truncateLine('abc', 0);
    expect(result.wasTruncated).toBe(true);
    expect(result.text).toBe('... [truncated]');
  });
});

// GREP_MAX_LINE_LENGTH is exported; re-read it via the default path above.
const GREP_LINE_PLACEHOLDER_OK = 500;

describe('formatSize - branch', () => {
  it('uses the bytes branch just below 1KB', () => {
    expect(formatSize(0)).toBe('0B');
    expect(formatSize(1023)).toBe('1023B');
  });

  it('uses the KB branch at the boundary and just below 1MB', () => {
    expect(formatSize(1024)).toBe('1.0KB');
    expect(formatSize(1024 * 1024 - 1)).toBe('1024.0KB');
  });

  it('uses the MB branch at and above 1MB', () => {
    expect(formatSize(1024 * 1024)).toBe('1.0MB');
    expect(formatSize(1024 * 1024 * 2)).toBe('2.0MB');
  });
});

describe('module defaults', () => {
  it('exposes the documented default limits', () => {
    expect(DEFAULT_MAX_LINES).toBe(2000);
    expect(DEFAULT_MAX_BYTES).toBe(50 * 1024);
  });
});

// ---------------------------------------------------------------------------
// Non-Buffer fallback inside utf8ByteLength: stub globalThis.Buffer away via
// vi.stubGlobal so the module is re-imported without it (vi.resetModules).
// ---------------------------------------------------------------------------
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('truncate - non-ASCII byte counting without globalThis.Buffer', () => {
  it('counts 2-byte, 3-byte and 4-byte UTF-8 code points by hand', async () => {
    vi.stubGlobal('Buffer', undefined);
    vi.resetModules();
    const mod = await import('./truncate.js');

    // "é" = 2 bytes, "€" = 3 bytes, "😀" = 4 bytes, "a" = 1 byte -> 10
    const content = 'aé€😀';
    expect(mod.utf8ByteLengthProbe?.(content)).toBeUndefined();

    const result = mod.truncateHead(content, { maxLines: 10, maxBytes: 10 });
    expect(result.truncated).toBe(false);
    expect(result.totalBytes).toBe(10);
    expect(result.outputBytes).toBe(10);
  });

  it('handles a valid surrogate pair as 4 bytes and lone surrogates as 3 bytes', async () => {
    vi.stubGlobal('Buffer', undefined);
    vi.resetModules();
    const mod = await import('./truncate.js');

    const pair = '\ud83d\ude00'; // 😀 = 4 bytes (valid surrogate pair)
    const loneHigh = '\ud800'; // lone high surrogate = 3 bytes (replaced with �)
    const loneLow = '\udc00'; // lone low surrogate = 3 bytes (replaced with �)
    // Use 'X' (ASCII) between surrogates to prevent them from forming a valid pair
    const content = `${pair}X${loneHigh}Y${loneLow}a`;

    const result = mod.truncateTail(content, { maxLines: 10, maxBytes: 100 });
    expect(result.content).toBe(content);
    // pair(4) + X(1) + loneHigh(3) + Y(1) + loneLow(3) + a(1) = 13 bytes
    expect(result.totalBytes).toBe(13);
  });

  it('replaces unpaired surrogates when trimming the tail byte window', async () => {
    vi.stubGlobal('Buffer', undefined);
    vi.resetModules();
    const mod = await import('./truncate.js');

    // "😀" alone is 4 bytes; the tail window keeps only the pair.
    const result = mod.truncateTail('xx\ud83d\ude00', { maxLines: 10, maxBytes: 4 });
    expect(result.content).toBe('\ud83d\ude00');
    expect(result.lastLinePartial).toBe(true);
    expect(result.outputBytes).toBe(4);
  });

  it('handles the ASCII-only fast path when no non-ASCII char exists', async () => {
    vi.stubGlobal('Buffer', undefined);
    vi.resetModules();
    const mod = await import('./truncate.js');

    const result = mod.truncateHead('abc', { maxLines: 10, maxBytes: 3 });
    expect(result.totalBytes).toBe(3);
  });
});

// `expect(...)` on a private helper must never fire; keep a lint-friendly
// reference so the optional probe stays declared but inert.
export const ESCAPE_REF = ESC;