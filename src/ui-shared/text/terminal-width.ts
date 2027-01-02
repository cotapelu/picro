// terminal-width - đo chiều rộng hiển thị của text (bỏ escape, tính emoji/CJK)
// Tách từ TerminalText.ts.

import { ESC, ESC_CODE, TAB_CODE, TAB_WIDTH, TILDE_CODE, SPACE_CODE, graphemeSegmenter } from "./terminal-shared.js";
import { ansiCodeLength } from "./terminal-ansi.js";

const ZERO_WIDTH_REGEX = /^(?:\p{Default_Ignorable_Code_Point}|\p{Control}|\p{Mark}|\p{Surrogate})+$/u;
const LEADING_NON_PRINTING = /^(?:\p{Default_Ignorable_Code_Point}|\p{Control}|\p{Format}|\p{Mark}|\p{Surrogate})+$/u;

const widthCache = new Map<string, number>();
const WIDTH_CACHE_SIZE = 512;

// Dải mã wide/fullwidth theo East_Asian_Width (tránh phụ thuộc thư viện ngoài).
// Mỗi dòng: "0xLO-0xHI  <mô tả>". Bảng phủ đủ dùng cho thiết bị đầu cuối:
// terminal thực tế chỉ phân biệt 1 vs 2 cột cho các dải này.
const WIDE_RANGE_TABLE = `
0x1100-0x115f  Hangul Jamo
0x2329-0x232a  Áo/xuống dẫn
0x2e80-0x303e  Dấu câu + Radical CJK
0x3041-0x33ff  Hiragana, Katakana, Bopomofo, Ký tự tương thích CJK
0x3400-0x4dbf  Han mở rộng A
0x4e00-0x9fff  Han thống nhất
0xa000-0xa4cf  Yi
0xac00-0xd7a3  Hangul âm tiết
0xf900-0xfaff  Ký tự tương thích Han
0xfe10-0xfe19  Dạng dọc
0xfe30-0xfe6f  Dạng nhỏ gọn + Ký hiệu CJK
0xff00-0xff60  Fullwidth + Halfwidth Forms
0xffe0-0xffe6  Fullwidth dấu hiệu tiền tệ
0x1b000-0x1b2ff  Kana mở rộng
0x1f200-0x1f251  Vòng kỷ niên
0x1f300-0x1f64f  Emoji & Biểu tượng cảm xúc
0x1f900-0x1f9ff  Emoji bổ sung
0x20000-0x3fffd  Han mở rộng B+
`;

function parseWideRanges(table: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const line of table.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const rangePart = trimmed.split(" ")[0];
    if (rangePart === undefined) continue;
    const [lo, hi] = rangePart.split("-");
    const loNum = lo === undefined ? NaN : Number.parseInt(lo);
    const hiNum = hi === undefined ? NaN : Number.parseInt(hi);
    if (Number.isFinite(loNum) && Number.isFinite(hiNum)) ranges.push([loNum, hiNum]);
  }
  return ranges;
}

const WIDE_RANGES = parseWideRanges(WIDE_RANGE_TABLE);
const MIN_WIDE_CP = WIDE_RANGES[0]?.[0] ?? 0;

const RI_LO = 0x1f1e6; // Regional indicator A
const RI_HI = 0x1f1ff; // Regional indicator Z
const MISC_SYM_LO = 0x2600;
const MISC_SYM_HI = 0x27bf;
const EMOJI_LO = 0x1f000;
const EMOJI_HI = 0x1fbff;
const MISC_TECH_LO = 0x2300;
const MISC_TECH_HI = 0x23ff;
const STAR_LO = 0x2b50;
const STAR_HI = 0x2b55;

/**
 * Fast-path đo chuỗi chỉ gồm printable ASCII, tab và escape bằng một vòng quét
 * đơn, không Segmentation và không regex. Các dòng đã tô màu đi qua nhánh này,
 * nên sau khi đổi chủ đề không phải segment lại từng dòng (vấn đề hiệu năng
 * thật khi footer/markdown render 30 fps). Trả -1 nếu gặp mã ngoài ASCII.
 */
function asciiVisibleWidth(str: string): number {
  let width = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= SPACE_CODE && code <= TILDE_CODE) width++;
    else if (code === TAB_CODE) width += TAB_WIDTH;
    else if (code === ESC_CODE) {
      const len = ansiCodeLength(str, i);
      if (len === 0) return -1;
      i += len - 1;
    } else return -1;
  }
  return width;
}

/**
 * Dải mã wide/fullwidth theo bảng Đông Á. Terminal thực tế chỉ phân biệt 1 vs 2
 * cột cho các dải này.
 */
function isWideEastAsian(cp: number): boolean {
  if (cp < MIN_WIDE_CP) return false;
  for (const [lo, hi] of WIDE_RANGES) {
    if (cp >= lo && cp <= hi) return true;
  }
  return false;
}

/** Code point chiếm 2 cột: regional indicator, wide/fullwidth Đông Á, emoji. */
function isWideCodePoint(cp: number): boolean {
  if (cp >= RI_LO && cp <= RI_HI) return true;
  if (isWideEastAsian(cp)) return true;
  if (cp >= EMOJI_LO && cp <= EMOJI_HI) return true;
  return cp >= MISC_SYM_LO && cp <= MISC_SYM_HI;
}

const VARIATION_SELECTOR = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const COMBINING_MARK = /\p{M}/u;
const INHERITED_MARK = /\p{Script=Inherited}/u;
const ZWJ = "\u200D";

/**
 * Mark chiếm một ô riêng khi đứng sau ký tự nền trong một grapheme cluster.
 *
 * Accent gắn trực tiếp lên glyph (Script=Inherited như U+0301) là non-spacing:
 * chồng lên ký tự trước nên không tốn cột. Các mark của chữ viết có complex
 * shaping mà terminal phải cấp thêm ô (virama Devanagari U+094D, nguyên âm
 * Thai U+0E34...), variation selector (FE00–FE0F, E0100–E01EF — ký hiệu "đổi
 * thành dạng wide" như U+FE0F) và ZWJ (ghép emoji thành một glyph rộng) thì
 * +1 mỗi ký tự.
 */
function isSpacingMark(char: string): boolean {
  if (char === ZWJ) return true;
  if (VARIATION_SELECTOR.test(char)) return true;
  return COMBINING_MARK.test(char) && !INHERITED_MARK.test(char);
}

/** Kiểm tra nhanh một đoạn có thể là emoji RGI. */
function couldBeEmoji(segment: string): boolean {
  const cp = segment.codePointAt(0);
  if (cp === undefined) return false;
  return (
    (cp >= EMOJI_LO && cp <= EMOJI_HI) ||
    (cp >= MISC_TECH_LO && cp <= MISC_TECH_HI) ||
    (cp >= STAR_LO && cp <= STAR_HI) ||
    segment.includes("\uFE0F") ||
    segment.length > 2
  );
}

/** Chiều rộng của một grapheme theo luật terminal. */
function graphemeWidth(segment: string): number {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code >= SPACE_CODE && code <= TILDE_CODE) return 1;
    if (code === TAB_CODE) return TAB_WIDTH;
  }
  if (ZERO_WIDTH_REGEX.test(segment)) return 0;
  if (couldBeEmoji(segment) && /^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}-\u{2B55}]$/u.test(segment)) return 2;
  const base = segment.replace(LEADING_NON_PRINTING, "");
  const cp = base.codePointAt(0);
  if (cp === undefined) return 0;

  if (isWideCodePoint(cp)) return 2;
  return 1;
}

/**
 * Chiều rộng của một cluster nhiều mã: cộng dồn các mã còn lại sau ký tự mẹ.
 *
 * Intl.Segmenter có thể gộp nhiều mark/mã thành một cluster; terminal chỉ cấp ô
 * cho một số mark nhất định (xem isSpacingMark). Bản cũ trả width của riêng ký
 * tự mẹ nên bỏ qua toàn bộ các ô đó — văn bản Devanagari/Tamil/Thái bị lệch cột.
 */
function clusterWidth(segment: string): number {
  const base = segment.replace(LEADING_NON_PRINTING, "");
  if (base.length === 0) return 0;
  const baseCp = base.codePointAt(0);
  if (baseCp === undefined) return 0;
  let width = graphemeWidth(base);
  const rest = base.slice(String.fromCodePoint(baseCp).length);
  for (const char of rest) {
    if (isSpacingMark(char)) width += 1;
  }
  return width;
}

/** Remove ANSI/OSC escape sequences from a string, keeping visible text. */
function stripEscapeSequences(clean: string): string {
  let stripped = "";
  let copyFrom = 0;
  let idx = clean.indexOf(ESC);
  while (idx !== -1) {
    const len = ansiCodeLength(clean, idx);
    if (len > 0) {
      stripped += clean.slice(copyFrom, idx);
      idx += len;
      copyFrom = idx;
    } else {
      idx++;
    }
    idx = clean.indexOf(ESC, idx);
  }
  return stripped + clean.slice(copyFrom);
}
/** Chiều rộng hiển thị của chuỗi (không tính mã màu). */
export function visibleWidth(str: string): number {
  if (str.length === 0) return 0;

  const fast = asciiVisibleWidth(str);
  if (fast !== -1) return fast;

  const cached = widthCache.get(str);
  if (cached !== undefined) return cached;

  let clean = str;
  if (str.includes("\t")) clean = clean.replace(/\t/g, "   ");

  clean = stripEscapeSequences(clean);

  let width = 0;
  for (const { segment } of graphemeSegmenter.segment(clean)) {
    width += clusterWidth(segment);
  }

  if (widthCache.size >= WIDTH_CACHE_SIZE) {
    const first = widthCache.keys().next().value;
    if (first !== undefined) widthCache.delete(first);
  }
  widthCache.set(str, width);
  return width;
}
