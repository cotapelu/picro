// Colors - hệ thống màu và định dạng kiểu chữ
// Bắt chước nguyên tắc pi-tui colors.ts:
//   - indexedColor / rgbColor / oklchColor: ba kiểu màu nền tảng
//   - parseColor: nhận "#rrggbb", "rgb(...)", "oklch(...)", số chỉ mục
//   - colorToRgb / colorToHex / mixColors / colorToOklch
//   - foregroundAnsi / backgroundAnsi: sinh escape theo chế độ màu
//   - styleText / styleTextWithAnsi: gói escape theo thứ tự đóng ngược
// Port sang TSX riêng, khong copy code truc iep.
/* eslint-disable complexity */
/* eslint-disable no-magic-numbers */
// Standard sRGB <-> linear conversion constants (IEC 61966-2-1 / CSS Color 4).
const LINEAR_WEIGHT_RED = 0.299;
const LINEAR_WEIGHT_GREEN = 0.587;
const LINEAR_WEIGHT_BLUE = 0.114;

import {
  requireFinite,
  oklabToLinearSrgb,
  linearSrgbToRgbValue,
  rgbToOklab,
  indexedColor,
  rgbColor,
  oklchColor,
  parseColor,
  okhslToRgb,
  rgbToOkhsl,
  oklabToOkhslLightness,
  okhslColor,
  type Color,
  type RgbColorValue,
  type OklchColorValue,
  type IndexedColor,
  type TerminalColorMode,
  type ColorMixSpace,
  type TextAttributes,
  type TextStyle,
} from "./colors-parse.js";

// Re-export: public API cũ (consumers + index.ts `export *`).
export {
  indexedColor,
  rgbColor,
  oklchColor,
  parseColor,
  rgbToOklab,
  okhslToRgb,
  rgbToOkhsl,
  oklabToOkhslLightness,
  okhslColor,
};
export type {
  Color,
  RgbColorValue,
  OklchColorValue,
  IndexedColor,
  TerminalColorMode,
  ColorMixSpace,
  TextAttributes,
  TextStyle,
};

const BASIC_COLORS: readonly RgbColorValue[] = [
  { kind: "rgb", r: 0, g: 0, b: 0 }, { kind: "rgb", r: 128, g: 0, b: 0 },
  { kind: "rgb", r: 0, g: 128, b: 0 }, { kind: "rgb", r: 128, g: 128, b: 0 },
  { kind: "rgb", r: 0, g: 0, b: 128 }, { kind: "rgb", r: 128, g: 0, b: 128 },
  { kind: "rgb", r: 0, g: 128, b: 128 }, { kind: "rgb", r: 192, g: 192, b: 192 },
  { kind: "rgb", r: 128, g: 128, b: 128 }, { kind: "rgb", r: 255, g: 0, b: 0 },
  { kind: "rgb", r: 0, g: 255, b: 0 }, { kind: "rgb", r: 255, g: 255, b: 0 },
  { kind: "rgb", r: 0, g: 0, b: 255 }, { kind: "rgb", r: 255, g: 0, b: 255 },
  { kind: "rgb", r: 0, g: 255, b: 255 }, { kind: "rgb", r: 255, g: 255, b: 255 },
] as const;
const CUBE_VALUES = [0, 95, 135, 175, 215, 255] as const;
const GRAY_VALUES = Array.from({ length: 24 }, (_, i) => 8 + i * 10);

export function indexedToRgbPublic(index: number): RgbColorValue {
  if (index < 16) {
    const basic = BASIC_COLORS[index];
    if (basic === undefined) throw new Error(`Màu indexed không hợp lệ: ${index}`);
    return { ...basic, kind: "rgb" };
  }
  if (index < 232) {
    const cube = index - 16;
    const r = CUBE_VALUES[Math.floor(cube / 36)];
    const g = CUBE_VALUES[Math.floor((cube % 36) / 6)];
    const b = CUBE_VALUES[cube % 6];
    if (r === undefined || g === undefined || b === undefined) {
      throw new Error(`Màu indexed không hợp lệ: ${index}`);
    }
    return { kind: "rgb", r, g, b };
  }
  const gray = 8 + (index - 232) * 10;
  return { kind: "rgb", r: gray, g: gray, b: gray };
}

export function colorToRgb(color: Color): RgbColorValue {
  switch (color.kind) {
    case "indexed":
      return indexedToRgbPublic(color.index);
    case "rgb":
      return color;
    case "oklch": {
      const { r, g, b } = oklchToRgbChannels(color);
      return { kind: "rgb", r, g, b };
    }
  }
}

/** Chuyển OKLCH sang kênh sRGB với giới hạn gamut bằng bisection chroma. */
function oklchToRgbChannels({ l, c, h }: OklchColorValue): { r: number; g: number; b: number } {
  const radians = (h * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const atChroma = (chroma: number): [number, number, number] =>
    oklabToLinearSrgb([l, chroma * cos, chroma * sin]);

  const direct = atChroma(c);
  if (direct.every((ch) => ch >= -1e-7 && ch <= 1 + 1e-7)) {
    return linearSrgbToRgbValue(direct);
  }
  let linear = atChroma(0);
  let low = 0;
  let high = c;
  for (let i = 0; i < 20; i++) {
    const chroma = (low + high) / 2;
    const candidate = atChroma(chroma);
    if (candidate.every((ch) => ch >= -1e-7 && ch <= 1 + 1e-7)) {
      low = chroma;
      linear = candidate;
    } else {
      high = chroma;
    }
  }
  return linearSrgbToRgbValue(linear);
}

export function colorToHex(color: Color): string {
  const { r, g, b } = colorToRgb(color);
  const ch = (v: number) => Math.round(v).toString(16).padStart(2, "0");
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

export function colorToOklch(color: Color) {
  const rgb = colorToRgb(color);
  const [l, a, b] = rgbToOklab(rgb);
  return { l, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}

/** Pha trộn hai màu theo không gian oklch (mặc định) hoặc srgb. */
export function mixColors(first: Color, second: Color, amount: number, space: ColorMixSpace = "oklch"): Color {
  requireFinite(amount, "amount");
  if (amount < 0 || amount > 1) throw new Error("amount phải trong 0..1");

  if (space === "srgb") {
    const a = colorToRgb(first);
    const b = colorToRgb(second);
    return rgbColor(
      a.r + (b.r - a.r) * amount,
      a.g + (b.g - a.g) * amount,
      a.b + (b.b - a.b) * amount,
    );
  }
  const a = colorToOklch(first);
  const b = colorToOklch(second);
  const firstHue = a.c < 1e-7 ? b.h : a.h;
  const secondHue = b.c < 1e-7 ? firstHue : b.h;
  const hueDelta = ((secondHue - firstHue + 540) % 360) - 180;
  return oklchColor(a.l + (b.l - a.l) * amount, a.c + (b.c - a.c) * amount, firstHue + hueDelta * amount);
}

function findClosest(values: readonly number[], target: number): number {
  let bestIndex = 0;
  let best = Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === undefined) continue;
    const distance = Math.abs(target - v);
    if (distance < best) {
      bestIndex = i;
      best = distance;
    }
  }
  return bestIndex;
}

function colorDistance(a: RgbColorValue, b: RgbColorValue): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return dr * dr * LINEAR_WEIGHT_RED + dg * dg * LINEAR_WEIGHT_GREEN + db * db * LINEAR_WEIGHT_BLUE;
}

function rgbToAnsi256(color: RgbColorValue): number {
  const rIndex = findClosest(CUBE_VALUES, color.r);
  const gIndex = findClosest(CUBE_VALUES, color.g);
  const bIndex = findClosest(CUBE_VALUES, color.b);
  const cubeR = CUBE_VALUES[rIndex];
  const cubeG = CUBE_VALUES[gIndex];
  const cubeB = CUBE_VALUES[bIndex];
  if (cubeR === undefined || cubeG === undefined || cubeB === undefined) {
    throw new Error("rgbToAnsi256: chỉ số cube không hợp lệ");
  }
  const cube = { r: cubeR, g: cubeG, b: cubeB };
  const cubeIndex = 16 + 36 * rIndex + 6 * gIndex + bIndex;
  const gray = Math.round(LINEAR_WEIGHT_RED * color.r + LINEAR_WEIGHT_GREEN * color.g + LINEAR_WEIGHT_BLUE * color.b);
  const grayIndex = findClosest(GRAY_VALUES, gray);
  const grayValue = GRAY_VALUES[grayIndex];
  if (grayValue === undefined) throw new Error("rgbToAnsi256: chỉ số gray không hợp lệ");
  const spread = Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
  const grayColor: RgbColorValue = { kind: "rgb", r: grayValue, g: grayValue, b: grayValue };
  const cubeColor: RgbColorValue = { kind: "rgb", r: cube.r, g: cube.g, b: cube.b };
  if (spread < 10 && colorDistance(color, grayColor) < colorDistance(color, cubeColor)) {
    return 232 + grayIndex;
  }
  return cubeIndex;
}

function colorAnsi(color: Color, mode: TerminalColorMode, background: boolean): string {
  if (color.kind === "indexed") {
    return `\x1b[${background ? 48 : 38};5;${color.index}m`;
  }
  const rgb = colorToRgb(color);
  if (mode === "truecolor") {
    return `\x1b[${background ? 48 : 38};2;${Math.round(rgb.r)};${Math.round(rgb.g)};${Math.round(rgb.b)}m`;
  }
  return `\x1b[${background ? 48 : 38};5;${rgbToAnsi256(rgb)}m`;
}

export function foregroundAnsi(color: Color, mode: TerminalColorMode): string {
  return colorAnsi(color, mode, false);
}

export function backgroundAnsi(color: Color, mode: TerminalColorMode): string {
  return colorAnsi(color, mode, true);
}

/** Tô màu và kiểu chữ với escape cấu hình được. */
export function styleText(text: string, options: TextStyle, mode: TerminalColorMode): string {
  return styleTextWithAnsi(
    text,
    options.fg ? foregroundAnsi(options.fg, mode) : undefined,
    options.bg ? backgroundAnsi(options.bg, mode) : undefined,
    options,
  );
}

/** Như styleText nhưng nhận sẵn escape màu (đã tính trước đó). */
export function styleTextWithAnsi(
  text: string,
  fgAnsi: string | undefined,
  bgAnsi: string | undefined,
  options: TextAttributes,
): string {
  let prefix = "";
  let suffix = "";
  if (fgAnsi) {
    prefix += fgAnsi;
    suffix = "\x1b[39m";
  }
  if (bgAnsi) {
    prefix += bgAnsi;
    suffix = `\x1b[49m${suffix}`;
  }
  if (options.bold) prefix += "\x1b[1m";
  if (options.dim) prefix += "\x1b[2m";
  if (options.bold || options.dim) suffix = `\x1b[22m${suffix}`;
  if (options.italic) {
    prefix += "\x1b[3m";
    suffix = `\x1b[23m${suffix}`;
  }
  if (options.underline) {
    prefix += "\x1b[4m";
    suffix = `\x1b[24m${suffix}`;
  }
  if (options.inverse) {
    prefix += "\x1b[7m";
    suffix = `\x1b[27m${suffix}`;
  }
  if (options.strikethrough) {
    prefix += "\x1b[9m";
    suffix = `\x1b[29m${suffix}`;
  }
  return `${prefix}${text}${suffix}`;
}

// ============================================================================
/** Chuyển không gian màu (bản tối giản, giữ đúng công thức tham chiếu) — trả về RgbColorValue. */
// ============================================================================

