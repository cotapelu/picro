// SyntaxHighlighter - tô sáng mã nguồn cho khối code trong markdown
// Bắt chước nguyên tắc pi-mono utils/syntax-highlight.ts (loadAllHighlightLanguages):
//   - Không thêm dependency nặng (highlight.js) — tự tokenize các ngôn ngữ phổ biến
//   - Mỗi token gán một "loại" (comment/keyword/string/...); lớp theme map loại -> màu
//   - ANSI escape được giữ nguyên khi wrap/cắt nhờ core/TerminalText
//   - Ngôn ngữ không nhận diện: trả về mã thô (không lỗi)
// Port sang TSX riêng, khong copy code truc iep.

/** Các loại token syntax (khớp token màu của theme). */
export type SyntaxTokenType =
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "function"
  | "variable"
  | "type"
  | "operator"
  | "punctuation"
  | "plain";

export interface SyntaxToken {
  type: SyntaxTokenType;
  value: string;
}

export interface SyntaxHighlightResult {
  tokens: SyntaxToken[];
  language: string;
}

/** Từ khóa chung cho ngôn ngữ họ C / JS / TS. */
const C_KEYWORDS = new Set([
  "abstract", "as", "async", "await", "base", "bool", "boolean", "break", "byte", "case",
  "catch", "char", "checked", "class", "const", "continue", "decimal", "default", "defer",
  "do", "double", "else", "enum", "event", "explicit", "export", "extends", "extern",
  "false", "finally", "fixed", "float", "for", "foreach", "function", "get", "goto",
  "if", "implements", "implicit", "import", "in", "instanceof", "int", "interface",
  "internal", "is", "let", "lock", "long", "namespace", "new", "null", "object", "operator",
  "out", "override", "params", "private", "protected", "public", "readonly", "ref",
  "return", "sbyte", "sealed", "set", "short", "sizeof", "stackalloc", "static", "string",
  "struct", "super", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong",
  "unchecked", "unsafe", "ushort", "using", "var", "virtual", "void", "volatile", "when",
  "where", "while", "with", "yield", "def", "fn", "impl", "mod", "pub", "mut", "self",
  "Self", "trait", "type", "dyn", "unsafe", "move", "match", "loop", "elif", "except",
  "raise", "pass", "lambda", "global", "nonlocal", "del", "assert", "from", "package",
]);

/** Từ khóa riêng Python. */
const PY_KEYWORDS = new Set([
  "and", "or", "not", "if", "elif", "else", "for", "while", "break", "continue", "def",
  "class", "return", "yield", "import", "from", "as", "try", "except", "finally", "raise",
  "with", "pass", "lambda", "global", "nonlocal", "del", "assert", "in", "is", "None",
  "True", "False", "async", "await",
]);

/** Từ khóa shell/bash. */
const SH_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case",
  "esac", "function", "in", "select", "return", "break", "continue", "local", "declare",
  "export", "readonly", "source", "alias", "set", "unset", "shift", "exit", "trap",
]);

/** Kiểu dữ liệu phổ biến để tô khác biệt. */
const COMMON_TYPES = new Set([
  "string", "number", "boolean", "object", "unknown", "any", "never", "void", "null",
  "undefined", "Array", "Promise", "Map", "Set", "Date", "RegExp", "Error", "Record",
  "Partial", "Required", "Readonly", "Pick", "Omit", "int", "float", "double", "char",
  "bool", "byte", "long", "short", "usize", "isize", "u8", "u16", "u32", "u64", "i8",
  "i16", "i32", "i64", "f32", "f64", "str", "String", "Vec", "HashMap", "Option", "Result",
]);

/** Chuẩn hóa tên ngôn ngữ từ fence info string (vd "typescript", "python", "bash"). */
export function normalizeLanguage(info: string | undefined): string {
  if (!info) return "text";
  const first = info.trim().split(/\s+/)[0]?.toLowerCase() ?? "text";
  const aliases: Record<string, string> = {
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    ts: "typescript",
    tsx: "typescript",
    mts: "typescript",
    cts: "typescript",
    sh: "bash",
    shell: "bash",
    zsh: "bash",
    console: "bash",
    py: "python",
    python3: "python",
    rb: "ruby",
    yml: "yaml",
    md: "markdown",
    "c++": "cpp",
    "c#": "csharp",
    cs: "csharp",
    kt: "kotlin",
    golang: "go",
  };
  return aliases[first] ?? first;
}

/** Có hỗ trợ tô sáng cho ngôn ngữ này không. */
export function isSupportedLanguage(language: string): boolean {
  return SUPPORTED.has(language) || SUPPORTED.has(normalizeLanguage(language));
}

const SUPPORTED = new Set([
  "javascript", "typescript", "python", "bash", "json", "html", "css", "go", "rust",
  "java", "c", "cpp", "csharp", "ruby", "sql", "yaml", "markdown", "text",
]);

/**
 * Tokenizer helper functions for syntax highlighting.
 * Each function takes explicit parameters (no closures) so they can be
 * unit-tested individually.
 */

function syntaxPush(
  tokens: SyntaxToken[],
  type: SyntaxTokenType,
  value: string,
): void {
  if (!value) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) last.value += value;
  else tokens.push({ type, value });
}

function scanComment(
  code: string,
  i: number,
  n: number,
  lang: string,
  tokens: SyntaxToken[],
): { advance: number; done: boolean } {
  if (isLineComment(code, i, lang)) {
    syntaxPush(tokens, "comment", code.slice(i));
    return { advance: n, done: true };
  }
  if (code[i] === "/" && code[i + 1] === "*") {
    const end = code.indexOf("*/", i + 2);
    const stop = end === -1 ? n : end + 2;
    syntaxPush(tokens, "comment", code.slice(i, stop));
    return { advance: stop - i, done: false };
  }
  return { advance: 0, done: false };
}

/** Whether the position starts a line comment for the given language. */
function isLineComment(code: string, i: number, lang: string): boolean {
  if (code[i] === "/" && code[i + 1] === "/") return true;
  if (isHashLineComment(code, i, lang)) return true;
  if (isSqlDashDashComment(code, i, lang)) return true;
  return false;
}

/** Whether the position starts a "#"-style line comment. */
function isHashLineComment(code: string, i: number, lang: string): boolean {
  return code[i] === "#" && (lang === "python" || lang === "bash" || lang === "yaml" || lang === "ruby");
}

/** Whether the position starts a "--" line comment (SQL). */
function isSqlDashDashComment(code: string, i: number, lang: string): boolean {
  return code[i] === "-" && code[i + 1] === "-" && lang === "sql";
}

function scanString(
  code: string,
  i: number,
  n: number,
  tokens: SyntaxToken[],
): { advance: number } {
  const quote = code[i];
  let j = i + 1;
  while (j < n) {
    if (code[j] === "\\") { j += 2; continue; }
    if (code[j] === quote) { j++; break; }
    j++;
  }
  syntaxPush(tokens, "string", code.slice(i, j));
  return { advance: j - i };
}

function scanNumber(
  code: string,
  i: number,
  n: number,
  tokens: SyntaxToken[],
): { advance: number } {
  let j = i;
  while (j < n) {
    const ch = code[j];
    if (ch === undefined || !/[0-9a-fA-FxXoObB._]/.test(ch)) break;
    j++;
  }
  syntaxPush(tokens, "number", code.slice(i, j));
  return { advance: j - i };
}

function scanIdentifier(
  code: string,
  i: number,
  n: number,
  lang: string,
  keywords: Set<string>,
  COMMON_TYPES: Set<string>,
  tokens: SyntaxToken[],
): { advance: number } {
  let j = i;
  while (j < n) {
    const ch = code[j];
    if (ch === undefined || !/[A-Za-z0-9_$]/.test(ch)) break;
    j++;
  }
  const word = code.slice(i, j);
  const nextCh = code[j];

  if (keywords.has(word)) {
    syntaxPush(tokens, "keyword", word);
  } else if (COMMON_TYPES.has(word) || /^[A-Z][A-Za-z0-9]*$/.test(word)) {
    syntaxPush(tokens, "type", word);
  } else if (nextCh === "(") {
    syntaxPush(tokens, "function", word);
  } else if (nextCh === ":" && lang !== "bash") {
    syntaxPush(tokens, "variable", word);
  } else {
    syntaxPush(tokens, "variable", word);
  }
  return { advance: j - i };
}

/** Whether the position starts a number literal. */
function isNumberStart(code: string, i: number): boolean {
  if (/[0-9]/.test(code[i] ?? "")) return true;
  return code[i] === "." && /[0-9]/.test(code[i + 1] ?? "");
}

function scanOperator(
  code: string,
  i: number,
  tokens: SyntaxToken[],
): { advance: number } {
  const op = code[i];
  if (op !== undefined) syntaxPush(tokens, "operator", op);
  return { advance: 1 };
}

function scanPunctuation(
  code: string,
  i: number,
  tokens: SyntaxToken[],
): { advance: number } {
  const punct = code[i];
  if (punct !== undefined) syntaxPush(tokens, "punctuation", punct);
  return { advance: 1 };
}

function advanceOneToken(
  code: string,
  i: number,
  n: number,
  lang: string,
  keywords: Set<string>,
  COMMON_TYPES: Set<string>,
  tokens: SyntaxToken[],
): number {
  const c = code[i];
  if (c === undefined) return 1;
  if (c === '"' || c === "'" || c === "`") {
    return scanString(code, i, n, tokens).advance;
  }
  if (isNumberStart(code, i)) {
    return scanNumber(code, i, n, tokens).advance;
  }
  if (/[A-Za-z_$]/.test(c)) {
    return scanIdentifier(code, i, n, lang, keywords, COMMON_TYPES, tokens).advance;
  }
  if (/[+\-*/%=<>!&|^~?]/.test(c)) {
    return scanOperator(code, i, tokens).advance;
  }
  if (/[(){}[\].,;:]/.test(c)) {
    return scanPunctuation(code, i, tokens).advance;
  }
  syntaxPush(tokens, "plain", c);
  return 1;
}

function tokenizeCode(
  code: string,
  lang: string,
  keywords: Set<string>,
  COMMON_TYPES: Set<string>,
): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const n = code.length;
  let i = 0;
  for (; i < n; ) {
    const result = scanComment(code, i, n, lang, tokens);
    if (result.done) {
      // eslint-disable-next-line no-useless-assignment -- ESLint 10.x false-positive: `i` is read in the `for (; i < n;)` condition
      i += result.advance;
      break;
    }
    if (result.advance > 0) {
      i += result.advance;
      continue;
    }
    i += advanceOneToken(code, i, n, lang, keywords, COMMON_TYPES, tokens);
  }

  return tokens;
}

/**
 * Tokenize một dòng mã. Đây là tokenizer NHẸ (không phải parser đầy đủ): đủ để tô
 * màu comment / string / number / keyword trong phạm vi một dòng. Chuỗi nhiều
 * dòng (template literal, docstring) không được theo dõi — chấp nhận được vì
 * markdown code block thường là ví dụ ngắn.
 */
export function highlightSyntax(code: string, language: string): SyntaxHighlightResult {
  const lang = normalizeLanguage(language);
  const keywords = lang === "python" ? PY_KEYWORDS : lang === "bash" ? SH_KEYWORDS : C_KEYWORDS;
  const tokens = tokenizeCode(code, lang, keywords, COMMON_TYPES);
  return { tokens, language: lang };
}

/** Bản đồ loại token -> token màu của theme. */
const TOKEN_TO_THEME: Record<SyntaxTokenType, string> = {
  comment: "syntaxComment",
  keyword: "syntaxKeyword",
  string: "syntaxString",
  number: "syntaxNumber",
  function: "syntaxFunction",
  variable: "syntaxVariable",
  type: "syntaxType",
  operator: "syntaxOperator",
  punctuation: "syntaxPunctuation",
  plain: "text",
};

/** Lấy token màu của theme ứng với loại syntax. */
export function themeTokenFor(tokenType: SyntaxTokenType): string {
  return TOKEN_TO_THEME[tokenType] ?? "text";
}

/** Ngôn ngữ nào được hỗ trợ (dùng cho test/UI). */
export function supportedLanguages(): string[] {
  return [...SUPPORTED].sort();
}

/** Số lượng ngôn ngữ đã đăng ký (dùng cho cache invalidation). */
export function getHighlightLanguageCount(): number {
  return SUPPORTED.size;
}