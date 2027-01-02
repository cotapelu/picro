/*
 * Remaining numeric literals are data (color tables, key codes, binary
 * signatures) -- not magic numbers.
 */
/* eslint-disable no-magic-numbers */
// SystemTheme - chủ đề sinh từ màu terminal báo cáo
// Bắt chước nguyên tắc pi-mono theme/system-theme.ts:
//   - SYSTEM_THEME_NAME: chủ đề theo dõi màu thật của terminal
//   - terminalAppearance(): suy sáng/tối từ màu nền đã báo cáo
//   - generateSystemThemeColors(): dựng bộ màu từ foreground/background/palette
// Port sang TSX riêng, khon copy code truc iep.
/* eslint-disable complexity */

import {
  type Color,
  colorToHex,
  colorToOklch,
  type RgbColor,
  type TerminalColors,
} from "../core/index.js";
import { type TerminalTheme, parseColor } from "./theme.js";
import { type ThemeColorValue, THEME_TOKENS } from "./theme-tokens.js";

export const SYSTEM_THEME_NAME = "system";

/** Độ sáng cảm nhận của một màu RGB (0-1). */
function perceivedLightness({ r, g, b }: RgbColor): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Nền terminal đang là sáng hay tối; mặc định dark. */
export function terminalAppearance(colors: TerminalColors = {}): TerminalTheme {
  if (!colors.background) return "dark";
  return perceivedLightness(colors.background) > 0.5 ? "light" : "dark";
}

/** Tô màu theo tỷ lệ giữa hai màu, đơn giản hóa cho chủ đề hệ thống. */
function blend(a: Color, b: Color, amount: number): Color {
  const ca = colorToHex(a);
  const cb = colorToHex(b);
  const from = parseColor(ca);
  const to = parseColor(cb);
  const clamped = Math.max(0, Math.min(1, amount));
  const channel = (x: number, y: number) => Math.round(x * (1 - clamped) + y * clamped);
  // colourToHex always yields an rgb colour for hex input, but stay defensive.
  const fr = (from as { r: number }).r ?? 0;
  const fg = (from as { g: number }).g ?? 0;
  const fb = (from as { b: number }).b ?? 0;
  const tr = (to as { r: number }).r ?? 0;
  const tg = (to as { g: number }).g ?? 0;
  const tb = (to as { b: number }).b ?? 0;
  return { kind: "rgb", r: channel(fr, tr), g: channel(fg, tg), b: channel(fb, tb) };
}

/** Độ tương phản WCAG giữa hai màu. */
function contrastRatio(a: Color, b: Color): number {
  const la = colorToOklch(a).l + 0.05;
  const lb = colorToOklch(b).l + 0.05;
  return la > lb ? la / lb : lb / la;
}

/** Chọn màu bảng 16 màu gần nhất và đủ tương phản với nền. */
function pickFromPalette(palette: RgbColor[] | undefined, base: Color, background: Color): Color {
  if (!palette || palette.length === 0) return base;
  const first = palette[0];
  if (first === undefined) return base;
  let best = first;
  let bestScore = -Infinity;
  for (const candidate of palette) {
    const color: Color = { kind: "rgb", ...candidate };
    const score = contrastRatio(color, background) + (color.kind === "rgb" ? -Math.abs(0.5 - colorToOklch(color).l) : 0);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return { kind: "rgb", ...best };
}

/** Bộ màu suy ra từ màu terminal — chia sẻ cho các hàm gán token. */
interface SystemThemeDerived {
  appearance: TerminalTheme;
  foreground: Color;
  background: Color;
  accent: Color;
  success: Color;
  warning: Color;
  error: Color;
  selectedBg: Color;
  userMessageBg: Color;
  customMessageBg: Color;
  muted: Color;
  dim: Color;
  border: Color;
  borderAccent: Color;
  borderMuted: Color;
  toolBg: Color;
  thinkingText: Color;
}

/**
 * Dựng bộ màu cho chủ đề hệ thống:
 *   - Dùng màu terminal cho chữ/nền mặc định
 *   - Sinh màu nhấn/trạng thái từ bảng 16 màu
 *   - Nền mục chọn/nền thông báo là màu nền pha nhẹ
 *
 * Every token gets a real value. This used to compute accent/success/warning/
 * error/selectedBg/... and then discard all of them ("void x") while returning
 * an empty string for every token, so the system theme rendered every token with
 * the same guessed foreground colour: no colour differentiation anywhere, and
 * background tokens drew with the foreground colour.
 */
export function generateSystemThemeColors(colors: TerminalColors = {}): Record<string, ThemeColorValue> {
  const d = deriveSystemThemeColors(colors);

  const out: Record<string, ThemeColorValue> = {};
  for (const token of Object.keys(THEME_TOKENS)) {
    out[token] = "";
  }

  applyForegroundTokens(out, d);
  applySyntaxTokens(out, d, colors.palette ?? []);
  applyThinkingTokens(out, d);
  applyBackgroundTokens(out, d);

  return out;
}

/** Suy ra toàn bộ màu nền tảng (fg/bg/accent/trạng thái/các mức pha) từ màu terminal. */
function deriveSystemThemeColors(colors: TerminalColors): SystemThemeDerived {
  const appearance = terminalAppearance(colors);
  const foreground: Color = colors.foreground
    ? ({ kind: "rgb", ...colors.foreground })
    : appearance === "dark"
      ? parseColor("#e5e5e7")
      : parseColor("#000000");
  const background: Color = colors.background
    ? ({ kind: "rgb", ...colors.background })
    : appearance === "dark"
      ? parseColor("#000000")
      : parseColor("#ffffff");

  const accent = pickFromPalette(colors.palette, foreground, background);
  const success = colors.palette?.[2] ? ({ kind: "rgb", ...colors.palette[2] } as Color) : accent;
  const warning = colors.palette?.[3] ? ({ kind: "rgb", ...colors.palette[3] } as Color) : accent;
  const error = colors.palette?.[1] ? ({ kind: "rgb", ...colors.palette[1] } as Color) : accent;

  // Nền pha nhẹ theo hướng chữ để tạo khối.
  const mixAmount = appearance === "dark" ? 0.14 : 0.1;
  const selectedBg = blend(background, foreground, mixAmount);
  const userMessageBg = blend(background, accent, mixAmount);
  const customMessageBg = blend(background, accent, mixAmount * 1.4);

  // Các mức mờ của chữ: pha nền vào chữ.
  const muted = blend(foreground, background, appearance === "dark" ? 0.35 : 0.3);
  const dim = blend(foreground, background, appearance === "dark" ? 0.55 : 0.5);
  // A lighter mix than `dim` so ordinary borders and very-dim text stay distinct.
  const border = blend(foreground, background, appearance === "dark" ? 0.45 : 0.4);
  const borderAccent = blend(accent, background, 0.25);
  const borderMuted = dim;

  // Hộp công cụ: nền pha rất nhẹ, chữ giữ màu chữ/thông tin.
  const toolBg = blend(background, foreground, appearance === "dark" ? 0.07 : 0.05);
  const thinkingText = blend(foreground, background, 0.25);

  return {
    appearance, foreground, background, accent, success, warning, error,
    selectedBg, userMessageBg, customMessageBg, muted, dim, border, borderAccent,
    borderMuted, toolBg, thinkingText,
  };
}

function applyForegroundTokens(out: Record<string, ThemeColorValue>, d: SystemThemeDerived): void {
  out['text'] = colorToHex(d.foreground);
  out['muted'] = colorToHex(d.muted);
  out['dim'] = colorToHex(d.dim);
  out['accent'] = colorToHex(d.accent);
  out['border'] = colorToHex(d.border);
  out['borderAccent'] = colorToHex(d.borderAccent);
  out['borderMuted'] = colorToHex(d.borderMuted);
  out['success'] = colorToHex(d.success);
  out['error'] = colorToHex(d.error);
  out['warning'] = colorToHex(d.warning);
  out['thinkingText'] = colorToHex(d.thinkingText);
  out['toolTitle'] = colorToHex(d.foreground);
  out['toolOutput'] = colorToHex(d.foreground);
  out['userMessageText'] = colorToHex(d.foreground);
  out['customMessageText'] = colorToHex(d.foreground);
  out['customMessageLabel'] = colorToHex(d.accent);
  out['bashMode'] = colorToHex(d.accent);
  out['mdHeading'] = colorToHex(d.accent);
  out['mdLink'] = colorToHex(d.accent);
  out['mdLinkUrl'] = colorToHex(d.dim);
  out['mdCode'] = colorToHex(d.foreground);
  out['mdCodeBlock'] = colorToHex(d.foreground);
  out['mdCodeBlockBorder'] = colorToHex(d.border);
  out['mdQuote'] = colorToHex(d.muted);
  out['mdQuoteBorder'] = colorToHex(d.border);
  out['mdHr'] = colorToHex(d.border);
  out['mdListBullet'] = colorToHex(d.accent);
  out['toolDiffAdded'] = colorToHex(d.success);
  out['toolDiffRemoved'] = colorToHex(d.error);
  out['toolDiffContext'] = colorToHex(d.muted);
  out['searchMatchText'] = colorToHex(d.foreground);
}

function applySyntaxTokens(
  out: Record<string, ThemeColorValue>,
  d: SystemThemeDerived,
  palette: RgbColor[],
): void {
  // Tô sáng cú pháp: lấy từ bảng màu nếu có, không thì theo vai trò.
  const paletteAt = (i: number, fallback: Color): Color =>
    palette[i] ? ({ kind: "rgb", ...palette[i] }) : fallback;
  out['syntaxComment'] = colorToHex(d.muted);
  out['syntaxKeyword'] = colorToHex(paletteAt(4, d.accent));
  out['syntaxFunction'] = colorToHex(paletteAt(5, d.accent));
  out['syntaxVariable'] = colorToHex(d.foreground);
  out['syntaxString'] = colorToHex(paletteAt(2, d.success));
  out['syntaxNumber'] = colorToHex(paletteAt(3, d.warning));
  out['syntaxType'] = colorToHex(paletteAt(6, d.accent));
  out['syntaxOperator'] = colorToHex(d.muted);
  out['syntaxPunctuation'] = colorToHex(d.muted);
}

function applyThinkingTokens(out: Record<string, ThemeColorValue>, d: SystemThemeDerived): void {
  // Viền cấp độ suy nghĩ: nhấn dần theo mức.
  const thinkingRamp: TerminalTheme extends never ? never : Color[] = [d.dim, d.muted, d.accent, d.accent, d.success, d.warning, d.error];
  const thinkingTokens: Array<[string, Color | undefined]> = [
    ["thinkingOff", thinkingRamp[0]],
    ["thinkingMinimal", thinkingRamp[1]],
    ["thinkingLow", thinkingRamp[2]],
    ["thinkingMedium", thinkingRamp[3]],
    ["thinkingHigh", thinkingRamp[4]],
    ["thinkingXhigh", thinkingRamp[5]],
  ];
  for (const [token, color] of thinkingTokens) {
    if (color !== undefined) out[token] = colorToHex(color);
  }
}

function applyBackgroundTokens(out: Record<string, ThemeColorValue>, d: SystemThemeDerived): void {
  out['selectedBg'] = colorToHex(d.selectedBg);
  out['userMessageBg'] = colorToHex(d.userMessageBg);
  out['customMessageBg'] = colorToHex(d.customMessageBg);
  out['toolPendingBg'] = colorToHex(d.toolBg);
  out['toolSuccessBg'] = colorToHex(d.toolBg);
  out['toolErrorBg'] = colorToHex(blend(d.toolBg, d.error, 0.2));
}

export { SYSTEM_THEME_NAME as defaultThemeName };
