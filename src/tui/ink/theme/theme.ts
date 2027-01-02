// Theme - chủ đề màu của giao diện tương tác
// Bắt chước nguyên tắc pi-mono theme/theme.ts:
//   - Nạp theme JSON, phân giải tham chiếu biến (vars) và fallback token
//   - theme.fg(token, text) / theme.bg(token, text): tô màu theo token
//   - theme.style(text, { fg, bg, bold, italic, ... }): tô kiểu kết hợp
//   - getThinkingBorderColor(level) / getBashModeBorderColor()
//   - parseColor/colorToHex/mixColors lấy từ tầng core
//   - appearance: "dark" | "light" để suy ra màu theo nền
// Port sang TSX riêng, khong copy code truc iep.
/* eslint-disable complexity */

import {
  type Color,
  colorToHex,
  colorToOklch,
  indexedColor,
  mixColors,
  parseColor,
  type RgbColor,
  type TerminalColorMode,
} from "../core/index.js";
import {
  type ThemeColorValue,
  type ThemeBg,
  type ThemeColor,
  type ThemeToken,
} from "./theme-tokens.js";

import hljs from "highlight.js";
import { isSupportedLanguage, getHighlightLanguageCount } from "../core/syntax-highlight.js";
import {
  Theme,
  getTheme,
  loadThemeFromFile,
  loadBuiltinTheme,
  setTheme,
  setThemeInstance,
  loadThemeJson,
  resolveVarRefs,
  type ThemeJson,
  type TerminalTheme,
  type ThemeAppearance,
  type ThemeStyle,
} from "./theme-core.js";

// Re-export: public API cũ (consumers + index.ts `export *`).
export {
  Theme,
  loadThemeFromFile,
  loadBuiltinTheme,
  setTheme,
  setThemeInstance,
  getTheme,
};
export type { ThemeJson, TerminalTheme, ThemeAppearance, ThemeStyle };

/** Theme mapping cho Markdown renderer. */
export function getMarkdownTheme(): MarkdownTheme {
  const t = getTheme();
  return {
    heading: (text: string) => t.fg("mdHeading", text),
    link: (text: string) => t.fg("mdLink", text),
    linkUrl: (text: string) => t.fg("mdLinkUrl", text),
    code: (text: string) => t.fg("mdCode", text),
    codeBlock: (text: string) => t.fg("mdCodeBlock", text),
    codeBlockBorder: (text: string) => t.fg("mdCodeBlockBorder", text),
    quote: (text: string) => t.fg("mdQuote", text),
    quoteBorder: (text: string) => t.fg("mdQuoteBorder", text),
    hr: (text: string) => t.fg("mdHr", text),
    listBullet: (text: string) => t.fg("mdListBullet", text),
    bold: (text: string) => t.bold(text),
    italic: (text: string) => t.italic(text),
    underline: (text: string) => t.underline(text),
    strikethrough: (text: string) => t.strikethrough(text),
    highlightCode,
  };
}

/** Theme mapping cho SelectList. */
export function getSelectListTheme(): SelectListTheme {
  const t = getTheme();
  return {
    selectedPrefix: (text: string) => t.fg("accent", text),
    selectedText: (text: string) => t.fg("accent", text),
    description: (text: string) => t.fg("muted", text),
    scrollInfo: (text: string) => t.fg("muted", text),
    noMatch: (text: string) => t.fg("muted", text),
  };
}

/** Theme mapping cho Editor. */
export function getEditorTheme(): EditorTheme {
  const t = getTheme();
  return {
    borderColor: (text: string) => t.fg("borderMuted", text),
    selectList: getSelectListTheme(),
  };
}

/** Theme mapping cho SettingsList. */
export function getSettingsListTheme(): SettingsListTheme {
  const t = getTheme();
  return {
    label: (text: string, selected: boolean) => (selected ? t.fg("accent", text) : text),
    value: (text: string, selected: boolean) => (selected ? t.fg("accent", text) : t.fg("muted", text)),
    description: (text: string) => t.fg("dim", text),
    cursor: t.fg("accent", "→ "),
    hint: (text: string) => t.fg("dim", text),
  };
}

/** Highlight code với highlight.js, sử dụng token màu của theme. */
export function highlightCode(code: string, lang?: string): string[] {
  const t = getTheme();
  const validLang = lang && isSupportedLanguage(lang) ? lang : undefined;
  if (!validLang) {
    return code.split("\n").map((line) => t.fg("mdCodeBlock", line));
  }
  const opts = {
    language: validLang,
    ignoreIllegals: true,
    theme: {
      keyword: (s: string) => t.fg("syntaxKeyword", s),
      built_in: (s: string) => t.fg("syntaxType", s),
      literal: (s: string) => t.fg("syntaxNumber", s),
      number: (s: string) => t.fg("syntaxNumber", s),
      regexp: (s: string) => t.fg("syntaxString", s),
      string: (s: string) => t.fg("syntaxString", s),
      subst: (s: string) => t.fg("text", s),
      comment: (s: string) => t.fg("syntaxComment", s),
      doctag: (s: string) => t.fg("syntaxComment", s),
      meta: (s: string) => t.fg("muted", s),
      function: (s: string) => t.fg("syntaxFunction", s),
      title: (s: string) => t.fg("syntaxFunction", s),
      class: (s: string) => t.fg("syntaxType", s),
      type: (s: string) => t.fg("syntaxType", s),
      tag: (s: string) => t.fg("syntaxPunctuation", s),
      name: (s: string) => t.fg("syntaxKeyword", s),
      attr: (s: string) => t.fg("syntaxVariable", s),
      variable: (s: string) => t.fg("syntaxVariable", s),
      params: (s: string) => t.fg("syntaxVariable", s),
      operator: (s: string) => t.fg("syntaxOperator", s),
      punctuation: (s: string) => t.fg("syntaxPunctuation", s),
      emphasis: (s: string) => t.italic(s),
      strong: (s: string) => t.bold(s),
      link: (s: string) => t.underline(s),
      addition: (s: string) => t.fg("toolDiffAdded", s),
      deletion: (s: string) => t.fg("toolDiffRemoved", s),
    },
  };
  try {
    return hljs.highlight(code, opts).value.split("\n");
  } catch {
    return code.split("\n").map((line) => t.fg("mdCodeBlock", line));
  }
}

/**
 * Highlighter per-owner để cache kết quả tô sáng.
 * Mỗi owner (vd mỗi tool result) giữ cache riêng, sống đúng bằng tuổi của code.
 */
export class CodeHighlighter {
  private last?: {
    code: string;
    lang: string | undefined;
    theme: Theme | undefined;
    languageCount: number;
    lines: readonly string[];
  };

  /** Như highlightCode nhưng cache kết quả theo owner. */
  highlight(code: string, lang: string | undefined): readonly string[] {
    const currentTheme = getTheme();
    const languageCount = getHighlightLanguageCount();
    const last = this.last;
    if (
      last?.code === code &&
      last.lang === lang &&
      last.theme === currentTheme &&
      last.languageCount === languageCount
    ) {
      return last.lines;
    }
    const lines = highlightCode(code, lang);
    this.last = { code, lang, theme: currentTheme, languageCount, lines };
    return lines;
  }
}

/** Bản ánh xạ phần mở rộng file sang tên ngôn ngữ để highlight cú pháp. */
const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  dart: "dart",
  groovy: "groovy",
  gradle: "groovy",
  nix: "nix",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "fish",
  ps1: "powershell",
  sql: "sql",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sass: "sass",
  less: "less",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  md: "markdown",
  markdown: "markdown",
  dockerfile: "dockerfile",
  makefile: "makefile",
  cmake: "cmake",
  lua: "lua",
  perl: "perl",
  r: "r",
  scala: "scala",
  clj: "clojure",
  ex: "elixir",
  exs: "elixir",
  erl: "erlang",
  hs: "haskell",
  ml: "ocaml",
  vim: "vim",
  graphql: "graphql",
  proto: "protobuf",
  tf: "hcl",
  hcl: "hcl",
};

/** Lấy ngôn ngữ từ đuôi file. */
export function getLanguageFromPath(filePath: string): string | undefined {
  const ext = filePath.split(".").pop()?.toLowerCase();
  if (!ext) return undefined;
  return EXT_TO_LANG[ext];
}

/** Lấy theme màu dùng cho xuất HTML (CSS custom properties). */
export function getResolvedThemeColors(themeName?: string): Record<string, string> {
  const colors = loadBuiltinTheme(themeName ?? getTheme().name ?? "dark").colors;
  return Object.fromEntries(
    Object.entries(colors).map(([token, color]) => [token, colorToHex(color)]),
  );
}

/** Kiểm tra theme có phải light theme không (cho CSS light/dark variants). */
export function isLightTheme(themeName?: string): boolean {
  return loadBuiltinTheme(themeName ?? getTheme().name ?? "dark").appearance === "light";
}

/** Lấy màu xuất HTML từ theme JSON. */
export function getThemeExportColors(themeName?: string): {
  pageBg?: string;
  cardBg?: string;
  infoBg?: string;
} {
  const name = themeName ?? getTheme().name ?? "dark";
  if (name === "system") return {};
  try {
    const themeJson = loadThemeJson(name);
    const exportSection = themeJson.export;
    if (!exportSection) return {};

    const vars = themeJson.vars ?? {};
    const resolve = (value: ThemeColorValue | undefined): string | undefined => {
      if (value === undefined) return undefined;
      const resolved = resolveVarRefs(value, vars);
      if (typeof resolved === "number") return colorToHex(indexedColor(resolved));
      if (resolved === "") return undefined;
      if (/^okhsl\(/i.test(resolved)) return colorToHex(parseColor(resolved));
      return resolved;
    };

    return {
      pageBg: resolve(exportSection['pageBg']),
      cardBg: resolve(exportSection['cardBg']),
      infoBg: resolve(exportSection['infoBg']),
    };
  } catch {
    return {};
  }
}

// ============================================================================
// Types for TUI Helpers
// ============================================================================

interface MarkdownTheme {
  heading: (text: string) => string;
  link: (text: string) => string;
  linkUrl: (text: string) => string;
  code: (text: string) => string;
  codeBlock: (text: string) => string;
  codeBlockBorder: (text: string) => string;
  quote: (text: string) => string;
  quoteBorder: (text: string) => string;
  hr: (text: string) => string;
  listBullet: (text: string) => string;
  bold: (text: string) => string;
  italic: (text: string) => string;
  underline: (text: string) => string;
  strikethrough: (text: string) => string;
  highlightCode: (code: string, lang?: string) => string[];
}

interface SelectListTheme {
  selectedPrefix: (text: string) => string;
  selectedText: (text: string) => string;
  description: (text: string) => string;
  scrollInfo: (text: string) => string;
  noMatch: (text: string) => string;
}

interface EditorTheme {
  borderColor: (text: string) => string;
  selectList: SelectListTheme;
}

interface SettingsListTheme {
  label: (text: string, selected: boolean) => string;
  value: (text: string, selected: boolean) => string;
  description: (text: string) => string;
  cursor: string;
  hint: (text: string) => string;
}

export { mixColors, parseColor, colorToHex, colorToOklch, resolveVarRefs, loadThemeJson };
export type { RgbColor, Color, TerminalColorMode, ThemeToken, ThemeColor, ThemeBg };

// Re-export helpers for convenience
export { indexedColor } from "../core/index.js";
export { isSupportedLanguage } from "../core/syntax-highlight.js";