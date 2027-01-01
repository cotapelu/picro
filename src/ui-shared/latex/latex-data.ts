// latex-data - bảng ký hiệu + formatter + layout types (tách từ Latex.ts —
// Iteration 106, file-level max-lines). Dependency direction: data ← parser ← Latex.

export const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  varkappa: "ϰ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", varpi: "ϖ",
  rho: "ρ", varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ",
  phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  pm: "±", mp: "∓", times: "×", div: "÷", cdot: "·", ast: "∗", star: "⋆",
  circ: "∘", bullet: "•", oplus: "⊕", ominus: "⊖", otimes: "⊗", oslash: "⊘",
  odot: "⊙", dagger: "†", ddagger: "‡",
  cap: "∩", cup: "∪", bigcap: "⋂", bigcup: "⋃", bigwedge: "⋀", bigvee: "⋁",
  setminus: "∖", in: "∈", notin: "∉", ni: "∋",
  subset: "⊂", supset: "⊃", subseteq: "⊆", supseteq: "⊇",
  prec: "≺", succ: "≻", preceq: "≼", succeq: "≽",
  ll: "≪", gg: "≫", leq: "≤", geq: "≥", neq: "≠", equiv: "≡",
  approx: "≈", sim: "∼", simeq: "≃", cong: "≅", asymp: "≍", propto: "∝",
  parallel: "∥", perp: "⊥", mid: "∣", models: "⊨", vdash: "⊢",
  forall: "∀", exists: "∃", nexists: "∄", neg: "¬", land: "∧", lor: "∨",
  to: "→", rightarrow: "→", longrightarrow: "→",
  leftarrow: "←", gets: "←", leftrightarrow: "↔", mapsto: "↦",
  uparrow: "↑", downarrow: "↓",
  Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔",
  implies: "⇒", iff: "⇔",
  partial: "∂", nabla: "∇", infty: "∞", emptyset: "∅",
  angle: "∠", triangle: "△", square: "□", lozenge: "◊",
  checkmark: "✓", prime: "′", hbar: "ℏ", ell: "ℓ",
  ldots: "…", dots: "…", cdots: "⋯", vdots: "⋮", ddots: "⋱",
  langle: "⟨", rangle: "⟩", lbrace: "{", rbrace: "}",
  lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉",
  sum: "∑", prod: "∏", coprod: "∐", int: "∫", oint: "∮",
  Im: "ℑ",
  Join: "⋈",
  Longleftarrow: "⇐",
  Longleftrightarrow: "⇔",
  Longrightarrow: "⇒",
  Re: "ℜ",
  Vdash: "⊩",
  Vert: "‖",
  Vvdash: "⊪",
  aleph: "ℵ",
  amalg: "⨿",
  backslash: "\\",
  because: "∵",
  beth: "ℶ",
  bigcirc: "○",
  bigodot: "⨀",
  bigoplus: "⨁",
  bigotimes: "⨂",
  bigsqcup: "⨆",
  biguplus: "⨄",
  bot: "⊥",
  bowtie: "⋈",
  colon: ":",
  complement: "∁",
  daleth: "ℸ",
  dashv: "⊣",
  doteq: "≐",
  fullouterjoin: "⟗",
  ge: "≥",
  geqslant: "≥",
  gimel: "ℷ",
  hookleftarrow: "↩",
  hookrightarrow: "↪",
  iiint: "∭",
  iint: "∬",
  lVert: "‖",
  le: "≤",
  leadsto: "⇝",
  leftharpoondown: "↽",
  leftharpoonup: "↼",
  leftouterjoin: "⟕",
  leftrightharpoons: "⇋",
  leqslant: "≤",
  longleftarrow: "←",
  longleftrightarrow: "↔",
  longmapsto: "↦",
  ltimes: "⋉",
  lvert: "|",
  ne: "≠",
  nearrow: "↗",
  nvDash: "⊭",
  nvdash: "⊬",
  nwarrow: "↖",
  rVert: "‖",
  rightharpoondown: "⇁",
  rightharpoonup: "⇀",
  rightleftharpoons: "⇌",
  rightouterjoin: "⟖",
  rightsquigarrow: "⇝",
  rtimes: "⋊",
  rvert: "|",
  searrow: "↘",
  sqcap: "⊓",
  sqcup: "⊔",
  sqsubset: "⊏",
  sqsubseteq: "⊑",
  sqsupset: "⊐",
  sqsupseteq: "⊒",
  swarrow: "↙",
  therefore: "∴",
  top: "⊤",
  triangleleft: "◁",
  triangleright: "▷",
  twoheadleftarrow: "↞",
  twoheadrightarrow: "↠",
  uplus: "⊎",
  varnothing: "∅",
  vee: "∨",
  vert: "|",
  wedge: "∧",
  wp: "℘",
  wr: "≀",
};

export const SUPERSCRIPTS: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶",
  "7": "⁷", "8": "⁸", "9": "⁹", "+": "⁺", "-": "⁻", "=": "⁼",
  "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ",
};
export const SUBSCRIPTS: Record<string, string> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆",
  "7": "₇", "8": "₈", "9": "₉", "+": "₊", "-": "₋", "=": "₌",
  "(": "₍", ")": "₎", a: "ₐ", e: "ₑ", i: "ᵢ", o: "ₒ", x: "ₓ",
};
export const BLACKBOARD: Record<string, string> = {
  C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ",
};
export const NAMED_OPERATORS = new Set([
  "arccos", "arcsin", "arctan", "arg", "cos", "cosh", "cot", "coth", "csc",
  "det", "dim", "exp", "gcd", "hom", "inf", "ker", "lg", "lim", "liminf",
  "limsup", "ln", "log", "max", "min", "sec", "sin", "sinh", "sup", "tan", "tanh",
]);
export const PLAIN_WRAPPERS = new Set([
  "text", "textbf", "textit", "textrm", "textsf", "texttt", "mathrm", "mathit",
  "mathbf", "mathcal", "mathfrak", "mathsf", "mathtt", "operatorname", "mbox", "bm",
]);
export const FONT_SWITCHES = new Set(["bf", "cal", "it", "rm", "sf", "sl", "tt"]);
export const IGNORED = new Set(["displaystyle", "limits", "nolimits", "textstyle", "scriptstyle"]);
export const SPACING = new Set([",", ":", ";", " ", "quad", "qquad", "enspace", "thinspace", "!"]);
export const COMMAND_PUNCT = new Set(["{", "}", "$", "%", "#", "_", "&"]);
export const NEGATED: Record<string, string> = {
  "<": "≮", ">": "≯", "=": "≠", "≤": "≰", "≥": "≱", "∈": "∉", "∼": "≁", "≈": "≉", "≡": "≢",
};

export function replaceChars(value: string, table: Record<string, string>): string | undefined {
  let out = "";
  for (const ch of value) {
    const mapped = table[ch];
    if (mapped === undefined) return undefined;
    out += mapped;
  }
  return out;
}

export function formatScript(value: string, kind: "sub" | "sup"): string {
  const table = kind === "sub" ? SUBSCRIPTS : SUPERSCRIPTS;
  const unicode = replaceChars(value, table);
  if (unicode !== undefined) return unicode;
  const single = [...value].length === 1;
  return kind === "sub" ? `_${single ? value : `(${value})`}` : `^${single ? value : `(${value})`}`;
}

export function formatFraction(num: string, den: string): string {
  const simpleNum = /^[\p{L}\p{N}.]+$/u.test(num);
  const simpleDen = /^[\p{N}.]+$/u.test(den) || [...den].length === 1;
  return `${simpleNum ? num : `(${num})`}/${simpleDen ? den : `(${den})`}`;
}

export function formatRoot(value: string, symbol = "√"): string {
  return /^[\p{L}\p{N}.]+$/u.test(value) ? `${symbol}${value}` : `${symbol}(${value})`;
}

export function normalizeOutput(value: string): string {
  return value
    .split("\n")
    // Chỉ gộp khoảng trắng THẬNG: PROTECTED_SPACE là ký tự PUA nên regex \s
    // không khớp, nên padding bố cục đi qua bước này mà không bị cắt.
    .map((line) => line.replace(/[\t ]+/g, " ").trim())
    .filter((line, i, all) => line.length > 0 || (i > 0 && i < all.length - 1))
    .join("\n")
    .trim();
}

export interface LayoutNode {
  type: "fraction" | "script" | "operator" | "matrix";
  numerator?: string;
  denominator?: string;
  lower?: string;
  upper?: string;
  operator?: string;
  lines?: string[];
  baseline?: number;
}

export interface Layout {
  lines: string[];
  width: number;
  baseline: number;
}

/**
 * Marker đánh dấu node bố cục 2D (phân số, chỉ số trên/dưới, matrix).
 *
 * Dùng Private Use Area (U+F0000/U+F0001) như pi-mono: các ký tự này không bao giờ
 * do người dùng gõ vào và không terminal nào hiển thị chúng, nên chắc chắn không
 * va vào nội dung thật. Bản cũ dùng soft hyphen U+00AD + chữ số — U+00AD là ký tự
 * Unicode bình thường, có thể xuất hiện trong công thức thật, và khi thì parser
 * hiểu nhầm là layout node index, phá toàn bộ bố cục của công thức.
 */
export const MARKER_START = "\u{f0000}";
export const MARKER_END = "\u{f0001}";
/** Khoảng trắng được bảo vệ (không bị trim) trong layout matrix/cases. */
export const PROTECTED_SPACE = "\u{f0002}";

