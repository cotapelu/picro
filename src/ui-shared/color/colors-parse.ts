// colors-parse - types + constructors + parseColor + color math cluster
// (tách từ Colors.ts — Iteration 105, file-level max-lines). dependency
// direction: parse/math (bottom) ← conversions ← ansi/style (Colors.ts).
/* eslint-disable no-magic-numbers */

const SRGB_LINEAR_THRESHOLD = 0.04045;
const SRGB_LINEAR_THRESHOLD2 = 0.0031308;
const SRGB_LINEAR_GAMMA = 2.4;
const SRGB_LINEAR_TO_SRGB_FACTOR = 1.055;
const SRGB_LINEAR_TO_SRGB_OFFSET = 0.055;
const SRGB_LINEAR_TO_SRGB_GAMMA = 12.92;

export type TerminalColorMode = "256color" | "truecolor";
export type ColorMixSpace = "oklch" | "srgb";

export interface RgbColorValue {
  readonly kind: "rgb";
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface IndexedColor {
  readonly kind: "indexed";
  readonly index: number;
}

export interface OklchColorValue {
  readonly kind: "oklch";
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

export type Color = IndexedColor | RgbColorValue | OklchColorValue;

export interface TextAttributes {
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strikethrough?: boolean;
}

export interface TextStyle extends TextAttributes {
  fg?: Color;
  bg?: Color;
}

export function requireFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new Error(`${name} must be finite`);
}

export function indexedColor(index: number): IndexedColor {
  if (!Number.isInteger(index) || index < 0 || index > 255) throw new Error("ANSI index must be 0..255");
  return Object.freeze({ kind: "indexed", index });
}

export function rgbColor(r: number, g: number, b: number): RgbColorValue {
  for (const [name, value] of [["r", r], ["g", g], ["b", b]] as const) {
    requireFinite(value, name);
    if (value < 0 || value > 255) throw new Error(`${name} phải trong 0..255`);
  }
  return Object.freeze({ kind: "rgb", r, g, b });
}

export function oklchColor(l: number, c: number, h: number): OklchColorValue {
  requireFinite(l, "l");
  requireFinite(c, "c");
  requireFinite(h, "h");
  if (l < 0 || l > 1) throw new Error("l phải trong 0..1");
  if (c < 0) throw new Error("c không được âm");
  return Object.freeze({ kind: "oklch", l, c, h: ((h % 360) + 360) % 360 });
}

const NUMBER_PATTERN = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
const OKLCH_PATTERN = new RegExp(
  `^oklch\\(\\s*(${NUMBER_PATTERN})(%)?\\s+(${NUMBER_PATTERN})\\s+(${NUMBER_PATTERN})(?:deg)?\\s*\\)$`, "i",
);
const OKHSL_PATTERN = new RegExp(
  `^okhsl\\(\\s*(${NUMBER_PATTERN})(%)?\\s+(${NUMBER_PATTERN})(%)?\\s+(${NUMBER_PATTERN})(%)?\\s*\\)$`, "i",
);

/** Parse hex color (#rgb hoặc #rrggbb). */
function parseHexColor(value: string, hex: RegExpExecArray): RgbColorValue {
  const hexDigits = hex[1];
  if (hexDigits === undefined) throw new Error(`Giá trị màu không hợp lệ: ${value}`);
  const digits = hexDigits.length === 3 ? [...hexDigits].map((d) => d + d).join("") : hexDigits;
  return rgbColor(
    Number.parseInt(digits.slice(0, 2), 16),
    Number.parseInt(digits.slice(2, 4), 16),
    Number.parseInt(digits.slice(4, 6), 16),
  );
}

export function parseColor(value: string | number): Color {
  if (typeof value === "number") return indexedColor(value);

  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value);
  if (hex) return parseHexColor(value, hex);
  const oklch = OKLCH_PATTERN.exec(value);
  if (oklch) {
    const lightnessRaw = oklch[1];
    const greenRaw = oklch[3];
    const blueRaw = oklch[4];
    if (lightnessRaw === undefined || greenRaw === undefined || blueRaw === undefined) {
      throw new Error(`Giá trị màu không hợp lệ: ${value}`);
    }
    const lightness = Number.parseFloat(lightnessRaw) / (oklch[2] ? 100 : 1);
    return oklchColor(lightness, Number.parseFloat(greenRaw), Number.parseFloat(blueRaw));
  }
  const okhsl = OKHSL_PATTERN.exec(value);
  if (okhsl) {
    // Groups: 1=hue 2=hue% 3=saturation 4=sat% 5=lightness 6=light%.
    //
    // The pattern only allowed a "%" after the hue and the branch read the
    // groups as if one existed, so "okhsl(295 50% 67%)" (the syntax every
    // built-in theme uses) failed to match at all and parseColor threw, while
    // the unitless form read the saturation group as a percent flag and the
    // lightness group as the saturation - silently collapsing saturation to
    // NaN (rendered as 0, i.e. a grey) for every colour.
    const hueRaw = okhsl[1];
    const saturationRaw = okhsl[3];
    const lightnessRaw = okhsl[5];
    if (hueRaw === undefined || saturationRaw === undefined || lightnessRaw === undefined) {
      throw new Error(`Giá trị màu không hợp lệ: ${value}`);
    }
    const hue = Number.parseFloat(hueRaw);
    const saturation = Number.parseFloat(saturationRaw) / (okhsl[4] ? 100 : 1);
    const lightness = Number.parseFloat(lightnessRaw) / (okhsl[6] ? 100 : 1);
    return okhslColor(hue, saturation, lightness);
  }
  throw new Error(`Giá trị màu không hợp lệ: ${value}`);
}

type Vec3 = [number, number, number];

const multiply = (m: Vec3[], [x, y, z]: Vec3): Vec3 =>
  m.map((row) => row[0] * x + row[1] * y + row[2] * z) as Vec3;

const LINEAR_SRGB_TO_LMS: Vec3[] = [
  [0.4122214694707629, 0.5363325372617349, 0.0514459932675022],
  [0.2119034958178251, 0.6806995506452344, 0.1073969535369405],
  [0.0883024591900564, 0.2817188391361215, 0.6299787016738222],
];
const LMS_TO_LAB: Vec3[] = [
  [0.210454268309314, 0.793617774702305, -0.0040720430116193],
  [1.9779985324311684, -2.42859224204858, 0.450593709617411],
  [0.0259040424655478, 0.7827717124575296, -0.8086757549230774],
];
const LAB_TO_LMS: Vec3[] = [
  [1, 0.3963377773761749, 0.2158037573099136],
  [1, -0.1055613458156586, -0.0638541728258133],
  [1, -0.0894841775298119, -1.2914855480194092],
];
const LMS_TO_LINEAR_SRGB: Vec3[] = [
  [4.0767416360759583, -3.3077115392580629, 0.2309699031821043],
  [-1.268437973285031, 2.6097573492876882, -0.341319376002657],
  [-0.0041960761386756, -0.7034186179359362, 1.7076146940746117],
];

const linearToSrgb = (v: number): number =>
  v > SRGB_LINEAR_THRESHOLD2 ? SRGB_LINEAR_TO_SRGB_FACTOR * v ** (1 / SRGB_LINEAR_GAMMA) - SRGB_LINEAR_TO_SRGB_OFFSET : SRGB_LINEAR_TO_SRGB_GAMMA * v;
const srgbToLinear = (v: number): number =>
  v <= SRGB_LINEAR_THRESHOLD ? v / SRGB_LINEAR_TO_SRGB_GAMMA : ((v + SRGB_LINEAR_TO_SRGB_OFFSET) / SRGB_LINEAR_TO_SRGB_FACTOR) ** SRGB_LINEAR_GAMMA;

export function linearSrgbToRgbValue(linear: Vec3): RgbColorValue {
  const [r, g, b] = linear.map((v) => Math.round(Math.min(1, Math.max(0, linearToSrgb(v))) * 255)) as Vec3;
  return { kind: "rgb", r, g, b };
}

export function oklabToLinearSrgb(lab: Vec3): Vec3 {
  return multiply(LMS_TO_LINEAR_SRGB, multiply(LAB_TO_LMS, lab).map((v) => v ** 3) as Vec3);
}

export function rgbToOklab({ r, g, b }: RgbColorValue): Vec3 {
  const linear = [r / 255, g / 255, b / 255].map(srgbToLinear) as Vec3;
  // Oklab is LMS -> cube root -> Lab. The forward transform must apply
  // LINEAR_SRGB_TO_LMS before the cube root: skipping it (as this did) fed
  // LINEAR sRGB straight into the cube root, so every derived Oklab value was
  // wrong - pure red came out as l=0.21, c=1.98, h=0.75deg - and the inverse
  // direction (oklabToLinearSrgb, which does apply both matrices) could not
  // round-trip. Everything built on these values was affected: mixColors in
  // oklch space, contrastRatio, appearance detection and rgbToOkhsl.
  const lms = multiply(LINEAR_SRGB_TO_LMS, linear);
  return multiply(LMS_TO_LAB, lms.map(Math.cbrt) as Vec3);
}

/**
 * OKHSL lightness -> Oklab lightness.
 *
 * Must use the K3 = (1+K1)/(1+K2) denominator so it inverts
 * oklabToOkhslLightness(). The previous constant (1.04812) was wrong, so an
 * OKHSL lightness never round-tripped: 0.5 came back as 0.578, 0.2 as 0.239 and
 * 0.8 as 0.914 - every okhsl colour rendered lighter or darker than requested.
 */
function okhslToOklabLightness(x: number): number {
  return (x * x + K1 * x) / (K3 * (x + K2));
}

function lmsSlopes(a: number, b: number): Vec3 {
  const r0 = LAB_TO_LMS[0];
  const r1 = LAB_TO_LMS[1];
  const r2 = LAB_TO_LMS[2];
  if (r0 === undefined || r1 === undefined || r2 === undefined) {
    throw new Error("Bảng LAB_TO_LMS không đầy đủ 3 hàng");
  }
  const slope = (row: Vec3): number => row[1] * a + row[2] * b;
  return [slope(r0), slope(r1), slope(r2)];
}

function maxSaturation(a: number, b: number): number {
  const channel =
    [
      [[-1.8817031, -0.80936501], [1.19086277, 1.76576728, 0.59662641, 0.75515197, 0.56771245]],
      [[1.8144408, -1.19445267], [0.73956515, -0.45954404, 0.08285427, 0.12541073, -0.14503204]],
      [[0.13110758, 1.81333971], [1.35733652, -0.00915799, -1.1513021, -0.50559606, 0.00692117]],
    ] as const;
  const picked = channel.findIndex(([[x, y]], index) => index === 2 || x * a + y * b > 1);
  const pickedChannel = channel[picked];
  if (pickedChannel === undefined) throw new Error("maxSaturation: không tìm thấy kênh màu phù hợp");
  const [k0, k1, k2, k3, k4] = pickedChannel[1];
  const weights = LMS_TO_LINEAR_SRGB[picked];
  if (weights === undefined) throw new Error("maxSaturation: thiếu trọng số LMS_TO_LINEAR_SRGB");
  const saturation = k0 + k1 * a + k2 * b + k3 * a * a + k4 * a * b;
  const slopes = lmsSlopes(a, b);
  const slopeAt = (i: number): number => {
    const s = slopes[i];
    if (s === undefined) throw new Error("maxSaturation: thiếu slope tại chỉ số yêu cầu");
    return s;
  };
  const base = slopes.map((k) => 1 + saturation * k);
  const dot = (values: number[]): number =>
    values.reduce((sum, v, i) => {
      const w = weights[i];
      return w === undefined ? sum : sum + w * v;
    }, 0);
  const f = dot(base.map((v) => v ** 3));
  const f1 = dot(base.map((v, i) => 3 * slopeAt(i) * v ** 2));
  const f2 = dot(base.map((v, i) => 6 * slopeAt(i) ** 2 * v));
  return saturation - (f * f1) / (f1 * f1 - 0.5 * f * f2);
}

function cusp(a: number, b: number): [number, number] {
  const saturation = maxSaturation(a, b);
  const lightness = Math.cbrt(1 / Math.max(...oklabToLinearSrgb([1, saturation * a, saturation * b])));
  return [lightness, lightness * saturation];
}

function maxChroma(a: number, b: number, lightness: number, [cuspL, cuspC]: [number, number]): number {
  if (lightness <= cuspL) return (cuspC * lightness) / cuspL;
  const t = (cuspC * (lightness - 1)) / (cuspL - 1);
  const slopes = lmsSlopes(a, b);
  const slopeAt = (i: number): number => {
    const s = slopes[i];
    if (s === undefined) throw new Error("maxChroma: thiếu slope tại chỉ số yêu cầu");
    return s;
  };
  const lms = slopes.map((k) => lightness + t * k);
  const cubes = lms.map((v) => v ** 3);
  const first = lms.map((v, i) => 3 * slopeAt(i) * v ** 2);
  const second = lms.map((v, i) => 6 * slopeAt(i) ** 2 * v);
  const dot = (row: Vec3, values: number[]): number => {
    const v0 = values[0];
    const v1 = values[1];
    const v2 = values[2];
    if (v0 === undefined || v1 === undefined || v2 === undefined) {
      throw new Error("maxChroma: values phải có đủ 3 phần tử");
    }
    return row[0] * v0 + row[1] * v1 + row[2] * v2;
  };
  const steps = LMS_TO_LINEAR_SRGB.map((row) => {
    const f = dot(row, cubes) - 1;
    const f1 = dot(row, first);
    const f2 = dot(row, second);
    const u = f1 / (f1 * f1 - 0.5 * f * f2);
    return u >= 0 ? -f * u : Number.MAX_VALUE;
  });
  return t + Math.min(...steps);
}

function chromaStops(L: number, a: number, b: number): [number, number, number] {
  const peak = cusp(a, b);
  const cMax = maxChroma(a, b, L, peak);
  const k = cMax / Math.min(L * (peak[1] / peak[0]), (1 - L) * (peak[1] / (1 - peak[0])));
  const midS =
    0.11516993 +
    1 /
      (7.4477897 +
        4.1590124 * b +
        a *
          (-2.19557347 +
            1.75198401 * b +
            a * (-2.13704948 - 10.02301043 * b + a * (-4.24894561 + 5.38770819 * b + 4.69891013 * a))));
  const midT =
    0.11239642 +
    1 /
      (1.6132032 -
        0.68124379 * b +
        a *
          (0.40370612 +
            0.90148123 * b +
            a * (-0.27087943 + 0.6122399 * b + a * (0.00299215 - 0.45399568 * b - 0.14661872 * a))));
  const cMid = 0.9 * k * Math.sqrt(Math.sqrt(1 / (1 / (L * midS) ** 4 + 1 / ((1 - L) * midT) ** 4)));
  const c0 = Math.sqrt(1 / (1 / (L * 0.4) ** 2 + 1 / ((1 - L) * 0.8) ** 2));
  return [c0, cMid, cMax];
}

export function okhslToRgb(hue: number, saturation: number, lightness: number): RgbColorValue {
  const L = okhslToOklabLightness(lightness);
  let lab: Vec3 = [L, 0, 0];
  if (L > 0 && L < 1 && saturation > 0) {
    const angle = (2 * Math.PI * (((hue % 360) + 360) % 360)) / 360;
    const a = Math.cos(angle);
    const b = Math.sin(angle);
    const [c0, cMid, cMax] = chromaStops(L, a, b);
    let chroma: number;
    if (saturation < 0.8) {
      const t = 1.25 * saturation;
      const k1 = 0.8 * c0;
      chroma = (t * k1) / (1 - (1 - k1 / cMid) * t);
    } else {
      const t = 5 * (saturation - 0.8);
      const k1 = (0.2 * cMid ** 2 * 1.25 ** 2) / c0;
      chroma = cMid + (t * k1) / (1 - (1 - k1 / (cMax - cMid)) * t);
    }
    lab = [L, chroma * a, chroma * b];
  }
  return linearSrgbToRgbValue(oklabToLinearSrgb(lab));
}

export function rgbToOkhsl(rgb: RgbColorValue): { h: number; s: number; l: number } {
  const [L, labA, labB] = rgbToOklab(rgb);
  const chroma = Math.hypot(labA, labB);
  const l = okhslLightnessFromL(L);
  if (chroma < 1e-9 || l <= 0 || l >= 1) return { h: 0, s: 0, l };
  const h = ((Math.atan2(labB, labA) * 180) / Math.PI + 360) % 360;
  const [c0, cMid, cMax] = chromaStops(L, labA / chroma, labB / chroma);
  let s: number;
  if (chroma < cMid) {
    const k1 = 0.8 * c0;
    s = 0.8 * (chroma / (k1 + (1 - k1 / cMid) * chroma));
  } else {
    const k1 = (0.2 * cMid ** 2 * 1.25 ** 2) / c0;
    const offset = chroma - cMid;
    s = 0.8 + 0.2 * (offset / (k1 + (1 - k1 / (cMax - cMid)) * offset));
  }
  return { h, s: Math.min(1, Math.max(0, s)), l };
}

const K1 = 0.206;
const K2 = 0.03;
const K3 = (1 + K1) / (1 + K2);

/** Oklab L sang OKHSL L. */
export function oklabToOkhslLightness(x: number): number {
  return 0.5 * (K3 * x - K1 + Math.sqrt((K3 * x - K1) ** 2 + 4 * K2 * K3 * x));
}

/** OKHSL L sang Oklab L. */

function okhslLightnessFromL(L: number): number {
  return oklabToOkhslLightness(L);
}

export function okhslColor(h: number, s: number, l: number): RgbColorValue {
  return okhslToRgb(h, s, l);
}

