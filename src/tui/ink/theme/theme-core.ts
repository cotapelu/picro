// theme-core - Theme class + load + global state (tách từ theme.ts —
// Iteration 109, file-level max-lines). theme.ts giữ derived themes +
// highlightCode + re-export public API. Direction: theme.ts → theme-core.ts.
/* eslint-disable complexity */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  backgroundAnsi,
  type Color,
  colorToHex,
  colorToOklch,
  foregroundAnsi,
  getTerminalColorMode,
  parseColor,
  type TerminalColorMode,
  type TextAttributes,
} from "../core/index.js";
import {
  type ResolvedThemeColorValues,
  type ThemeColorValue,
  type ThemeBg,
  type ThemeColor,
  type ThemeColorValues,
  type ThemeToken,
  THEME_TOKENS,
  withThemeTokenFallbacks,
} from "./theme-tokens.js";

const DEFAULT_INDEX_COUNT = 16;
const LIGHTNESS_THRESHOLD = 0.5;

export type TerminalTheme = "dark" | "light";
export type ThemeAppearance = TerminalTheme;
export interface ThemeJson {
  $schema?: string;
  name: string;
  appearance?: ThemeAppearance;
  vars?: Record<string, ThemeColorValue>;
  colors: Record<string, ThemeColorValue>;
  export?: Record<string, ThemeColorValue>;
}

export interface ThemeStyle extends TextAttributes {
  fg?: ThemeColor | Color;
  bg?: ThemeBg | Color;
}

const GUESSED_DEFAULTS: Record<ThemeAppearance, { foreground: Color; background: Color }> = {
  dark: { foreground: parseColor("#e5e5e7"), background: parseColor("#000000") },
  light: { foreground: parseColor("#000000"), background: parseColor("#ffffff") },
};

/** Giải tham chiếu biến trong giá trị màu, phát hiện vòng lặp. */
export function resolveVarRefs(
  value: ThemeColorValue,
  vars: Record<string, ThemeColorValue>,
  visited = new Set<string>(),
): ThemeColorValue {
  if (typeof value === "number" || value === "" || value.startsWith("#") || /^ok(lch|hsl)\(/i.test(value)) {
    return value;
  }
  if (visited.has(value)) throw new Error(`Tham chiếu biến vòng lặp: ${value}`);
  if (!(value in vars)) throw new Error(`Không tìm thấy biến: ${value}`);
  visited.add(value);
  const varValue = vars[value];
  if (varValue === undefined) throw new Error(`Không tìm thấy biến: ${value}`);
  return resolveVarRefs(varValue, vars, visited);
}

function resolveColors<T extends Record<string, ThemeColorValue>>(
  colors: T,
  vars: Record<string, ThemeColorValue> = {},
): Record<keyof T, ThemeColorValue> {
  const resolved: Record<string, ThemeColorValue> = {};
  for (const [key, value] of Object.entries(colors)) resolved[key] = resolveVarRefs(value, vars);
  return resolved as Record<keyof T, ThemeColorValue>;
}

function averageLightness(colors: Color[]): number | undefined {
  const fixed = colors.filter((c) => c.kind !== "indexed" || c.index >= DEFAULT_INDEX_COUNT);
  if (fixed.length === 0) return undefined;
  return fixed.reduce((sum, c) => sum + colorToOklch(c).l, 0) / fixed.length;
}

/** Suy ra nền của chủ đề từ độ sáng của các màu nó định nghĩa. */
function detectAppearance(foregrounds: Color[], backgrounds: Color[]): ThemeAppearance | undefined {
  const fg = averageLightness(foregrounds);
  const bg = averageLightness(backgrounds);
  if (fg !== undefined && bg !== undefined) return bg < fg ? "dark" : "light";
  if (bg !== undefined) return bg < LIGHTNESS_THRESHOLD ? "dark" : "light";
  if (fg !== undefined) return fg > LIGHTNESS_THRESHOLD ? "dark" : "light";
  return undefined;
}

/** Màu mặc định đoán khi terminal không báo cáo. */
function guessDefaultColors(appearance: ThemeAppearance): { foreground: Color; background: Color } {
  return GUESSED_DEFAULTS[appearance];
}

/** Chủ đề: giữ bản đồ token -> escape màu đã tính sẵn. */
export class Theme {
  readonly name: string;
  readonly appearance: ThemeAppearance;
  private readonly tokenValues: ResolvedThemeColorValues<ThemeColorValue>;
  private readonly colorMode: TerminalColorMode;
  private readonly fgAnsi: Record<ThemeToken, string>;
  private readonly bgAnsi: Record<ThemeToken, string>;

  constructor(json: ThemeJson, colorMode: TerminalColorMode = getTerminalColorMode()) {
    this.name = json.name;
    this.colorMode = colorMode;
    const resolved = resolveColors(json.colors, json.vars ?? {}) as ThemeColorValues<ThemeColorValue>;
    this.tokenValues = withThemeTokenFallbacks(resolved);

    const fgs: Color[] = [];
    const bgs: Color[] = [];
    this.fgAnsi = {} as Record<ThemeToken, string>;
    this.bgAnsi = {} as Record<ThemeToken, string>;

    for (const token of Object.keys(THEME_TOKENS) as ThemeToken[]) {
      const slot = THEME_TOKENS[token].slot;
      const raw = this.tokenValues[token];
      const color: Color =
        raw === "" ? guessDefaultColors(json.appearance ?? "dark").foreground : parseColor(raw);
      if (slot === "foreground") {
        fgs.push(color);
        this.fgAnsi[token] = foregroundAnsi(color, colorMode);
      } else {
        bgs.push(color);
        this.bgAnsi[token] = backgroundAnsi(color, colorMode);
      }
    }

    this.appearance = json.appearance ?? detectAppearance(fgs, bgs) ?? "dark";
  }

  /** Tô màu tiền cảnh theo token. */
  fg(token: ThemeColor, text: string): string {
    const ansi = this.fgAnsi[token];
    return ansi ? `${ansi}${text}\x1b[39m` : text;
  }

  /** Tô màu nền theo token. */
  bg(token: ThemeBg, text: string): string {
    const ansi = this.bgAnsi[token];
    return ansi ? `${ansi}${text}\x1b[49m` : text;
  }

  /** Tô kiểu kết hợp: màu, nền, thuộc tính chữ. */
  style(text: string, style: ThemeStyle): string {
    const fgAnsi = style.fg === undefined ? undefined : this.resolveFg(style.fg);
    const bgAnsi = style.bg === undefined ? undefined : this.resolveBg(style.bg);
    const attrs: TextAttributes = {
      bold: style.bold,
      dim: style.dim,
      italic: style.italic,
      underline: style.underline,
      inverse: style.inverse,
      strikethrough: style.strikethrough,
    };
    // ghép escape theo thứ tự đóng ngược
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
    if (attrs.bold) prefix += "\x1b[1m";
    if (attrs.dim) prefix += "\x1b[2m";
    if (attrs.bold || attrs.dim) suffix = `\x1b[22m${suffix}`;
    if (attrs.italic) {
      prefix += "\x1b[3m";
      suffix = `\x1b[23m${suffix}`;
    }
    if (attrs.underline) {
      prefix += "\x1b[4m";
      suffix = `\x1b[24m${suffix}`;
    }
    if (attrs.inverse) {
      prefix += "\x1b[7m";
      suffix = `\x1b[27m${suffix}`;
    }
    if (attrs.strikethrough) {
      prefix += "\x1b[9m";
      suffix = `\x1b[29m${suffix}`;
    }
    return `${prefix}${text}${suffix}`;
  }

  private resolveFg(token: ThemeColor | Color): string {
    if (typeof token !== "string") return foregroundAnsi(token, this.colorMode);
    return this.fgAnsi[token];
  }

  private resolveBg(token: ThemeBg | Color): string {
    if (typeof token !== "string") return backgroundAnsi(token, this.colorMode);
    return this.bgAnsi[token];
  }

  /** Mã hex của một token, để xuất HTML. */
  colorToHex(token: ThemeToken): string {
    const raw = this.tokenValues[token];
    if (raw === "") return "#000000";
    return colorToHex(parseColor(raw));
  }

  /**
   * Toàn bộ token → mã hex (Web UI map sang CSS variables — KHÔNG sinh ANSI).
   * Đây là phần "tách resolve màu khỏi sinh ANSI" cho Web.
   */
  tokenColors(): Record<ThemeToken, string> {
    const out = {} as Record<ThemeToken, string>;
    for (const token of Object.keys(THEME_TOKENS) as ThemeToken[]) {
      out[token] = this.colorToHex(token);
    }
    return out;
  }

  // In đám phụ: các phương thức style.
  bold(text: string): string {
    return `\x1b[1m${text}\x1b[22m`;
  }

  /** In nghiêng đoạn văn bản. */
  italic(text: string): string {
    return `\x1b[3m${text}\x1b[23m`;
  }

  /** Gạch chân đoạn văn bản. */
  underline(text: string): string {
    return `\x1b[4m${text}\x1b[24m`;
  }

  /** Gạch ngang đoạn văn bản. */
  strikethrough(text: string): string {
    return `\x1b[9m${text}\x1b[29m`;
  }

  /** Video ngược đoạn văn bản. */
  inverse(text: string): string {
    return `\x1b[7m${text}\x1b[27m`;
  }

  /** Làm mờ đoạn văn bản. */
  dim(text: string): string {
    return `\x1b[2m${text}\x1b[22m`;
  }

  /** Màu viền editor theo cấp độ suy nghĩ. */
  getThinkingBorderColor(level: string): (text: string) => string {
    const token = (["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const).includes(level as never)
      ? (`thinking${level.charAt(0).toUpperCase()}${level.slice(1)}` as ThemeColor)
      : "thinkingOff";
    return (text: string) => this.fg(token, text);
  }

  /** Màu viền editor ở chế độ bash. */
  getBashModeBorderColor(): (text: string) => string {
    return (text: string) => this.fg("bashMode", text);
  }

  /** Giá trị màu chữ thật của một token. */
  getColor(token: ThemeToken): Color {
    const raw = this.tokenValues[token];
    return raw === "" ? guessDefaultColors(this.appearance).foreground : parseColor(raw);
  }

  getColorMode(): TerminalColorMode {
    return this.colorMode;
  }

  /** Tất cả màu token đã phân giải. */
  get colors(): ResolvedThemeColorValues<Color> {
    const result: Record<ThemeToken, Color> = {} as Record<ThemeToken, Color>;
    for (const token of Object.keys(this.tokenValues) as ThemeToken[]) {
      const raw = this.tokenValues[token];
      result[token] = raw === "" ? guessDefaultColors(this.appearance).foreground : parseColor(raw);
    }
    return result;
  }
}

/**
 * Directory of this module, so the built-in themes resolve next to it.
 *
 * The previous implementation derived the path from process.cwd() and the
 * SOURCE layout ("<cwd>/src/modes/interactive/../theme"), which resolved to
 * "src/theme/dark.json" - a directory that does not exist - so
 * loadBuiltinTheme() threw ENOENT and getTheme() crashed on its first call
 * whenever no theme had been set. Deriving it from import.meta.url works both
 * from the TypeScript sources and from the compiled dist/ output.
 */
const THEME_DIR = dirname(fileURLToPath(import.meta.url));

/** Nạp theme từ file JSON. */
export function loadThemeFromFile(path: string): Theme {
  const json = JSON.parse(readFileSync(path, "utf8")) as ThemeJson;
  return new Theme(json);
}

/** Nạp theme có sẵn theo tên (dark/light). */
export function loadBuiltinTheme(name: string): Theme {
  const file = name === "light" ? "light.json" : "dark.json";
  return loadThemeFromFile(resolve(THEME_DIR, file));
}

/** Nạp theme JSON từ file bất kỳ (dùng cho theme người dùng). */
export function loadThemeJson(name: string): ThemeJson {
  // Thử load từ file theme của người dùng
  const customPath = resolve(THEME_DIR, "..", "..", "..", "themes", `${name}.json`);
  try {
    return JSON.parse(readFileSync(customPath, "utf8")) as ThemeJson;
  } catch {
    // Fallback về built-in
    const file = name === "light" ? "light.json" : "dark.json";
    return JSON.parse(readFileSync(resolve(THEME_DIR, file), "utf8")) as ThemeJson;
  }
}

// ============================================================================
// Theme toàn cục cho phiên làm việc hiện tại
// ============================================================================

let activeTheme: Theme | undefined;

export function setTheme(themeInstance: Theme | undefined): void {
  activeTheme = themeInstance;
}

/** Đặt chủ đề và trả lại nó (tiện chuân hóa). */
export function setThemeInstance(instance: Theme): Theme {
  activeTheme = instance;
  return instance;
}

export function getTheme(): Theme {
  if (!activeTheme) activeTheme = loadBuiltinTheme("dark");
  return activeTheme;
}

// ============================================================================
// TUI Helpers - mapping tokens cho các thành phần giao diện
// ============================================================================


