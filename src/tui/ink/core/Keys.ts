/*
 * Remaining numeric literals are data (color tables, key codes, binary
 * signatures) -- not magic numbers.
 */
/* eslint-disable no-magic-numbers */
// Keys - nhận diện phím bấm từ terminal

// Bắt chước nguyên tắc pi-tui keys.ts:
//   - Hỗ trợ cả sequence cổ điển và giao thức Kitty
//   - matchesKey(data, keyId) khớp phím theo danh tính
//   - parseKey(data) trả về nhãn phím
//   - Key.* tạo danh tính phím an toàn kiểu
// Port sang TSX riêng, không copy code trực tiếp.
//
// Iteration 102: matching cluster (constants + matchers + matchesKey) tách sang
// keys-match-table.ts (file-level max-lines). Public API giữ nguyên qua re-export.
/* eslint-disable complexity */

import {
  SYMBOL_KEYS,
  CODEPOINTS,
  FUNCTIONAL_CODEPOINTS,
  ARROW_CODEPOINTS,
  MODIFIERS,
  LOCK_MASK,
  KITTY_FUNCTIONAL_PUA_START,
  KITTY_FUNCTIONAL_PUA_END,
  LEGACY_SEQUENCE_KEY_IDS,
  normalizeKittyCodepoint,
  normalizeShiftedLetter,
  formatWithModifiers,
  isWindowsTerminal,
  parseKittySequence,
  logicalShiftedSymbol,
  parseModifyOtherKeys,
  isKittyProtocolActive,
} from "./keys-match-table.js";

// Re-export: public API cũ (consumers + index.ts `export *` + tests).
export {
  setKittyProtocolActive,
  isKittyProtocolActive,
  matchesKeyId,
  parseKeyId,
  getPhysicalKeyForShiftedSymbol,
} from "./keys-match-table.js";
export { matchesKey } from "./keys-matches.js";
export type { KeyEventType, ParsedKittySequence, ParsedModifyOtherKeys } from "./keys-match-table.js";

/**
 * Sự kiện vừa phân tích có phải nhả phím không.
 * Chỉ hữu ích khi Kitty flag 2 (report event types) đang bật.
 * Nội dung bracketed paste không bao giờ bị coi là release, dù bên trong có
 * chuỗi giống ":3F" (ví dụ địa chỉ MAC "90:62:3F:A5").
 */
export function isKeyRelease(data: string): boolean {
  if (data.includes("\x1b[200~")) return false;
  const releaseSuffixes = [":3u", ":3~", ":3A", ":3B", ":3C", ":3D", ":3H", ":3F", ":3P", ":3Q", ":3S"];
  return releaseSuffixes.some((suffix) => data.includes(suffix));
}

/** Sự kiện vừa phân tích có phải lặp phím không (giữ phím). */
export function isKeyRepeat(data: string): boolean {
  if (data.includes("\x1b[200~")) return false;
  const repeatSuffixes = [":2u", ":2~", ":2A", ":2B", ":2C", ":2D", ":2H", ":2F", ":2P", ":2Q", ":2S"];
  return repeatSuffixes.some((suffix) => data.includes(suffix));
}

export function formatParsedKey(codepoint: number, modifier: number, baseLayoutKey?: number): string | undefined {
  const normalized = normalizeKittyCodepoint(codepoint);
  const identity = normalizeShiftedLetter(normalized, modifier);
  const isLatinLetter = identity >= 97 && identity <= 122;
  const isDigit = identity >= 48 && identity <= 57;
  const isSymbol = SYMBOL_KEYS.has(String.fromCharCode(identity));
  const effective = isLatinLetter || isDigit || isSymbol ? identity : (baseLayoutKey ?? identity);

  let name: string | undefined;
  if (effective === CODEPOINTS.escape) name = "escape";
  else if (effective === CODEPOINTS.tab) name = "tab";
  else if (effective === CODEPOINTS.enter || effective === CODEPOINTS.kpEnter) name = "enter";
  else if (effective === CODEPOINTS.space) name = "space";
  else if (effective === CODEPOINTS.backspace) name = "backspace";
  else if (effective === FUNCTIONAL_CODEPOINTS.delete) name = "delete";
  else if (effective === FUNCTIONAL_CODEPOINTS.insert) name = "insert";
  else if (effective === FUNCTIONAL_CODEPOINTS.home) name = "home";
  else if (effective === FUNCTIONAL_CODEPOINTS.end) name = "end";
  else if (effective === FUNCTIONAL_CODEPOINTS.pageUp) name = "pageUp";
  else if (effective === FUNCTIONAL_CODEPOINTS.pageDown) name = "pageDown";
  else if (effective <= FUNCTIONAL_CODEPOINTS.f1 && effective >= FUNCTIONAL_CODEPOINTS.f12) name = `f${FUNCTIONAL_CODEPOINTS.f1 - effective + 1}`;
  else if (effective === ARROW_CODEPOINTS.up) name = "up";
  else if (effective === ARROW_CODEPOINTS.down) name = "down";
  else if (effective === ARROW_CODEPOINTS.left) name = "left";
  else if (effective === ARROW_CODEPOINTS.right) name = "right";
  else if (effective >= 48 && effective <= 57) name = String.fromCharCode(effective);
  else if (effective >= 97 && effective <= 122) name = String.fromCharCode(effective);
  else if (SYMBOL_KEYS.has(String.fromCharCode(effective))) name = String.fromCharCode(effective);

  if (!name) return undefined;
  return formatWithModifiers(name, modifier);
}

function matchSimpleKeySequence(data: string, kittyProtocolActive: boolean): string | undefined {
  if (data === "\t") return "tab";
  if (data === "\r" || (!kittyProtocolActive && data === "\n") || data === "\x1bOM") return "enter";
  if (data === "\x00") return "ctrl+space";
  if (data === " ") return "space";
  if (data === "\x7f") return "backspace";
  if (data === "\x08") return isWindowsTerminal() ? "ctrl+backspace" : "backspace";
  if (data === "\x1b[Z") return "shift+tab";
  if (!kittyProtocolActive && data === "\x1b\r") return "alt+enter";
  if (!kittyProtocolActive && data === "\x1b ") return "alt+space";
  if (data === "\x1b\x7f" || data === "\x1b\b") return "alt+backspace";
  if (!kittyProtocolActive && data === "\x1bB") return "alt+left";
  if (!kittyProtocolActive && data === "\x1bF") return "alt+right";
  if (!kittyProtocolActive && data.length === 2 && data[0] === "\x1b") {
    const code = data.charCodeAt(1);
    if (code >= 1 && code <= 26) return `ctrl+alt+${String.fromCharCode(code + 96)}`;
    const k = String.fromCharCode(code);
    if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57) || SYMBOL_KEYS.has(k)) return `alt+${k}`;
  }
  return undefined;
}

export function parseKey(data: string): string | undefined {
  const kitty = parseKittySequence(data);
  if (kitty) {
    const shifted = logicalShiftedSymbol(kitty.shiftedKey, kitty.modifier, SYMBOL_KEYS);
    return formatParsedKey(
      shifted?.codepoint ?? kitty.codepoint,
      shifted?.modifier ?? kitty.modifier,
      kitty.baseLayoutKey,
    );
  }
  const mok = parseModifyOtherKeys(data);
  if (mok) return formatParsedKey(mok.codepoint, mok.modifier);

  if (isKittyProtocolActive() && (data === "\x1b\r" || data === "\n")) return "shift+enter";
  const legacy = LEGACY_SEQUENCE_KEY_IDS[data];
  if (legacy) return legacy;

  if (data === "\x1b") return "escape";
  if (data === "\x1c") return "ctrl+\\";
  if (data === "\x1d") return "ctrl+]";
  if (data === "\x1f") return "ctrl+-";
  if (data === "\x1b\x1b") return "ctrl+alt+[";
  if (data === "\x1b\x1c") return "ctrl+alt+\\";
  if (data === "\x1b\x1d") return "ctrl+alt+]";
  if (data === "\x1b\x1f") return "ctrl+alt+-";
  const simpleKey = matchSimpleKeySequence(data, isKittyProtocolActive());
  if (simpleKey !== undefined) return simpleKey;
  if (data === "\x1b[A") return "up";
  if (data === "\x1b[B") return "down";
  if (data === "\x1b[C") return "right";
  if (data === "\x1b[D") return "left";
  if (data === "\x1b[H" || data === "\x1bOH") return "home";
  if (data === "\x1b[F" || data === "\x1bOF") return "end";
  if (data === "\x1b[3~") return "delete";
  if (data === "\x1b[5~") return "pageUp";
  if (data === "\x1b[6~") return "pageDown";

  if (data.length === 1) {
    const code = data.charCodeAt(0);
    if (code >= 1 && code <= 26) return `ctrl+${String.fromCharCode(code + 96)}`;
    if (code >= 32 && code <= 126) return data;
  }
  return undefined;
}

/** Đọc chuỗi modifyOtherKeys (CSI 27 ; mod ; keycode ~) thành ký tự in được. */
export function decodeModifyOtherKeysPrintable(data: string): string | undefined {
  const m = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
  if (!m) return undefined;
  const modRaw = m[1];
  const codeRaw = m[2];
  if (modRaw === undefined || codeRaw === undefined) return undefined;
  const modifier = (Number.parseInt(modRaw, 10) - 1) & ~LOCK_MASK;
  if ((modifier & ~MODIFIERS.shift) !== 0) return undefined;
  const codepoint = Number.parseInt(codeRaw, 10);
  if (!Number.isFinite(codepoint) || codepoint < 32) return undefined;
  try {
    return String.fromCodePoint(codepoint);
  } catch {
    return undefined;
  }
}

/**
 * Giải mã một sequence bàn phím thành ký tự in được, nếu đó là ký tự người dùng gõ.
 *
 * Khi Kitty protocol flag 1 (disambiguate) bật, terminal gửi CSI-u cho MỌI phím,
 * kể cả ký tự thuần. Khi không bật Kitty, xterm modifyOtherKeys là đường dự phòng.
 * Chỉ nhận phím thuần hoặc có Shift; từ chối Ctrl/Alt/Super để không chèn nhầm
 * ký tự từ sự kiện chỉ mang modifier.
 */
export function decodePrintableKey(data: string): string | undefined {
  return decodeKittyPrintable(data) ?? decodeModifyOtherKeysPrintable(data);
}

/** Giải mã chuỗi CSI-u printable Kitty. */
export function decodeKittyPrintable(data: string): string | undefined {
  const m = /^\x1b\[(\d+)(?::(\d*))?(?::(\d+))?(?:;(\d+))?(?::(\d+))?u$/.exec(data);
  if (!m) return undefined;
  const codepoint = Number.parseInt(m[1] ?? "", 10);
  if (!Number.isFinite(codepoint)) return undefined;
  const mod = m[4] ? Number.parseInt(m[4], 10) : 1;
  const modifier = Number.isFinite(mod) ? mod - 1 : 0;
  const allowed = MODIFIERS.shift | LOCK_MASK;
  if ((modifier & ~allowed) !== 0) return undefined;
  if (modifier & (MODIFIERS.alt | MODIFIERS.ctrl)) return undefined;
  // For printable decoding, use the primary codepoint (the character produced).
  // The shifted keycode (m[2]) is the physical key, not the character produced.
  // Do NOT normalize letter case - the primary codepoint IS the character produced.
  const effective = normalizeKittyCodepoint(codepoint);
  if (!Number.isFinite(effective) || effective < 32) return undefined;
  if (effective >= KITTY_FUNCTIONAL_PUA_START && effective <= KITTY_FUNCTIONAL_PUA_END) return undefined;
  try {
    return String.fromCodePoint(effective);
  } catch {
    return undefined;
  }
}

type CombinedModifier<K extends string> =
  | `ctrl+${K}` | `shift+${K}` | `alt+${K}` | `super+${K}`
  | `ctrl+shift+${K}` | `ctrl+alt+${K}` | `ctrl+super+${K}`
  | `shift+alt+${K}` | `alt+super+${K}` | `super+shift+${K}`
  | `ctrl+shift+alt+${K}` | `ctrl+shift+super+${K}` | `ctrl+alt+super+${K}`
  | `shift+alt+super+${K}` | `ctrl+shift+alt+super+${K}`;

export const Key = {
  escape: "escape",
  enter: "enter",
  tab: "tab",
  backspace: "backspace",
  space: "space",
  up: "up", down: "down", left: "left", right: "right",
  home: "home", end: "end", pageUp: "pageUp", pageDown: "pageDown",
  delete: "delete", insert: "insert", clear: "clear",
  f1: "f1", f2: "f2", f3: "f3", f4: "f4", f5: "f5", f6: "f6",
  f7: "f7", f8: "f8", f9: "f9", f10: "f10", f11: "f11", f12: "f12",
  backtick: "`", hyphen: "-", equals: "=", leftbracket: "[", rightbracket: "]",
  backslash: "\\", semicolon: ";", quote: "'", comma: ",", period: ".", slash: "/",
  exclamation: "!", at: "@", hash: "#", dollar: "$", percent: "%", caret: "^",
  ampersand: "&", asterisk: "*", leftparen: "(", rightparen: ")", underscore: "_",
  plus: "+", pipe: "|", tilde: "~", leftbrace: "{", rightbrace: "}", colon: ":",
  lessthan: "<", greaterthan: ">", question: "?",
  ctrl: <K extends string>(key: K): `ctrl+${K}` => `ctrl+${key}`,
  shift: <K extends string>(key: K): `shift+${K}` => `shift+${key}`,
  alt: <K extends string>(key: K): `alt+${K}` => `alt+${key}`,
  super: <K extends string>(key: K): `super+${K}` => `super+${key}`,
  ctrlShift: <K extends string>(key: K): CombinedModifier<K> => `ctrl+shift+${key}` as CombinedModifier<K>,
  ctrlAlt: <K extends string>(key: K): CombinedModifier<K> => `ctrl+alt+${key}` as CombinedModifier<K>,
  ctrlSuper: <K extends string>(key: K): CombinedModifier<K> => `ctrl+super+${key}` as CombinedModifier<K>,
  shiftAlt: <K extends string>(key: K): CombinedModifier<K> => `shift+alt+${key}` as CombinedModifier<K>,
  altSuper: <K extends string>(key: K): CombinedModifier<K> => `alt+super+${key}` as CombinedModifier<K>,
  superShift: <K extends string>(key: K): CombinedModifier<K> => `super+shift+${key}` as CombinedModifier<K>,
  ctrlShiftAlt: <K extends string>(key: K): CombinedModifier<K> => `ctrl+shift+alt+${key}` as CombinedModifier<K>,
  ctrlShiftSuper: <K extends string>(key: K): CombinedModifier<K> => `ctrl+shift+super+${key}` as CombinedModifier<K>,
  ctrlAltSuper: <K extends string>(key: K): CombinedModifier<K> => `ctrl+alt+super+${key}` as CombinedModifier<K>,
  shiftAltSuper: <K extends string>(key: K): CombinedModifier<K> => `shift+alt+super+${key}` as CombinedModifier<K>,
  ctrlShiftAltSuper: <K extends string>(key: K): CombinedModifier<K> => `ctrl+shift+alt+super+${key}` as CombinedModifier<K>,
};