/*
 * Remaining numeric literals are data (color tables, key codes, binary
 * signatures) -- not magic numbers.
 */
/* eslint-disable no-magic-numbers */
// SPDX-License-Identifier: Apache-2.0
/**
 * Keys matching table (tách từ Keys.ts — Iteration 102, file-level max-lines):
 * constants protocol (Kitty/legacy/modifyOtherKeys) + low-level matchers +
 * matchesKey. Keys.ts giữ phần parse/decode + Key object và re-export public API.
 */
/* eslint-disable complexity */

export type KeyEventType = "press" | "repeat" | "release";

export const SYMBOL_KEYS = new Set([
  "`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/",
  "!", "@", "#", "$", "%", "^", "&", "*", "(", ")", "_",
  "+", "|", "~", "{", "}", ":", "<", ">", "?",
]);

/** Phím symbol cần Shift để tạo ra trên bàn phím Mỹ (dùng cho logical shift matching). */
const SHIFTED_SYMBOL_KEYS = new Set("~!@#$%^&*()_+|{}:<>?");

export const MODIFIERS = { shift: 1, alt: 2, ctrl: 4, super: 8 } as const;
export const LOCK_MASK = 64 + 128; // Caps Lock + Num Lock
export const CODEPOINTS = {
  escape: 27, tab: 9, enter: 13, space: 32, backspace: 127, kpEnter: 57414,
} as const;
export const ARROW_CODEPOINTS = { up: -1, down: -2, right: -3, left: -4 } as const;
export const FUNCTIONAL_CODEPOINTS = {
  delete: -10, insert: -11, pageUp: -12, pageDown: -13,
  home: -14, end: -15, f1: -21, f2: -22, f3: -23, f4: -24, f5: -25,
  f6: -26, f7: -27, f8: -28, f9: -29, f10: -30, f11: -31, f12: -32,
} as const;

export const KITTY_FUNCTIONAL_PUA_START = 57344;
export const KITTY_FUNCTIONAL_PUA_END = 63743;

const KITTY_FUNCTIONAL_KEY_EQUIVALENTS = new Map<number, number>([
  [57399, 48], [57400, 49], [57401, 50], [57402, 51], [57403, 52], [57404, 53],
  [57405, 54], [57406, 55], [57407, 56], [57408, 57], [57409, 46], [57410, 47],
  [57411, 42], [57412, 45], [57413, 43], [57415, 61], [57416, 44],
  [57417, ARROW_CODEPOINTS.left], [57418, ARROW_CODEPOINTS.right],
  [57419, ARROW_CODEPOINTS.up], [57420, ARROW_CODEPOINTS.down],
  [57421, FUNCTIONAL_CODEPOINTS.pageUp], [57422, FUNCTIONAL_CODEPOINTS.pageDown],
  [57423, FUNCTIONAL_CODEPOINTS.home], [57424, FUNCTIONAL_CODEPOINTS.end],
  [57425, FUNCTIONAL_CODEPOINTS.insert], [57426, FUNCTIONAL_CODEPOINTS.delete],
]);

export const LEGACY_KEY_SEQUENCES = {
  up: ["\x1b[A", "\x1bOA"],
  down: ["\x1b[B", "\x1bOB"],
  right: ["\x1b[C", "\x1bOC"],
  left: ["\x1b[D", "\x1bOD"],
  home: ["\x1b[H", "\x1bOH", "\x1b[1~", "\x1b[7~"],
  end: ["\x1b[F", "\x1bOF", "\x1b[4~", "\x1b[8~"],
  insert: ["\x1b[2~"],
  delete: ["\x1b[3~"],
  pageUp: ["\x1b[5~", "\x1b[[5~"],
  pageDown: ["\x1b[6~", "\x1b[[6~"],
  clear: ["\x1b[E", "\x1bOE"],
  f1: ["\x1bOP", "\x1b[11~", "\x1b[[A"],
  f2: ["\x1bOQ", "\x1b[12~", "\x1b[[B"],
  f3: ["\x1bOR", "\x1b[13~", "\x1b[[C"],
  f4: ["\x1bOS", "\x1b[14~", "\x1b[[D"],
  f5: ["\x1b[15~", "\x1b[[E"],
  f6: ["\x1b[17~"],
  f7: ["\x1b[18~"],
  f8: ["\x1b[19~"],
  f9: ["\x1b[20~"],
  f10: ["\x1b[21~"],
  f11: ["\x1b[23~"],
  f12: ["\x1b[24~"],
} as const;

const LEGACY_SHIFT_SEQUENCES = {
  up: ["\x1b[a"], down: ["\x1b[b"], right: ["\x1b[c"], left: ["\x1b[d"],
  clear: ["\x1b[e"],
  insert: ["\x1b[2$"], delete: ["\x1b[3$"], pageUp: ["\x1b[5$"],
  pageDown: ["\x1b[6$"], home: ["\x1b[7$"], end: ["\x1b[8$"],
} as const;

const LEGACY_CTRL_SEQUENCES = {
  up: ["\x1bOa"], down: ["\x1bOb"], right: ["\x1bOc"], left: ["\x1bOd"],
  clear: ["\x1bOe"],
  insert: ["\x1b[2^"], delete: ["\x1b[3^"], pageUp: ["\x1b[5^"],
  pageDown: ["\x1b[6^"], home: ["\x1b[7^"], end: ["\x1b[8^"],
} as const;

export const LEGACY_SEQUENCE_KEY_IDS: Record<string, string> = {
  "\x1bOA": "up", "\x1bOB": "down", "\x1bOC": "right", "\x1bOD": "left",
  "\x1bOH": "home", "\x1bOF": "end", "\x1b[E": "clear", "\x1bOE": "clear",
  "\x1bOe": "ctrl+clear", "\x1b[e": "shift+clear", "\x1b[2~": "insert",
  "\x1b[2$": "shift+insert", "\x1b[2^": "ctrl+insert", "\x1b[3$": "shift+delete",
  "\x1b[3^": "ctrl+delete", "\x1b[[5~": "pageUp", "\x1b[[6~": "pageDown",
  "\x1b[a": "shift+up", "\x1b[b": "shift+down", "\x1b[c": "shift+right",
  "\x1b[d": "shift+left", "\x1bOa": "ctrl+up", "\x1bOb": "ctrl+down",
  "\x1bOc": "ctrl+right", "\x1bOd": "ctrl+left", "\x1b[5$": "shift+pageUp",
  "\x1b[6$": "shift+pageDown", "\x1b[7$": "shift+home", "\x1b[8$": "shift+end",
  "\x1b[5^": "ctrl+pageUp", "\x1b[6^": "ctrl+pageDown", "\x1b[7^": "ctrl+home",
  "\x1b[8^": "ctrl+end", "\x1bOP": "f1", "\x1bOQ": "f2", "\x1bOR": "f3",
  "\x1bOS": "f4", "\x1b[11~": "f1", "\x1b[12~": "f2", "\x1b[13~": "f3",
  "\x1b[14~": "f4", "\x1b[[A": "f1", "\x1b[[B": "f2", "\x1b[[C": "f3",
  "\x1b[[D": "f4", "\x1b[[E": "f5", "\x1b[15~": "f5", "\x1b[17~": "f6",
  "\x1b[18~": "f7", "\x1b[19~": "f8", "\x1b[20~": "f9", "\x1b[21~": "f10",
  "\x1b[23~": "f11", "\x1b[24~": "f12",
  "\x1bP": "alt+up", "\x1bN": "alt+down",
  "\x1b[1~": "home", "\x1b[4~": "end",
  // Extended legacy sequences
  "\x1c": "ctrl+\\", "\x1d": "ctrl+]", "\x1f": "ctrl+-",
  "\x1b\x1b": "ctrl+alt+[", "\x1b\x1c": "ctrl+alt+\\", "\x1b\x1d": "ctrl+alt+]", "\x1b\x1f": "ctrl+alt+-",
  "\x1b ": "alt+space", "\x1bB": "alt+left", "\x1bF": "alt+right",
} as const;

type LegacyModifierKey = keyof typeof LEGACY_SHIFT_SEQUENCES;

let kittyProtocolActive = false;

/** Kiểu sự kiện bàn phím (Kitty protocol flag 2). */
export function setKittyProtocolActive(active: boolean): void {
  kittyProtocolActive = active;
}

export function isKittyProtocolActive(): boolean {
  return kittyProtocolActive;
}

export function normalizeKittyCodepoint(codepoint: number): number {
  return KITTY_FUNCTIONAL_KEY_EQUIVALENTS.get(codepoint) ?? codepoint;
}

export function normalizeShiftedLetter(codepoint: number, modifier: number): number {
  const effective = modifier & ~LOCK_MASK;
  if ((effective & MODIFIERS.shift) !== 0 && codepoint >= 65 && codepoint <= 90) {
    return codepoint + 32;
  }
  return codepoint;
}

function parseEventType(raw: string | undefined): KeyEventType {
  if (!raw) return "press";
  const type = Number.parseInt(raw, 10);
  if (type === 2) return "repeat";
  if (type === 3) return "release";
  return "press";
}

export interface ParsedKittySequence {
  codepoint: number;
  shiftedKey?: number;
  baseLayoutKey?: number;
  modifier: number;
  eventType: KeyEventType;
}

function parseFunctionalKittySequence(func: RegExpExecArray | null): ParsedKittySequence | null {
  // Functional keys: \x1b[<num>~ or \x1b[<num>;<mod>~ or \x1b[<num>;<mod>:<event>~
  if (!func) return null;
  {
    const keyNumRaw = func[1];
    if (keyNumRaw === undefined) return null;
    const keyNum = Number.parseInt(keyNumRaw, 10);
    const mod = func[2] ? Number.parseInt(func[2], 10) : 1;
    const table: Record<number, number> = {
      2: FUNCTIONAL_CODEPOINTS.insert, 3: FUNCTIONAL_CODEPOINTS.delete,
      5: FUNCTIONAL_CODEPOINTS.pageUp, 6: FUNCTIONAL_CODEPOINTS.pageDown,
      7: FUNCTIONAL_CODEPOINTS.home, 8: FUNCTIONAL_CODEPOINTS.end,
      11: FUNCTIONAL_CODEPOINTS.f1, 12: FUNCTIONAL_CODEPOINTS.f2, 13: FUNCTIONAL_CODEPOINTS.f3,
      14: FUNCTIONAL_CODEPOINTS.f4, 15: FUNCTIONAL_CODEPOINTS.f5, 17: FUNCTIONAL_CODEPOINTS.f6,
      18: FUNCTIONAL_CODEPOINTS.f7, 19: FUNCTIONAL_CODEPOINTS.f8, 20: FUNCTIONAL_CODEPOINTS.f9,
      21: FUNCTIONAL_CODEPOINTS.f10, 23: FUNCTIONAL_CODEPOINTS.f11, 24: FUNCTIONAL_CODEPOINTS.f12,
    };
    const cp = table[keyNum];
    if (cp !== undefined) {
      return { codepoint: cp, modifier: mod - 1, eventType: parseEventType(func[3]) };
    }
  }

  return null;
}

function parseArrowKittySequence(arrow: RegExpExecArray | null): ParsedKittySequence | null {
  if (!arrow) return null;
  const modRaw = arrow[1];
  const arrowKey = arrow[3];
  if (modRaw === undefined || arrowKey === undefined) return null;
  const mod = Number.parseInt(modRaw, 10);
  const codes: Record<string, number> = { A: -1, B: -2, C: -3, D: -4 };
  const codepoint = codes[arrowKey];
  if (codepoint === undefined) return null;
  return { codepoint, modifier: mod - 1, eventType: parseEventType(arrow[2]) };
}

function parseFkeyKittySequence(fkey: RegExpExecArray | null): ParsedKittySequence | null {
  if (!fkey) return null;
  const mod = fkey[1] ? Number.parseInt(fkey[1], 10) : 1;
  const fkeyLetter = fkey[3];
  if (fkeyLetter === undefined) return null;
  const table: Record<string, number> = { P: FUNCTIONAL_CODEPOINTS.f1, Q: FUNCTIONAL_CODEPOINTS.f2, S: FUNCTIONAL_CODEPOINTS.f4 };
  const codepoint = table[fkeyLetter];
  if (codepoint === undefined) return null;
  return { codepoint, modifier: mod - 1, eventType: parseEventType(fkey[2]) };
}

export function parseKittySequence(data: string): ParsedKittySequence | null {
  // CSI u format with alternate keys (flag 4):
  // \x1b[<codepoint>u
  // \x1b[<codepoint>;<mod>u
  // \x1b[<codepoint>:<event>u
  // \x1b[<codepoint>;<mod>:<event>u
  // \x1b[<codepoint>:<shifted>;<mod>u
  // \x1b[<codepoint>:<shifted>:<base>;<mod>u
  // \x1b[<codepoint>::<base>;<mod>u (no shifted key, only base)
  const csi = /^\x1b\[(\d+)(?::(\d*))?(?::(\d+))?(?:;(\d+))?(?::(\d+))?u$/.exec(data);
  if (csi) {
    const codepointRaw = csi[1];
    if (codepointRaw === undefined) return null;
    const codepoint = Number.parseInt(codepointRaw, 10);
    const shifted = csi[2] && csi[2].length > 0 ? Number.parseInt(csi[2], 10) : undefined;
    const base = csi[3] ? Number.parseInt(csi[3], 10) : undefined;
    const mod = csi[4] ? Number.parseInt(csi[4], 10) : 1;
    return { codepoint, shiftedKey: shifted, baseLayoutKey: base, modifier: mod - 1, eventType: parseEventType(csi[5]) };
  }

  // Arrow keys with modifier: \x1b[1;<mod>A/B/C/D or \x1b[1;<mod>:<event>A/B/C/D
  const arrowResult = parseArrowKittySequence(/^\x1b\[1;(\d+)(?::(\d+))?([ABCD])$/.exec(data));
  if (arrowResult) return arrowResult;

  const func = /^\x1b\[(\d+)(?:;(\d+))?(?::(\d+))?~$/.exec(data);
  const funcResult = parseFunctionalKittySequence(func);
  if (funcResult) return funcResult;

  // Home/End with modifier: \x1b[1;<mod>H/F or \x1b[1;<mod>:<event>H/F
  const homeEnd = /^\x1b\[1;(\d+)(?::(\d+))?([HF])$/.exec(data);
  if (homeEnd) {
    const modRaw = homeEnd[1];
    if (modRaw === undefined) return null;
    const mod = Number.parseInt(modRaw, 10);
    const cp = homeEnd[3] === "H" ? FUNCTIONAL_CODEPOINTS.home : FUNCTIONAL_CODEPOINTS.end;
    return { codepoint: cp, modifier: mod - 1, eventType: parseEventType(homeEnd[2]) };
  }

  // F1, F2, F4: \x1b[P/Q/S or \x1b[1;<mod>P/Q/S or \x1b[1;<mod>:<event>P/Q/S
  // F3 is sent as \x1b[13~ because \x1b[1;<mod>R collides with cursor position reports.
  const fkeyResult = parseFkeyKittySequence(/^\x1b\[(?:1;(\d+)(?::(\d+))?)?([PQS])$/.exec(data));
  if (fkeyResult) return fkeyResult;

  return null;
}

export interface ParsedModifyOtherKeys {
  codepoint: number;
  modifier: number;
}

export function parseModifyOtherKeys(data: string): ParsedModifyOtherKeys | null {
  const m = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
  if (!m) return null;
  const codeRaw = m[2];
  const modRaw = m[1];
  if (codeRaw === undefined || modRaw === undefined) return null;
  return { codepoint: Number.parseInt(codeRaw, 10), modifier: Number.parseInt(modRaw, 10) - 1 };
}

export function matchesLegacy(data: string, sequences: readonly string[]): boolean {
  return sequences.includes(data);
}

export function matchesLegacyModifier(data: string, key: LegacyModifierKey, modifier: number): boolean {
  if (modifier === MODIFIERS.shift) return matchesLegacy(data, LEGACY_SHIFT_SEQUENCES[key]);
  if (modifier === MODIFIERS.ctrl) return matchesLegacy(data, LEGACY_CTRL_SEQUENCES[key]);
  return false;
}

export function rawCtrlChar(key: string): string | null {
  const ch = key.toLowerCase();
  const code = ch.charCodeAt(0);
  if ((code >= 97 && code <= 122) || ch === "[" || ch === "\\" || ch === "]" || ch === "_") {
    return String.fromCharCode(code & 0x1f);
  }
  if (ch === "-") return String.fromCharCode(31);
  return null;
}

export function isWindowsTerminal(): boolean {
  return Boolean(process.env["WT_SESSION"]) && !process.env["SSH_CONNECTION"] && !process.env["SSH_CLIENT"] && !process.env["SSH_TTY"];
}

export function matchesRawBackspace(data: string, modifier: number): boolean {
  if (data === "\x7f") return modifier === 0;
  if (data !== "\x08") return false;
  return isWindowsTerminal() ? modifier === MODIFIERS.ctrl : modifier === 0;
}

/**
 * Logical shifted symbol matching.
 * Kitty reports symbols such as "+" as Shift plus the physical "=" key.
 * Bindings name the produced symbol, so consume that implicit Shift while preserving
 * Ctrl, Alt, and Super.
 */
export function logicalShiftedSymbol(
  codepoint: number | undefined,
  modifier: number,
  allowedSymbols: ReadonlySet<string>,
): { codepoint: number; modifier: number } | undefined {
  if (codepoint === undefined || (modifier & MODIFIERS.shift) === 0) return undefined;
  const normalized = normalizeKittyCodepoint(codepoint);
  if (!allowedSymbols.has(String.fromCharCode(normalized))) return undefined;
  return { codepoint: normalized, modifier: modifier & ~MODIFIERS.shift };
}

function matchesLogicalShiftMatches(
  parsed: ParsedKittySequence,
  actualMod: number,
  wantedMod: number,
  expectedCode: number,
): boolean {
  // Logical match for shifted symbols: terminal sends shifted codepoint (e.g., 43 for '+')
  // with shift modifier, but binding is for physical key (e.g., 61 for '=') with shift.
  // Check if the primary codepoint is a shifted symbol and shift is in modifier.
  const physicalForShifted = getPhysicalKeyForShiftedSymbol(normalizeKittyCodepoint(parsed.codepoint));
  if (physicalForShifted !== undefined && (actualMod & MODIFIERS.shift) !== 0) {
    // Terminal sent shifted symbol with shift modifier.
    // Match if expected codepoint is the physical key and expected modifier includes shift.
    const expectedCodeNorm = normalizeKittyCodepoint(expectedCode);
    if (expectedCodeNorm === physicalForShifted && (wantedMod & MODIFIERS.shift) !== 0) {
      // Also ensure other modifiers (ctrl, alt, super) match
      const otherMods = MODIFIERS.ctrl | MODIFIERS.alt | MODIFIERS.super;
      if ((actualMod & otherMods) === (wantedMod & otherMods)) {
        return true;
      }
    }
  }

  // Logical match using shiftedKey (alternate keys flag 4): terminal reports shifted key separately
  const shifted = logicalShiftedSymbol(parsed.shiftedKey, actualMod, SYMBOL_KEYS);
  if (shifted && (shifted.modifier & ~LOCK_MASK) === wantedMod && shifted.codepoint === normalizeKittyCodepoint(expectedCode)) {
    return true;
  }

  // Additional logical match: terminal reports shifted symbol with shift modifier
  // but binding is for the shifted symbol itself (no modifier expected).
  // e.g., terminal sends \x1b[43:61;2u (primary=43='+', shifted=61='=', modifier=shift)
  // and binding is for '+' (no modifier).
  // This matches when the primary codepoint matches the expected codepoint,
  // shift is the only modifier present, and binding expects no modifier.
  if (wantedMod === 0 && (actualMod & MODIFIERS.shift) !== 0) {
    const otherMods = MODIFIERS.ctrl | MODIFIERS.alt | MODIFIERS.super;
    if ((actualMod & otherMods) === 0) {
      // Only shift modifier present, primary codepoint matches expected
      if (normalizeKittyCodepoint(parsed.codepoint) === normalizeKittyCodepoint(expectedCode)) {
        return true;
      }
    }
  }

  return false;
}

/** Map shifted symbol codepoint to its physical (unshifted) keycode on US keyboard. */
export function getPhysicalKeyForShiftedSymbol(shiftedCodepoint: number): number | undefined {
  // US keyboard shifted symbols -> physical key
  const map: Record<number, number> = {
    33: 49,   // ! -> 1
    64: 50,   // @ -> 2
    35: 51,   // # -> 3
    36: 52,   // $ -> 4
    37: 53,   // % -> 5
    94: 54,   // ^ -> 6
    38: 55,   // & -> 7
    42: 56,   // * -> 8
    40: 57,   // ( -> 9
    41: 48,   // ) -> 0
    95: 45,   // _ -> -
    43: 61,   // + -> =
    123: 91,  // { -> [
    125: 93,  // } -> ]
    124: 92,  // | -> \
    58: 59,   // : -> ;
    34: 39,   // " -> '
    60: 44,   // < -> ,
    62: 46,   // > -> .
    63: 47,   // ? -> /
    126: 96,  // ~ -> `
  };
  return map[shiftedCodepoint];
}

export function matchesKitty(data: string, expectedCode: number, expectedMod: number): boolean {
  const parsed = parseKittySequence(data);
  if (!parsed) return false;
  const actualMod = parsed.modifier & ~LOCK_MASK;
  const wantedMod = expectedMod & ~LOCK_MASK;

  const normCode = normalizeShiftedLetter(normalizeKittyCodepoint(parsed.codepoint), parsed.modifier);
  const normWanted = normalizeShiftedLetter(normalizeKittyCodepoint(expectedCode), expectedMod);

  // Physical match: primary codepoint and every reported modifier match.
  if (actualMod === wantedMod && normCode === normWanted) return true;

  if (matchesLogicalShiftMatches(parsed, actualMod, wantedMod, expectedCode)) return true;

  if (actualMod !== wantedMod) return false;

  // Alternate match: use base layout key for non-Latin keyboard layouts.
  // Only fall back to base layout key when the codepoint is NOT already a
  // recognized Latin letter (a-z) or symbol (e.g., /, -, [, ;, etc.).
  if (parsed.baseLayoutKey !== undefined && parsed.baseLayoutKey === expectedCode) {
    const cp = normCode;
    const isLatinLetter = cp >= 97 && cp <= 122;
    const isKnownSymbol = SYMBOL_KEYS.has(String.fromCharCode(cp));
    if (!isLatinLetter && !isKnownSymbol) return true;
  }

  return false;
}

export function matchesModifyOtherKeys(data: string, code: number, modifier: number): boolean {
  const parsed = parseModifyOtherKeys(data);
  if (!parsed) return false;
  return parsed.codepoint === code && parsed.modifier === modifier;
}

/**
 * Match xterm modifyOtherKeys format for printable keys with logical shift.
 */
export function matchesPrintableModifyOtherKeys(data: string, code: number, modifier: number): boolean {
  const parsed = parseModifyOtherKeys(data);
  if (!parsed) return false;
  const physical =
    parsed.modifier === modifier &&
    normalizeShiftedLetter(parsed.codepoint, parsed.modifier) === normalizeShiftedLetter(code, modifier);
  if (physical) return true;

  // Logical match for shifted symbols: terminal sends shifted codepoint (e.g., 43 for '+')
  // with shift modifier, but binding is for physical key (e.g., 61 for '=') with shift.
  const physicalForShifted = getPhysicalKeyForShiftedSymbol(normalizeKittyCodepoint(parsed.codepoint));
  if (physicalForShifted !== undefined && (parsed.modifier & MODIFIERS.shift) !== 0) {
    if (normalizeKittyCodepoint(code) === physicalForShifted && (modifier & MODIFIERS.shift) !== 0) {
      const otherMods = MODIFIERS.ctrl | MODIFIERS.alt | MODIFIERS.super;
      if ((parsed.modifier & otherMods) === (modifier & otherMods)) {
        return true;
      }
    }
  }

  const shifted = logicalShiftedSymbol(parsed.codepoint, parsed.modifier, SHIFTED_SYMBOL_KEYS);
  return shifted?.modifier === modifier && shifted.codepoint === code;
}

export function formatWithModifiers(keyName: string, modifier: number): string | undefined {
  const mods: string[] = [];
  const effective = modifier & ~LOCK_MASK;
  const supported = MODIFIERS.shift | MODIFIERS.ctrl | MODIFIERS.alt | MODIFIERS.super;
  if ((effective & ~supported) !== 0) return undefined;
  if (effective & MODIFIERS.shift) mods.push("shift");
  if (effective & MODIFIERS.ctrl) mods.push("ctrl");
  if (effective & MODIFIERS.alt) mods.push("alt");
  if (effective & MODIFIERS.super) mods.push("super");
  return mods.length > 0 ? `${mods.join("+")}+${keyName}` : keyName;
}

export function parseKeyId(keyId: string): { key: string; ctrl: boolean; shift: boolean; alt: boolean; super: boolean } | null {
  let key = keyId.toLowerCase();
  const mods = new Set<string>();
  while (true) {
    const name = ["shift", "alt", "ctrl", "super"].find((n) => key.startsWith(`${n}+`));
    if (!name) break;
    if (mods.has(name)) return null;
    mods.add(name);
    key = key.slice(name.length + 1);
  }
  if (!key || (key.includes("+") && key !== "+")) return null;
  return { key, ctrl: mods.has("ctrl"), shift: mods.has("shift"), alt: mods.has("alt"), super: mods.has("super") };
}

/**
 * So hai DANH TÍNH phím (không qua byte terminal).
 * Ink giao sự kiện đã chuẩn hóa (Ctrl+C = "c" + cờ ctrl), nên không thể dùng
 * matchesKey với dữ liệu thô. Hàm này so trực tiếp hai danh tính đã parse,
 * nhận cả biến thể thứ tự modifier và symbol cần Shift.
 */
export function matchesKeyId(actual: string, expected: string): boolean {
  const a = parseKeyId(actual);
  const b = parseKeyId(expected);
  if (!a || !b) return false;
  if (a.key !== b.key) return false;
  return a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt && a.super === b.super;
}
