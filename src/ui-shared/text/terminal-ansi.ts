// terminal-ansi - máy ANSI escape: độ dài mã, tracker SGR/OSC8, tokenize, strip
// Tách từ TerminalText.ts.

import {
  BEL,
  BEL_CODE,
  CR_CODE,
  ESC,
  ESC_CODE,
  OSC8_PREFIX,
  SPACE_CODE,
  ST,
  TAB_CODE,
  TILDE_CODE,
  graphemeSegmenter,
} from "./terminal-shared.js";

// Ký tự kết thúc escape sequence trong CSI.
const CHAR_M = 0x6d;
const CHAR_G = 0x47;
const CHAR_K = 0x4b;
const CHAR_H = 0x48;
const CHAR_J = 0x4a;
const CSI_FINAL_BYTES = new Set<number>([CHAR_M, CHAR_G, CHAR_K, CHAR_H, CHAR_J]);

const SGR_OPEN = `${ESC}[`;
const SGR_PARAMS = /^[\d;]*$/;

// Mã SGR cơ bản (đặt tên để không dùng magic number).
const SGR_BOLD = 1;
const SGR_DIM = 2;
const SGR_ITALIC = 3;
const SGR_UNDERLINE = 4;
const SGR_INVERSE = 7;
const SGR_STRIKE = 9;
const SGR_BOLD_OFF = 21;
const SGR_DIM_OFF = 22;
const SGR_ITALIC_OFF = 23;
const SGR_UNDERLINE_OFF = 24;
const SGR_INVERSE_OFF = 27;
const SGR_STRIKE_OFF = 29;
const SGR_FG_EXT = 38;
const SGR_BG_EXT = 48;
const SGR_FG_DEFAULT = 39;
const SGR_BG_DEFAULT = 49;
const SGR_FG_BASIC_LO = 30;
const SGR_FG_BASIC_HI = 37;
const SGR_FG_BRIGHT_LO = 90;
const SGR_FG_BRIGHT_HI = 97;
const SGR_BG_BASIC_LO = 40;
const SGR_BG_BASIC_HI = 47;
const SGR_BG_BRIGHT_LO = 100;
const SGR_BG_BRIGHT_HI = 107;

type SgrFlag = "bold" | "dim" | "italic" | "underline" | "inverse" | "strikethrough";

const SGR_ON: ReadonlyMap<number, SgrFlag> = new Map<number, SgrFlag>([
  [SGR_BOLD, "bold"],
  [SGR_DIM, "dim"],
  [SGR_ITALIC, "italic"],
  [SGR_UNDERLINE, "underline"],
  [SGR_INVERSE, "inverse"],
  [SGR_STRIKE, "strikethrough"],
]);

const SGR_OFF: ReadonlyMap<number, readonly SgrFlag[]> = new Map<number, readonly SgrFlag[]>([
  [SGR_BOLD_OFF, ["bold", "dim"]],
  [SGR_DIM_OFF, ["bold", "dim"]],
  [SGR_ITALIC_OFF, ["italic"]],
  [SGR_UNDERLINE_OFF, ["underline"]],
  [SGR_INVERSE_OFF, ["inverse"]],
  [SGR_STRIKE_OFF, ["strikethrough"]],
]);

/** Độ dài mã escape tại vị trí pos, hoặc 0 nếu không phải escape. */
export function ansiCodeLength(str: string, pos: number): number {
  if (pos >= str.length || str.charCodeAt(pos) !== ESC_CODE) return 0;
  const next = str[pos + 1];

  if (next === "[") {
    return csiSequenceLength(str, pos + 2);
  }
  if (next === "]" || next === "_") {
    return oscSequenceLength(str, pos + 2);
  }
  return 0;
}

/** Length of a CSI sequence found after "ESC["; 0 when unterminated. */
function csiSequenceLength(str: string, from: number): number {
  for (let j = from; j < str.length; j++) {
    if (CSI_FINAL_BYTES.has(str.charCodeAt(j))) return j + 3 - from;
  }
  return 0;
}

/** Length of an OSC sequence found after its introducer; 0 when unterminated. */
function oscSequenceLength(str: string, from: number): number {
  for (let j = from; j < str.length; j++) {
    if (str.charCodeAt(j) === BEL_CODE) return j + 3 - from;
    if (str.charCodeAt(j) === ESC_CODE && str[j + 1] === "\\") return j + 4 - from;
  }
  return 0;
}

/** Bỏ toàn bộ escape/OSC/APC, giữ lại chữ nhìn thấy được. */
export function stripTerminalSequences(str: string): string {
  if (!str.includes(ESC)) return str;
  let result = "";
  let i = 0;
  while (i < str.length) {
    const len = ansiCodeLength(str, i);
    if (len > 0) {
      i += len;
      continue;
    }
    result += str[i];
    i++;
  }
  return result;
}

interface Osc8Link {
  params: string;
  url: string;
  terminator: typeof BEL | typeof ST;
}

function formatOsc8(link: Osc8Link): string {
  return `${OSC8_PREFIX}${link.params};${link.url}${link.terminator}`;
}

function formatOsc8Close(terminator: typeof BEL | typeof ST): string {
  return `${OSC8_PREFIX};${terminator}`;
}

/** Whether the code selects one of the basic/bright foreground SGR codes. */
function isBasicFgCode(code: number): boolean {
  return (code >= SGR_FG_BASIC_LO && code <= SGR_FG_BASIC_HI) || (code >= SGR_FG_BRIGHT_LO && code <= SGR_FG_BRIGHT_HI);
}

/** Whether the code selects one of the basic/bright background SGR codes. */
function isBasicBgCode(code: number): boolean {
  return (code >= SGR_BG_BASIC_LO && code <= SGR_BG_BASIC_HI) || (code >= SGR_BG_BRIGHT_LO && code <= SGR_BG_BRIGHT_HI);
}

/**
 * Theo dõi trạng thái SGR/hyperlink đang active của một chuỗi đã tô màu.
 *
 * Khi ngắt dòng, trạng thái màu phải được MỞ LẠI ở đầu dòng sau và ĐÓNG ở cuối
 * dòng trước. Bản cũ chỉ giữ "pendingAnsi" trong token, nên đoạn văn bản nhiều
 * dòng mất hoàn toàn màu ở dòng thứ 2 trở đi —ví dụ khối thinking in nghiêng chỉ
 * nghiêng đúng dòng đầu tiên. Tracker tách biệt từng thuộc tính (bold/underline/
 * hyperlink...) để đóng đúng cái cần đóng, không reset sạch cả khối.
 */
export class AnsiCodeTracker {
  private bold = false;
  private dim = false;
  private italic = false;
  private underline = false;
  private inverse = false;
  private strikethrough = false;
  private fg = "";
  private bg = "";
  /** Hyperlink OSC 8 đang mở (params, url, terminator) hoặc null. */
  private link: Osc8Link | null = null;

  /** Đọc một escape sequence và cập nhật trạng thái. */
  process(code: string): void {
    if (code.startsWith(OSC8_PREFIX)) {
      this.processOsc8(code);
      return;
    }
    if (!code.startsWith(SGR_OPEN) || !code.endsWith("m")) return;
    const params = code.slice(SGR_OPEN.length, -1);
    if (!SGR_PARAMS.test(params)) return;
    if (params === "" || params === "0") {
      this.reset();
      return;
    }
    this.applySgrParams(params.split(";"));
  }

  /** OSC 8: mở (có url) hoặc đóng (url rỗng). */
  private processOsc8(code: string): void {
    const terminator: typeof BEL | typeof ST = code.endsWith(BEL) ? BEL : ST;
    const body = code.slice(OSC8_PREFIX.length, terminator === BEL ? -1 : -ST.length);
    const sep = body.indexOf(";");
    if (sep === -1) return;
    const url = body.slice(sep + 1);
    this.link = url ? { params: body.slice(0, sep), url, terminator } : null;
  }

  private applySgrParams(parts: string[]): void {
    let i = 0;
    while (i < parts.length) {
      i = this.applySgrParam(parts, i);
    }
  }

  private applySgrParam(parts: string[], i: number): number {
    const ext = this.extendedColor(parts, i);
    if (ext) {
      if (ext.isFg) this.fg = ext.value;
      else this.bg = ext.value;
      return i + ext.step;
    }
    const codeRaw = parts[i];
    if (codeRaw !== undefined) this.applySimpleSgr(Number.parseInt(codeRaw, 10));
    return i + 1;
  }

  /** Màu mở rộng 38;5;n / 48;5;n hoặc 38;2;r;g;b / 48;2;r;g;b. */
  private extendedColor(
    parts: string[],
    i: number,
  ): { isFg: boolean; value: string; step: number } | null {
    const codeRaw = parts[i];
    if (codeRaw === undefined) return null;
    const code = Number.parseInt(codeRaw, 10);
    if (code !== SGR_FG_EXT && code !== SGR_BG_EXT) return null;
    const isFg = code === SGR_FG_EXT;
    if (parts[i + 1] === "5" && parts[i + 2] !== undefined) {
      return { isFg, value: `${parts[i]};${parts[i + 1]};${parts[i + 2]}`, step: 3 };
    }
    if (parts[i + 1] === "2" && parts[i + 4] !== undefined) {
      return {
        isFg,
        value: `${parts[i]};${parts[i + 1]};${parts[i + 2]};${parts[i + 3]};${parts[i + 4]}`,
        step: 5,
      };
    }
    return null;
  }

  private applySimpleSgr(code: number): void {
    const on = SGR_ON.get(code);
    if (on !== undefined) {
      this.setFlag(on, true);
      return;
    }
    const off = SGR_OFF.get(code);
    if (off !== undefined) {
      for (const flag of off) this.setFlag(flag, false);
      return;
    }
    this.applyColorCode(code);
  }

  private setFlag(flag: SgrFlag, value: boolean): void {
    if (flag === "bold") this.bold = value;
    else if (flag === "dim") this.dim = value;
    else if (flag === "italic") this.italic = value;
    else if (flag === "underline") this.underline = value;
    else if (flag === "inverse") this.inverse = value;
    else this.strikethrough = value;
  }

  private applyColorCode(code: number): void {
    if (code === SGR_FG_DEFAULT) {
      this.fg = "";
      return;
    }
    if (code === SGR_BG_DEFAULT) {
      this.bg = "";
      return;
    }
    if (isBasicFgCode(code)) {
      this.fg = String(code);
      return;
    }
    if (isBasicBgCode(code)) this.bg = String(code);
  }

  private reset(): void {
    this.bold = false;
    this.dim = false;
    this.italic = false;
    this.underline = false;
    this.inverse = false;
    this.strikethrough = false;
    this.fg = "";
    this.bg = "";
    // SGR reset không ảnh hưởng hyperlink OSC 8.
  }

  /** Escape cần ghi ở đầu dòng tiếp theo để khôi phục trạng thái. */
  activeCodes(): string {
    const codes = this.collectActiveCodes();
    let out = codes.length > 0 ? `${SGR_OPEN}${codes.join(";")}m` : "";
    if (this.link) out += formatOsc8(this.link);
    return out;
  }

  /** Collect the SGR codes for the currently active flags/colors. */
  private collectActiveCodes(): string[] {
    const codes: string[] = [];
    if (this.bold) codes.push("1");
    if (this.dim) codes.push("2");
    if (this.italic) codes.push("3");
    if (this.underline) codes.push("4");
    if (this.inverse) codes.push("7");
    if (this.strikethrough) codes.push("9");
    if (this.fg) codes.push(this.fg);
    if (this.bg) codes.push(this.bg);
    return codes;
  }

  /** Escape cần ghi ở CUỐI dòng để không loang sang padding. */
  lineEndReset(): string {
    let out = "";
    if (this.underline) out += `${SGR_OPEN}${SGR_UNDERLINE_OFF}m`;
    if (this.strikethrough) out += `${SGR_OPEN}${SGR_STRIKE_OFF}m`;
    if (this.link) out += formatOsc8Close(this.link.terminator);
    return out;
  }
}

/** Quét toàn bộ escape trong `text` và cho tracker xử lý. */
export function trackText(text: string, tracker: AnsiCodeTracker): void {
  let i = text.indexOf(ESC);
  while (i !== -1) {
    const len = ansiCodeLength(text, i);
    if (len > 0) {
      tracker.process(text.slice(i, i + len));
      i += len;
    } else {
      i++;
    }
    i = text.indexOf(ESC, i);
  }
}

/** Escape đóng hyperlink OSC 8 còn mở ở cuối `text` (nếu có). */
export function getActiveOsc8Close(text: string): string {
  const tracker = new AnsiCodeTracker();
  trackText(text, tracker);
  // Chỉ cần biết có link mở không; dùng lại lineEndReset.
  return tracker.lineEndReset().includes(OSC8_PREFIX) ? `${OSC8_PREFIX};${ST}` : "";
}

function isSgrCode(code: string): boolean {
  if (!code.startsWith(SGR_OPEN) || !code.endsWith("m")) return false;
  return SGR_PARAMS.test(code.slice(SGR_OPEN.length, -1));
}

/** Mã SGR cuối cùng trong `text` (đã validate), hoặc null nếu không có. */
function lastSgrCode(text: string): string | null {
  let last: string | null = null;
  let i = 0;
  while (i < text.length) {
    const len = ansiCodeLength(text, i);
    if (len === 0) {
      i++;
      continue;
    }
    const code = text.slice(i, i + len);
    if (isSgrCode(code)) last = code;
    i += len;
  }
  return last;
}

/**
 * ESC[0m nếu `text` đang có SGR mở chưa reset (tránh màu loá sang dòng/cột
 * tiếp theo). SGR cuối đã là reset (0 hoặc rỗng) thì không cần thêm gì.
 */
export function getActiveSgrClose(text: string): string {
  if (!text.includes(ESC)) return "";
  const last = lastSgrCode(text);
  if (last === null) return "";
  const codes = last.slice(SGR_OPEN.length, -1);
  return codes === "" || codes === "0" ? "" : `${SGR_OPEN}0m`;
}

function isAsciiChunk(chunk: string): boolean {
  for (let k = 0; k < chunk.length; k++) {
    const code = chunk.charCodeAt(k);
    if (code < SPACE_CODE || code > TILDE_CODE) return false;
  }
  return true;
}

function chunkSegments(chunk: string): string[] {
  if (isAsciiChunk(chunk)) return Array.from(chunk);
  return Array.from(graphemeSegmenter.segment(chunk), ({ segment }) => segment);
}

/** Vị trí kết thúc đoạn text (trước escape tiếp theo hợp lệ), hoặc cuối chuỗi. */
function findEscapedEnd(text: string, from: number): number {
  let end = text.indexOf(ESC, from);
  while (end !== -1 && ansiCodeLength(text, end) === 0) end = text.indexOf(ESC, end + 1);
  return end === -1 ? text.length : end;
}

/** Tách chuỗi thành các token, giữ mã màu đi kèm. */
export function splitIntoTokens(text: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let pendingAnsi = "";
  let currentKind: "space" | "word" | null = null;

  const flush = () => {
    if (!current) return;
    tokens.push(current);
    current = "";
    currentKind = null;
  };

  let i = 0;
  while (i < text.length) {
    const len = ansiCodeLength(text, i);
    if (len > 0) {
      pendingAnsi += text.slice(i, i + len);
      i += len;
      continue;
    }
    const end = findEscapedEnd(text, i + 1);
    for (const segment of chunkSegments(text.slice(i, end))) {
      const kind: "space" | "word" = segment === " " ? "space" : "word";
      if (current && currentKind !== kind) flush();
      if (pendingAnsi) {
        current += pendingAnsi;
        pendingAnsi = "";
      }
      currentKind = kind;
      current += segment;
    }
    i = end;
  }
  if (pendingAnsi) current += pendingAnsi;
  if (current) tokens.push(current);
  return tokens;
}

export function isWhitespaceToken(token: string): boolean {
  let i = 0;
  while (i < token.length) {
    const code = token.charCodeAt(i);
    if (code === ESC_CODE) {
      const len = ansiCodeLength(token, i);
      if (len === 0) return false;
      i += len;
      continue;
    }
    if (code === SPACE_CODE || (code >= TAB_CODE && code <= CR_CODE)) {
      i++;
      continue;
    }
    return false;
  }
  return true;
}

/** Giữ lại chỉ các escape sequence, bỏ toàn bộ ký tự hiển thị. */
export function stripToEscapes(text: string): string {
  let out = "";
  let i = text.indexOf(ESC);
  while (i !== -1) {
    const len = ansiCodeLength(text, i);
    if (len > 0) {
      out += text.slice(i, i + len);
      i += len;
    } else {
      i++;
    }
    i = text.indexOf(ESC, i);
  }
  return out;
}
