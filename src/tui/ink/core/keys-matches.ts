// SPDX-License-Identifier: Apache-2.0
/**
 * Key matching (tách từ keys-match-table.ts — Iteration 102): 20 match*Key
 * functions + matchesKey dispatcher. Constants/low-level matchers nằm ở
 * keys-match-table.ts; state kitty đọc qua isKittyProtocolActive().
 */
/* eslint-disable complexity */

import {
  CODEPOINTS,
  MODIFIERS,
  ARROW_CODEPOINTS,
  FUNCTIONAL_CODEPOINTS,
  LEGACY_KEY_SEQUENCES,
  SYMBOL_KEYS,
  isKittyProtocolActive,
  matchesKitty,
  matchesModifyOtherKeys,
  matchesPrintableModifyOtherKeys,
  matchesLegacy,
  matchesLegacyModifier,
  matchesRawBackspace,
  rawCtrlChar,
  parseKeyId,
} from "./keys-match-table.js";

/** Bối cảnh khớp phím: dữ liệu thô + bitmask modifier. */
interface KeyMatchContext {
  data: string;
  modifier: number;
}

function matchEscapeKey({ data, modifier }: KeyMatchContext): boolean {
  return modifier === 0 && (data === "\x1b" || matchesKitty(data, CODEPOINTS.escape, 0) || matchesModifyOtherKeys(data, CODEPOINTS.escape, 0));
}

function matchSpaceKey({ data, modifier }: KeyMatchContext): boolean {
  if (!isKittyProtocolActive()) {
    if (modifier === MODIFIERS.ctrl && data === "\x00") return true;
    if (modifier === MODIFIERS.alt && data === "\x1b ") return true;
  }
  if (modifier === 0) return data === " " || matchesKitty(data, CODEPOINTS.space, 0) || matchesModifyOtherKeys(data, CODEPOINTS.space, 0);
  if (modifier === MODIFIERS.alt && !isKittyProtocolActive() && data === "\x1b ") return true;
  return matchesKitty(data, CODEPOINTS.space, modifier) || matchesModifyOtherKeys(data, CODEPOINTS.space, modifier);
}

function matchTabKey({ data, modifier }: KeyMatchContext): boolean {
  if (modifier === MODIFIERS.shift) return data === "\x1b[Z" || matchesKitty(data, CODEPOINTS.tab, MODIFIERS.shift) || matchesModifyOtherKeys(data, CODEPOINTS.tab, MODIFIERS.shift);
  if (modifier === 0) return data === "\t" || matchesKitty(data, CODEPOINTS.tab, 0);
  return matchesKitty(data, CODEPOINTS.tab, modifier) || matchesModifyOtherKeys(data, CODEPOINTS.tab, modifier);
}

function matchEnterKey({ data, modifier }: KeyMatchContext): boolean {
  if (modifier === MODIFIERS.shift) {
    if (matchesKitty(data, CODEPOINTS.enter, MODIFIERS.shift) || matchesKitty(data, CODEPOINTS.kpEnter, MODIFIERS.shift)) return true;
    if (matchesModifyOtherKeys(data, CODEPOINTS.enter, MODIFIERS.shift)) return true;
    if (isKittyProtocolActive()) return data === "\x1b\r" || data === "\n";
    return false;
  }
  if (modifier === MODIFIERS.alt) {
    if (matchesKitty(data, CODEPOINTS.enter, MODIFIERS.alt) || matchesKitty(data, CODEPOINTS.kpEnter, MODIFIERS.alt)) return true;
    if (matchesModifyOtherKeys(data, CODEPOINTS.enter, MODIFIERS.alt)) return true;
    return !isKittyProtocolActive() && data === "\x1b\r";
  }
  if (modifier === 0) {
    return data === "\r" || (!isKittyProtocolActive() && data === "\n") || data === "\x1bOM" || matchesKitty(data, CODEPOINTS.enter, 0) || matchesKitty(data, CODEPOINTS.kpEnter, 0);
  }
  return matchesKitty(data, CODEPOINTS.enter, modifier) || matchesKitty(data, CODEPOINTS.kpEnter, modifier) || matchesModifyOtherKeys(data, CODEPOINTS.enter, modifier);
}

function matchBackspaceKey({ data, modifier }: KeyMatchContext): boolean {
  if (modifier === MODIFIERS.alt) {
    if (data === "\x1b\x7f" || data === "\x1b\b") return true;
    return matchesKitty(data, CODEPOINTS.backspace, MODIFIERS.alt) || matchesModifyOtherKeys(data, CODEPOINTS.backspace, MODIFIERS.alt);
  }
  if (modifier === MODIFIERS.ctrl) {
    if (matchesRawBackspace(data, MODIFIERS.ctrl)) return true;
    return matchesKitty(data, CODEPOINTS.backspace, MODIFIERS.ctrl) || matchesModifyOtherKeys(data, CODEPOINTS.backspace, MODIFIERS.ctrl);
  }
  if (modifier === 0) return matchesRawBackspace(data, 0) || matchesKitty(data, CODEPOINTS.backspace, 0) || matchesModifyOtherKeys(data, CODEPOINTS.backspace, 0);
  return matchesKitty(data, CODEPOINTS.backspace, modifier) || matchesModifyOtherKeys(data, CODEPOINTS.backspace, modifier);
}

function matchFunctionalKey(
  data: string,
  modifier: number,
  keyName: "insert" | "delete" | "home" | "end" | "pageUp" | "pageDown",
): boolean {
  const legacy = LEGACY_KEY_SEQUENCES[keyName];
  if (modifier === 0) return matchesLegacy(data, legacy) || matchesKitty(data, FUNCTIONAL_CODEPOINTS[keyName], 0);
  if (matchesLegacyModifier(data, keyName, modifier)) return true;
  return matchesKitty(data, FUNCTIONAL_CODEPOINTS[keyName], modifier);
}

function matchClearKey({ data, modifier }: KeyMatchContext): boolean {
  if (modifier === 0) return matchesLegacy(data, LEGACY_KEY_SEQUENCES.clear);
  return matchesLegacyModifier(data, "clear", modifier);
}

function matchArrowKey(
  data: string,
  modifier: number,
  direction: "up" | "down" | "left" | "right",
): boolean {
  const legacy = LEGACY_KEY_SEQUENCES[direction];
  const codepoint = ARROW_CODEPOINTS[direction];
  if (modifier === MODIFIERS.alt) {
    const altLegacy = direction === "up" ? "\x1bP" : direction === "down" ? "\x1bN" : direction === "left" ? "\x1bB" : "\x1bF";
    const altCsi = direction === "left" ? "\x1b[1;3D" : direction === "right" ? "\x1b[1;3C" : undefined;
    if (data === altLegacy) return true;
    if (altCsi !== undefined && data === altCsi) return true;
    return matchesKitty(data, codepoint, MODIFIERS.alt);
  }
  if (modifier === MODIFIERS.ctrl) {
    const ctrlCsi = direction === "left" ? "\x1b[1;5D" : direction === "right" ? "\x1b[1;5C" : undefined;
    if (ctrlCsi !== undefined && data === ctrlCsi) return true;
    if (matchesLegacyModifier(data, direction, MODIFIERS.ctrl)) return true;
    return matchesKitty(data, codepoint, MODIFIERS.ctrl);
  }
  if (modifier === 0) return matchesLegacy(data, legacy) || matchesKitty(data, codepoint, 0);
  if (matchesLegacyModifier(data, direction, modifier)) return true;
  return matchesKitty(data, codepoint, modifier);
}

function matchFunctionKeys(key: string, { data, modifier }: KeyMatchContext): boolean {
  const functionKey = key as keyof typeof LEGACY_KEY_SEQUENCES & keyof typeof FUNCTIONAL_CODEPOINTS;
  if (modifier === 0 && matchesLegacy(data, LEGACY_KEY_SEQUENCES[functionKey])) return true;
  return matchesKitty(data, FUNCTIONAL_CODEPOINTS[functionKey], modifier);
}

function matchPrintableKey(key: string, { data, modifier }: KeyMatchContext): boolean {
  const codepoint = key.charCodeAt(0);
  const rawCtrl = rawCtrlChar(key);
  if (modifier === MODIFIERS.ctrl + MODIFIERS.alt && !isKittyProtocolActive() && rawCtrl && data === `\x1b${rawCtrl}`) return true;
  if (modifier === MODIFIERS.alt && !isKittyProtocolActive() && data === `\x1b${key}`) return true;
  if (modifier === MODIFIERS.ctrl) {
    if (rawCtrl && data === rawCtrl) return true;
    return matchesKitty(data, codepoint, MODIFIERS.ctrl) || matchesPrintableModifyOtherKeys(data, codepoint, MODIFIERS.ctrl);
  }
  if (modifier === MODIFIERS.shift + MODIFIERS.ctrl) {
    return matchesKitty(data, codepoint, MODIFIERS.shift + MODIFIERS.ctrl) || matchesPrintableModifyOtherKeys(data, codepoint, MODIFIERS.shift + MODIFIERS.ctrl);
  }
  if (modifier === MODIFIERS.shift) {
    const isLower = key >= "a" && key <= "z";
    if (isLower && data === key.toUpperCase()) return true;
    return matchesKitty(data, codepoint, MODIFIERS.shift) || matchesPrintableModifyOtherKeys(data, codepoint, MODIFIERS.shift);
  }
  if (modifier !== 0) return matchesKitty(data, codepoint, modifier) || matchesPrintableModifyOtherKeys(data, codepoint, modifier);
  return data === key || matchesKitty(data, codepoint, 0) || matchesPrintableModifyOtherKeys(data, codepoint, 0);
}

/** Khớp dữ liệu đầu vào với danh tính phím. */
export function matchesKey(data: string, keyId: string): boolean {
  const parsed = parseKeyId(keyId);
  if (!parsed) return false;
  const { key, ctrl, shift, alt, super: sup } = parsed;

  let modifier = 0;
  if (shift) modifier |= MODIFIERS.shift;
  if (alt) modifier |= MODIFIERS.alt;
  if (ctrl) modifier |= MODIFIERS.ctrl;
  if (sup) modifier |= MODIFIERS.super;

  const ctx: KeyMatchContext = { data, modifier };

  switch (key) {
    case "escape": case "esc": return matchEscapeKey(ctx);
    case "space": return matchSpaceKey(ctx);
    case "tab": return matchTabKey(ctx);
    case "enter": case "return": return matchEnterKey(ctx);
    case "backspace": return matchBackspaceKey(ctx);
    case "insert": return matchFunctionalKey(data, modifier, "insert");
    case "delete": return matchFunctionalKey(data, modifier, "delete");
    case "clear": return matchClearKey(ctx);
    case "home": return matchFunctionalKey(data, modifier, "home");
    case "end": return matchFunctionalKey(data, modifier, "end");
    case "pageup": return matchFunctionalKey(data, modifier, "pageUp");
    case "pagedown": return matchFunctionalKey(data, modifier, "pageDown");
    case "up": return matchArrowKey(data, modifier, "up");
    case "down": return matchArrowKey(data, modifier, "down");
    case "left": return matchArrowKey(data, modifier, "left");
    case "right": return matchArrowKey(data, modifier, "right");
    case "f1": case "f2": case "f3": case "f4": case "f5":
    case "f6": case "f7": case "f8": case "f9":
    case "f10": case "f11": case "f12": return matchFunctionKeys(key, ctx);
  }

  // Phím đơn: chữ cái, chữ số, ký hiệu
  if (key.length === 1 && ((key >= "a" && key <= "z") || (key >= "0" && key <= "9") || SYMBOL_KEYS.has(key))) {
    return matchPrintableKey(key, ctx);
  }
  return false;
}

