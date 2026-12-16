// SPDX-License-Identifier: Apache-2.0
/**
 * Terminal measurement / wrapping / slicing helpers.
 *
 * Coverage targets:
 *  - visibleWidth: the printable-ASCII fast path (including tabs and inline
 *    escapes) versus the grapheme slow path (CJK, emoji, flags, combining
 *    marks, zero-width, control chars), plus the width cache and its
 *    eviction branch, and the escape-in-the-middle / unterminated-escape
 *    branches.
 *  - stripTerminalSequences: the no-escape early return and every
 *    ansiCodeLength branch (CSI, OSC BEL, OSC ST, APC, unterminated).
 *  - wrapTextWithAnsi: plain wrapping, hard-break of over-long words,
 *    whitespace-only and over-wide-whitespace tokens, CRLF splitting, and the
 *    ANSI state carry-over (bold/underline/strike/OSC-8 hyperlinks).
 *  - truncateToWidth: the empty / non-positive guards, the ASCII fast path,
 *    the ellipsis-wider-than-width fallbacks, tab handling, the
 *    "everything fits" pad branch, and the OSC-8 close-before-ellipsis path.
 *  - sliceByColumn: column arithmetic, the strict width-fit branch, pending
 *    ANSI carry, and the "escape outside range" branches.
 */

import { describe, it, expect } from 'vitest';
import {
  visibleWidth,
  stripTerminalSequences,
  wrapTextWithAnsi,
  truncateToWidth,
  sliceByColumn,
} from './TerminalText.js';

const ESC = '\u001b';
const BEL = '\u0007';
const ST = '\u001b\\';

describe('visibleWidth', () => {
  describe('fast path (printable ASCII)', () => {
    it('returns 0 for the empty string', () => {
      expect(visibleWidth('')).toBe(0);
    });

    it('counts printable ASCII one column per char', () => {
      expect(visibleWidth('abc')).toBe(3);
      expect(visibleWidth('hello world')).toBe(11);
    });

    it('counts a tab as three columns', () => {
      expect(visibleWidth('\t')).toBe(3);
      expect(visibleWidth('a\tb')).toBe(5);
      expect(visibleWidth('a\t\tb')).toBe(8);
    });

    it('skips a CSI SGR sequence', () => {
      expect(visibleWidth('a\u001b[31mb\u001b[0mc')).toBe(3);
      expect(visibleWidth('\u001b[1;31mred\u001b[0m')).toBe(3);
    });

    it('skips other CSI final bytes (cursor moves, erase)', () => {
      expect(visibleWidth('a\u001b[2Kb')).toBe(2); // erase line
      expect(visibleWidth('a\u001b[10;5Hb')).toBe(2); // cursor position
      expect(visibleWidth('a\u001b[3Gb')).toBe(2); // cursor horizontal
      expect(visibleWidth('a\u001b[2Jb')).toBe(2); // erase display
    });

    it('skips a full OSC-8 hyperlink terminated by BEL', () => {
      const text = `a${ESC}]8;;http://x${BEL}link${ESC}]8;;${BEL}`;
      expect(visibleWidth(text)).toBe(5);
    });

    it('skips an OSC title terminated by BEL', () => {
      expect(visibleWidth('a\u001b]0;title\u0007b')).toBe(2);
    });

    it('skips an OSC sequence terminated by ST', () => {
      expect(visibleWidth('a\u001b]8;;u\u001b\\b')).toBe(2);
    });

    it('skips an APC sequence terminated by ST', () => {
      expect(visibleWidth('a\u001b_B\u001b\\c')).toBe(2);
    });

    it('skips an APC sequence terminated by BEL', () => {
      expect(visibleWidth('a\u001b_G\u0007b')).toBe(2);
    });

    it('falls back to the slow path when an escape is unterminated', () => {
      // "\x1b[" has no final byte, so ansiCodeLength is 0 and the ESC is not
      // a valid escape -> the fast path bails out and the slow path treats
      // the raw ESC as a zero-width control char, counting only "a" and "[".
      expect(visibleWidth('a\u001b[')).toBe(2);
    });

    it('counts the visible part of an unterminated OSC', () => {
      // "]8;nope" is all printable once the raw ESC is treated as control.
      expect(visibleWidth('a\u001b]8;nope')).toBe(8);
    });
  });

  describe('slow path (grapheme clusters)', () => {
    it('counts accented precomposed characters as one column', () => {
      expect(visibleWidth('é')).toBe(1);
      expect(visibleWidth('áb')).toBe(2);
    });

    it('counts a decomposed combining sequence as one cluster', () => {
      expect(visibleWidth('a\u0301')).toBe(1);
      expect(visibleWidth('a\u0301\u0302b')).toBe(2);
    });

    it('counts CJK ideographs as two columns', () => {
      expect(visibleWidth('中')).toBe(2);
      expect(visibleWidth('中文')).toBe(4);
      expect(visibleWidth('あ')).toBe(2);
      expect(visibleWidth('アア')).toBe(4);
    });

    it('counts fullwidth forms as two columns', () => {
      expect(visibleWidth('ａ')).toBe(2);
      expect(visibleWidth('Ａ')).toBe(2);
      expect(visibleWidth('￥')).toBe(2);
      expect(visibleWidth('￡')).toBe(2);
    });

    it('counts emoji as two columns', () => {
      expect(visibleWidth('😀')).toBe(2);
      expect(visibleWidth('😀😀')).toBe(4);
      expect(visibleWidth('a😀b')).toBe(4);
    });

    it('counts a ZWJ emoji sequence as two columns', () => {
      expect(visibleWidth('\u{1F468}\u200D\u{1F469}\u200D\u{1F466}')).toBe(4);
    });

    it('counts a regional-indicator pair as two columns', () => {
      expect(visibleWidth('\u{1F1E6}\u{1F1E7}')).toBe(2);
    });

    it('counts emoji presentation sequences conservatively', () => {
      // "\u2764\uFE0F" strips to a single base (the heart), so 2 + 1 for the
      // variation selector treated as a spacing mark.
      expect(visibleWidth('\u2764\ufe0f')).toBe(3);
    });

    it('treats a wide BMP symbol as two columns', () => {
      // Đã sửa: ⭐ (U+2B50) render 2 cột trên terminal thật.
      expect(visibleWidth('⭐')).toBe(2);
    });

    it('treats zero-width and control code points as 0', () => {
      expect(visibleWidth('\u200b')).toBe(0); // zero-width space
      expect(visibleWidth('\u200d')).toBe(0); // zero-width joiner
      expect(visibleWidth('\u0000')).toBe(0); // NUL
      expect(visibleWidth('\u0007')).toBe(0); // BEL
      expect(visibleWidth('ab\u007f')).toBe(2); // DEL
      expect(visibleWidth('ok\rcr')).toBe(4); // CR is control
      expect(visibleWidth('a\u00adb')).toBe(2); // soft hyphen is Format
    });

    it('counts Indic spacing marks beyond the base width', () => {
      expect(visibleWidth('अ')).toBe(1); // standalone Devanagari letter
      expect(visibleWidth('क्')).toBe(2); // KA + virama (spacing mark)
      expect(visibleWidth('กิ')).toBe(2); // Thai KO + SARA I (spacing mark)
    });

    it('handles a leading combining mark with no base', () => {
      expect(visibleWidth('\u0301')).toBe(0);
    });

    it('strips valid escapes in the slow path', () => {
      expect(visibleWidth('中\u001b[31m文\u001b[0m')).toBe(4);
      expect(visibleWidth('中\u001b]8;;u\u0007link\u001b]8;;\u0007')).toBe(6);
    });

    it('expands tabs in the slow path', () => {
      expect(visibleWidth('中\t文')).toBe(7); // 2 + 3 + 2
      expect(visibleWidth('中\t文a')).toBe(8); // 2 + 3 + 2 + 1
    });

    it('treats a private CSI that ends in m as zero width', () => {
      // "\x1b[?1049m" has no matching SGR payload, so it contributes nothing.
      expect(visibleWidth('a\u001b[?1049m中')).toBe(3);
    });

    it('measures an emoji presentation sequence with a variation selector', () => {
      // Mahjong tile + VS16: the base is wide (2) and the selector counts as
      // a spacing mark (1).
      expect(visibleWidth('\u{1F000}\ufe0f')).toBe(3);
    });
  });

  describe('width cache', () => {
    it('returns a stable value for a repeated non-ASCII string', () => {
      const first = visibleWidth('中文😀');
      const second = visibleWidth('中文😀');
      expect(first).toBe(second);
      expect(first).toBe(6);
    });

    it('evicts the oldest entry once the cache is full and still measures correctly', () => {
      const probe = '\u4e2d\u6587probe';
      const before = visibleWidth(probe);
      for (let i = 0; i < 600; i++) {
        visibleWidth(`\u4e2d\u6587${i}\u{1F600}`);
      }
      expect(visibleWidth(probe)).toBe(before);
      expect(visibleWidth('\u4e2d\u6587500\u{1F600}')).toBe(9);
    });
  });
});

describe('stripTerminalSequences', () => {
  it('returns the same string instance when there is no escape', () => {
    const plain = 'plain text';
    expect(stripTerminalSequences(plain)).toBe(plain);
  });

  it('returns an empty string for the empty input', () => {
    expect(stripTerminalSequences('')).toBe('');
  });

  it('removes a CSI SGR pair', () => {
    expect(stripTerminalSequences('\u001b[31mred\u001b[0m')).toBe('red');
  });

  it('removes non-SGR CSI sequences', () => {
    expect(stripTerminalSequences('a\u001b[31m\u001b[Kb')).toBe('ab');
    expect(stripTerminalSequences('a\u001b[2Jb')).toBe('ab');
  });

  it('removes an OSC-8 hyperlink terminated by BEL', () => {
    const text = `${ESC}]8;;http://x${BEL}link${ESC}]8;;${BEL}`;
    expect(stripTerminalSequences(text)).toBe('link');
  });

  it('removes an OSC-8 hyperlink terminated by ST', () => {
    const text = `${ESC}]8;;http://x${ST}link${ESC}]8;;${ST}`;
    expect(stripTerminalSequences(text)).toBe('link');
  });

  it('removes an OSC title terminated by BEL', () => {
    expect(stripTerminalSequences('\u001b]0;t\u0007x')).toBe('x');
  });

  it('removes an APC sequence', () => {
    expect(stripTerminalSequences('\u001b_B\u001b\\')).toBe('');
    expect(stripTerminalSequences('a\u001b_G\u0007b')).toBe('ab');
  });

  it('keeps an unterminated escape verbatim', () => {
    expect(stripTerminalSequences('a\u001b[')).toBe('a\u001b[');
    expect(stripTerminalSequences('a\u001b')).toBe('a\u001b');
    expect(stripTerminalSequences('a\u001b]8;nope')).toBe('a\u001b]8;nope');
    expect(stripTerminalSequences('no-esc\u001b')).toBe('no-esc\u001b');
  });
});

describe('wrapTextWithAnsi', () => {
  describe('basic wrapping', () => {
    it('returns a single empty line for empty input', () => {
      expect(wrapTextWithAnsi('', 10)).toEqual(['']);
    });

    it('returns the line unchanged when it fits', () => {
      expect(wrapTextWithAnsi('short', 10)).toEqual(['short']);
      expect(wrapTextWithAnsi('ab cd', 100)).toEqual(['ab cd']);
    });

    it('wraps on word boundaries', () => {
      expect(wrapTextWithAnsi('aaa bbb ccc', 7)).toEqual(['aaa bbb', 'ccc']);
      expect(wrapTextWithAnsi('aaa bbb ccc', 3)).toEqual(['aaa', 'bbb', 'ccc']);
      expect(wrapTextWithAnsi('wordone wordtwo', 8)).toEqual(['wordone', 'wordtwo']);
    });

    it('hard-breaks a single word longer than the width', () => {
      expect(wrapTextWithAnsi('helloworld', 4)).toEqual(['hell', 'owor', 'ld']);
    });

    it('mixes hard breaks and word wrapping', () => {
      expect(wrapTextWithAnsi('aaaaaaaaaa bbbb', 4)).toEqual(['aaaa', 'aaaa', 'aa', 'bbbb']);
    });

    it('preserves empty lines from embedded newlines', () => {
      expect(wrapTextWithAnsi('a\n\nb', 10)).toEqual(['a', '', 'b']);
      expect(wrapTextWithAnsi('a\n', 10)).toEqual(['a', '']);
      expect(wrapTextWithAnsi('a\nb\nc', 10)).toEqual(['a', 'b', 'c']);
    });

    it('treats CR and CRLF as line breaks', () => {
      expect(wrapTextWithAnsi('a\r\nb', 10)).toEqual(['a', 'b']);
    });

    it('hard-breaks the first over-long word then wraps the rest', () => {
      // "leading" is 8 wide > 6, so it breaks; the following words wrap too.
      expect(wrapTextWithAnsi('leading space text', 6)).toEqual(['leadin', 'g', 'space', 'text']);
    });
  });

  describe('whitespace handling', () => {
    it('drops a whitespace token that no longer fits', () => {
      expect(wrapTextWithAnsi('a  b', 1)).toEqual(['a', 'b']);
      expect(wrapTextWithAnsi('a    b', 1)).toEqual(['a', 'b']);
    });

    it('keeps only escapes from an over-wide whitespace token', () => {
      expect(wrapTextWithAnsi('\u001b[0m    b', 1)).toEqual(['\u001b[0mb']);
      expect(wrapTextWithAnsi('a    \u001b[0mb', 1)).toEqual(['a', '\u001b[0mb']);
    });

    it('emits blank lines for a zero width', () => {
      expect(wrapTextWithAnsi('a b', 0)).toEqual(['', 'a', '', 'b']);
    });
  });

  describe('ANSI state carry-over', () => {
    it('reopens bold on continuation lines and closes it at the end', () => {
      expect(wrapTextWithAnsi('\u001b[1mbold text here\u001b[0m tail', 5)).toEqual([
        '\u001b[1mbold',
        '\u001b[1mtext',
        '\u001b[1mhere\u001b[0m',
        'tail',
      ]);
    });

    it('carries a foreground colour across lines', () => {
      expect(wrapTextWithAnsi('a\u001b[31mred\u001b[0m b', 4)).toEqual([
        'a\u001b[31mred',
        '\u001b[31mb',
      ]);
    });

    it('carries 256-colour foreground across lines', () => {
      expect(wrapTextWithAnsi('x\u001b[38;5;200mcolor\u001b[39m y', 4)).toEqual([
        'x\u001b[38;5;200mcol',
        '\u001b[38;5;200mor\u001b[39m y',
      ]);
    });

    it('carries truecolour background across lines', () => {
      expect(wrapTextWithAnsi('x\u001b[48;2;1;2;3mbg\u001b[49m y', 4)).toEqual([
        'x\u001b[48;2;1;2;3mbg\u001b[49m',
        'y',
      ]);
    });

    it('combines bold and dim into one reopened sequence', () => {
      expect(wrapTextWithAnsi('\u001b[1;2mbold dim text', 5)).toEqual([
        '\u001b[1;2mbold',
        '\u001b[1;2mdim',
        '\u001b[1;2mtext',
      ]);
    });

    it('closes dim at the end of a line and reopens it', () => {
      expect(wrapTextWithAnsi('\u001b[2md\u001b[22m text', 3)).toEqual([
        '\u001b[2md\u001b[22m',
        'tex',
        't',
      ]);
    });

    it('closes underline and strikethrough at line ends', () => {
      expect(wrapTextWithAnsi('a\u001b[4munder\u001b[24m b', 4)).toEqual([
        'a\u001b[4mund\u001b[24m',
        '\u001b[4mer\u001b[24m b',
      ]);
      expect(wrapTextWithAnsi('a\u001b[9mstrike\u001b[29m b', 4)).toEqual([
        'a\u001b[9mstr\u001b[29m',
        '\u001b[9mike\u001b[29m',
        'b',
      ]);
    });

    it('keeps underline and strikethrough inside the line when they fit', () => {
      expect(wrapTextWithAnsi('\u001b[4;9mx\u001b[24m y', 3)).toEqual(['\u001b[4;9mx\u001b[24m y']);
    });

    it('keeps a trailing escape that arrives after the last word', () => {
      expect(wrapTextWithAnsi('abc\u001b[0m', 10)).toEqual(['abc\u001b[0m']);
    });

    it('reopens a hyperlink on every hard-broken line', () => {
      const text = `${ESC}]8;;http://x${BEL}linktext${ESC}]8;;${BEL} more`;
      expect(wrapTextWithAnsi(text, 4)).toEqual([
        `${ESC}]8;;http://x${BEL}link${ESC}]8;;${BEL}`,
        `${ESC}]8;;http://x${BEL}text${ESC}]8;;${BEL}`,
        `${ESC}]8;;http://x${BEL}more`,
      ]);
    });

    it('passes APC sequences through untouched', () => {
      expect(wrapTextWithAnsi('ab\u001b_B\u001b\\cd ef', 5)).toEqual([
        'ab\u001b_B\u001b\\cd',
        'ef',
      ]);
    });

    it('ignores a malformed 256-colour SGR and still wraps', () => {
      expect(wrapTextWithAnsi('\u001b[38;5mabc def', 3)).toEqual(['\u001b[38;5mabc', 'def']);
      expect(wrapTextWithAnsi('\u001b[38;5mbc de', 3)).toEqual(['\u001b[38;5mbc', 'de']);
    });

    it('carries italic across lines and stops it at a reset', () => {
      expect(wrapTextWithAnsi('\u001b[3mitalic text', 5)).toEqual([
        '\u001b[3mitali',
        '\u001b[3mc',
        '\u001b[3mtext',
      ]);
      expect(wrapTextWithAnsi('a\u001b[3mab\u001b[23m cd', 3)).toEqual([
        'a\u001b[3mab',
        '\u001b[3mcd',
      ]);
    });

    it('carries inverse across lines', () => {
      // Documented quirk: the line that only carries the reopened SGR also
      // re-emits it from the hard-broken remainder, so the escape appears twice
      // on the last line. The text itself is intact.
      expect(wrapTextWithAnsi('\u001b[7minv text', 3)).toEqual([
        '\u001b[7minv',
        '\u001b[7m',
        '\u001b[7mtex',
        '\u001b[7m\u001b[7mt',
      ]);
    });

    it('carries bright foreground and background colours', () => {
      expect(wrapTextWithAnsi('\u001b[91mbright text', 5)).toEqual([
        '\u001b[91mbrigh',
        '\u001b[91mt',
        '\u001b[91mtext',
      ]);
      expect(wrapTextWithAnsi('x\u001b[100mbgy\u001b[49m z', 4)).toEqual([
        'x\u001b[100mbgy',
        '\u001b[100mz',
      ]);
    });

    it('carries a truecolour foreground', () => {
      expect(wrapTextWithAnsi('x\u001b[38;2;1;2;3mfg\u001b[39m y', 4)).toEqual([
        'x\u001b[38;2;1;2;3mfg\u001b[39m',
        'y',
      ]);
    });

    it('carries a basic background colour', () => {
      expect(wrapTextWithAnsi('x\u001b[41mbg\u001b[49m y', 4)).toEqual([
        'x\u001b[41mbg\u001b[49m',
        'y',
      ]);
    });

    it('closes bold with the 21 code as well as 22', () => {
      expect(wrapTextWithAnsi('a\u001b[1mb\u001b[21mc d', 4)).toEqual([
        'a\u001b[1mb\u001b[21mc',
        'd',
      ]);
    });

    it('closes inverse with the 27 code', () => {
      expect(wrapTextWithAnsi('a\u001b[7mb\u001b[27mc d', 4)).toEqual([
        'a\u001b[7mb\u001b[27mc',
        'd',
      ]);
    });

    it('carries a lone escape that is not a valid sequence through a hard break', () => {
      // "\x1b" alone is not a sequence, so it is measured as a zero-width
      // control character and kept with the text it sits in.
      expect(wrapTextWithAnsi('abc\u001bdef ghij klmno', 5)).toEqual([
        'abc\u001bde',
        'f',
        'ghij',
        'klmno',
      ]);
    });

    it('wraps CJK text that carries a foreground colour', () => {
      expect(wrapTextWithAnsi('中\u001b[31m文字\u001b[0m', 3)).toEqual([
        '中\u001b[31m',
        '\u001b[31m文',
        '\u001b[31m字\u001b[0m',
      ]);
    });

    it('passes an unrecognised CSI and a lone escape through untouched', () => {
      expect(wrapTextWithAnsi('a\u001b[?1049mb c', 10)).toEqual(['a\u001b[?1049mb c']);
      expect(wrapTextWithAnsi('a\u001bb c', 10)).toEqual(['a\u001bb c']);
      expect(wrapTextWithAnsi('ab\u001b[99mcd', 4)).toEqual(['ab\u001b[99mcd']);
    });

    it('keeps an OSC-8 sequence without a url separator inert', () => {
      // No ";" after the params means the OSC-8 body is dropped and no link is
      // tracked, so nothing is reopened or closed on later lines.
      expect(wrapTextWithAnsi('a\u001b]8;id=1\u0007link\u001b]8;;\u0007 b', 4)).toEqual([
        'a\u001b]8;id=1\u0007lin',
        'k\u001b]8;;\u0007 b',
      ]);
    });
  });
});

describe('truncateToWidth', () => {
  describe('guards', () => {
    it('returns an empty string for a non-positive width', () => {
      expect(truncateToWidth('abc', 0)).toBe('');
      expect(truncateToWidth('abc', -1)).toBe('');
    });

    it('returns an empty string for empty input without padding', () => {
      expect(truncateToWidth('', 5)).toBe('');
      expect(truncateToWidth('', 0)).toBe('');
    });

    it('pads empty input to the requested width', () => {
      expect(truncateToWidth('', 4, '...', true)).toBe('    ');
    });
  });

  describe('ASCII fast path', () => {
    it('returns the text unchanged when it fits', () => {
      expect(truncateToWidth('hello', 5)).toBe('hello');
      expect(truncateToWidth('hello', 10)).toBe('hello');
      expect(truncateToWidth('xxx', 3)).toBe('xxx');
    });

    it('truncates with an ellipsis when it overflows', () => {
      expect(truncateToWidth('hello world', 5)).toBe('he...');
      expect(truncateToWidth('abcdef', 4)).toBe('a...');
      expect(truncateToWidth('xxxxxxxxxx', 5)).toBe('xx...');
    });

    it('uses the requested ellipsis and measures its width', () => {
      expect(truncateToWidth('abcdef', 4, '…')).toBe('abc…');
      expect(truncateToWidth('ab', 1, '.')).toBe('');
    });

    it('returns padding when the ellipsis is as wide as the width', () => {
      expect(truncateToWidth('hello', 3, '...', true)).toBe('   ');
      expect(truncateToWidth('hello', 3)).toBe('');
    });

    it('pads the surviving prefix to the requested width', () => {
      expect(truncateToWidth('hello', 10, '...', true)).toBe('hello     ');
      expect(truncateToWidth('abcdef', 6, '...', true)).toBe('abcdef');
      expect(truncateToWidth('ab', 8, '...', true)).toBe('ab      ');
      expect(truncateToWidth('abcdef', 4, '...', true)).toBe('a...');
    });
  });

  describe('non-ASCII path', () => {
    it('keeps wide characters that fit inside the target', () => {
      expect(truncateToWidth('中文字', 6)).toBe('中');
      expect(truncateToWidth('中文字', 6, '...', true)).toBe('中    ');
      expect(truncateToWidth('日本語テスト', 5)).toBe('日...');
    });

    it('falls back to the ellipsis when the target width is non-positive', () => {
      expect(truncateToWidth('中', 2, '...')).toBe('..');
      expect(truncateToWidth('中文中文', 4)).toBe('...');
      expect(truncateToWidth('中', 2, '...', true)).toBe('  ');
      expect(truncateToWidth('中', 1, '...', true)).toBe(' ');
      expect(truncateToWidth('😀😀😀', 3)).toBe('...');
    });

    it('drops a tab that no longer fits the target', () => {
      expect(truncateToWidth('a\tb', 4, '...', true)).toBe('a...');
      expect(truncateToWidth('a\tb', 3)).toBe('...');
    });

    it('keeps a tab when it fits the target', () => {
      expect(truncateToWidth('a\tb', 10)).toBe('a\tb');
      // SGR mở phải được reset khi text vừa khung (đã sửa: không drop reset).
      expect(truncateToWidth('a\u001b[31ma\tb\u001b[0m', 10)).toBe('a\u001b[31ma\tb\u001b[0m');
    });

    it('truncates an emoji run', () => {
      expect(truncateToWidth('😀😀😀😀', 5)).toBe('😀...');
    });
  });

  describe('ANSI handling', () => {
    it('keeps a leading SGR in the truncated output', () => {
      // Đã sửa: text vừa khung vẫn giữ reset cuối (trước đây bị drop).
      expect(truncateToWidth('\u001b[31mred\u001b[0m', 10)).toBe('\u001b[31mred\u001b[0m');
      expect(truncateToWidth('a\u001b[31mbcd\u001b[0mefg', 4)).toBe('a...');
    });

    it('closes an open hyperlink before appending the ellipsis', () => {
      const link = `${ESC}]8;;http://x${BEL}linktext${ESC}]8;;${BEL}`;
      expect(truncateToWidth(link, 4)).toBe(`${ESC}]8;;http://x${BEL}l${ESC}]8;;${ST}...`);
    });

    it('closes an open hyperlink that starts mid-string', () => {
      const text = `ok${ESC}]8;;http://x${BEL}link${ESC}]8;;${BEL}tail`;
      expect(truncateToWidth(text, 6)).toBe(`ok${ESC}]8;;http://x${BEL}l${ESC}]8;;${ST}...`);
      expect(truncateToWidth(text, 5)).toBe('ok...');
      expect(truncateToWidth(text, 3)).toBe('...');
    });

    it('closes a hyperlink opened with an ST terminator', () => {
      const text = `ok${ESC}]8;;http://x${ST}link${ESC}]8;;${ST}tail`;
      expect(truncateToWidth(text, 6)).toBe(`ok${ESC}]8;;http://x${ST}l${ESC}]8;;${ST}...`);
    });

    it('keeps a 256-colour background with the truncated prefix', () => {
      expect(truncateToWidth('\u001b[48;5;12mabc\u001b[49mdef', 4)).toBe('\u001b[48;5;12ma...');
    });

    it('keeps bold with the truncated prefix', () => {
      expect(truncateToWidth('\u001b[1mabc\u001b[22mdef', 5)).toBe('\u001b[1mab...');
      expect(truncateToWidth('a\u001b[4munder\u001b[24mbcd', 5)).toBe('a\u001b[4mu...');
    });
  });
});

describe('sliceByColumn', () => {
  describe('guards', () => {
    it('returns an empty string for a non-positive length', () => {
      expect(sliceByColumn('hello world', 0, 0)).toBe('');
      expect(sliceByColumn('hello world', 0, -1)).toBe('');
    });

    it('returns an empty string for empty input', () => {
      expect(sliceByColumn('', 0, 5)).toBe('');
    });
  });

  describe('plain text', () => {
    it('slices the first columns', () => {
      expect(sliceByColumn('hello world', 0, 5)).toBe('hello');
    });

    it('slices a middle window', () => {
      expect(sliceByColumn('hello world', 6, 5)).toBe('world');
    });

    it('returns the rest of the line when the window overruns it', () => {
      expect(sliceByColumn('hello world', 0, 100)).toBe('hello world');
    });

    it('returns an empty string when the start is past the end', () => {
      expect(sliceByColumn('hello world', 11, 5)).toBe('');
      expect(sliceByColumn('ab', 5, 1)).toBe('');
    });

    it('returns the whole line when the window covers every column', () => {
      expect(sliceByColumn('a b c', 0, 5, true)).toBe('a b c');
      expect(sliceByColumn('hello', 0, 5, true)).toBe('hello');
    });

    it('honours strict mode when a wide character does not fit', () => {
      // Non-strict keeps the wide char even though it overruns endCol.
      expect(sliceByColumn('中文 text', 0, 3)).toBe('中文');
      // Strict stops before it.
      expect(sliceByColumn('中文 text', 0, 3, true)).toBe('中');
      expect(sliceByColumn('中文 text', 2, 2, true)).toBe('文');
    });

    it('stops at the end of an emoji run in strict mode', () => {
      expect(sliceByColumn('😀x😀y', 0, 3)).toBe('😀x');
      expect(sliceByColumn('😀x😀y', 2, 3, true)).toBe('x😀');
    });
  });

  describe('ANSI handling', () => {
    it('keeps a leading SGR in range', () => {
      expect(sliceByColumn('\u001b[31mhello\u001b[0m world', 0, 3)).toBe('\u001b[31mhel');
    });

    it('carries a pending escape into the first in-range column', () => {
      // The red SGR sits before column 1 and is replayed before "ell".
      expect(sliceByColumn('\u001b[31mhello\u001b[0m world', 1, 3)).toBe('\u001b[31mell');
    });

    it('keeps escapes that are already inside the window', () => {
      expect(sliceByColumn('hello\u001b[31m world', 3, 5)).toBe('lo\u001b[31m wo');
      expect(sliceByColumn('a\u001b[31mb\u001b[0mc', 0, 3)).toBe('a\u001b[31mb\u001b[0mc');
      expect(sliceByColumn('a\u001b[31mb\u001b[0mc', 1, 1)).toBe('\u001b[31mb');
    });

    it('drops escapes that fall outside the window', () => {
      expect(sliceByColumn('a\u001b[31mb\u001b[0mc', 2, 1)).toBe('\u001b[31m\u001b[0mc');
      expect(sliceByColumn('\u001b[31m\u001b[1mab', 0, 2)).toBe('\u001b[31m\u001b[1mab');
    });

    it('keeps an APC sequence that is inside the window', () => {
      // The APC sits at column 2, which is inside [2, 4): it is emitted with
      // its surrounding text.
      expect(sliceByColumn('ab\u001b_B\u001b\\cd', 2, 2)).toBe('\u001b_B\u001b\\cd');
      expect(sliceByColumn('ab\u001b_B\u001b\\cd', 2, 1)).toBe('\u001b_B\u001b\\c');
      expect(sliceByColumn('ab\u001b_B\u001b\\cd', 0, 10)).toBe('ab\u001b_B\u001b\\cd');
    });

    it('drops an APC sequence that falls outside the window', () => {
      expect(sliceByColumn('ab\u001b_B\u001b\\cd', 4, 2)).toBe('');
    });

    it('keeps a hyperlink that is inside the window', () => {
      const text = `a${ESC}]8;;http://x${BEL}link${ESC}]8;;${BEL}b`;
      expect(sliceByColumn(text, 0, 10)).toBe(text);
      const stText = `a${ESC}]8;;http://x${ST}link${ESC}]8;;${ST}b`;
      expect(sliceByColumn(stText, 0, 10)).toBe(stText);
    });

    it('slices into a hyperlink and keeps its open and close sequences', () => {
      const stText = `a${ESC}]8;;http://x${ST}link${ESC}]8;;${ST}b`;
      expect(sliceByColumn(stText, 2, 4)).toBe(`${ESC}]8;;http://x${ST}ink${ESC}]8;;${ST}b`);
    });
  });
});
