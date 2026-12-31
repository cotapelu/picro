// StdinBuffer - đệm đầu vào và tách chuỗi escape hoàn chỉnh

// Bắt chước nguyên tắc pi-tui stdin-buffer.ts:
//   - Gom dữ liệu stdin đến theo từng mảnh thành sequence hoàn chỉnh
//   - Nhận diện CSI/OSC/DCS/APC, chuỗi chuột SGR, bracketed paste
//   - Timeout cho ESC đơn và sequence dở dang
// Port sang TSX riêng, khong copy code truc iep.
/* eslint-disable complexity */

import { EventEmitter } from "node:events";

const ESC = "\x1b";
const DEFAULT_SEQUENCE_TIMEOUT_MS = 50;
const DEFAULT_ESCAPE_TIMEOUT_MS = 10;
const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";

const TERMINAL_REPLY_HEADER_PATTERN =
// eslint-disable-next-line no-control-regex
  /^\x1b(?:\](?:1[01];|4;\d{1,3};|7501;\?)|P>\||_G(?:[a-z]=\d+,)*[a-z]=\d+;)/;

function isControlString(data: string): boolean {
  return data.startsWith(`${ESC}]`) || data.startsWith(`${ESC}P`) || data.startsWith(`${ESC}_`);
}

/**
 * Convert 8-bit C1 controls (U+0080-U+009F) to their 7-bit ESC equivalents,
 * so a terminal speaking 8-bit CSI (0x9B) is understood as "\x1b[".
 */
/** Điểm bắt đầu/dừng của dải C1 control (0x80-0x9F). */
const C1_START = 0x80;
const C1_END = 0x9f;
/** Khoảng cách từ C1 về ESC tương ứng (0x40). */
const C1_TO_ESC_OFFSET = 0x40;
/** Độ dài đầy đủ của CSI mouse X10 (ESC [ M + 3 byte). */
const X10_MOUSE_SEQUENCE_LEN = 6;
/** Byte cuối hợp lệ của một CSI sequence (0x40..0x7E). */
const CSI_FINAL_BYTE_MIN = 0x40;
const CSI_FINAL_BYTE_MAX = 0x7e;
/** Bit lock mask trong Kitty modifier (caps lock / num lock). */
const KITTY_CAPS_LOCK_BIT = 64;
const KITTY_NUM_LOCK_BIT = 128;
/** Ký tự in được nhỏ nhất trong ASCII. */
const PRINTABLE_ASCII_MIN = 32;

function c1ToEscapes(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    out += cp >= C1_START && cp <= C1_END ? ESC + String.fromCharCode(cp - C1_TO_ESC_OFFSET) : ch;
  }
  return out;
}

function isCompleteSequence(data: string): "complete" | "incomplete" | "not-escape" {
  if (!data.startsWith(ESC)) return "not-escape";
  if (data.length === 1) return "incomplete";
  const after = data.slice(1);

  if (after.startsWith("[")) {
    // ESC [ M + 3 byte toạ độ = 6 ký tự.
    if (after.startsWith("[M")) return data.length >= X10_MOUSE_SEQUENCE_LEN ? "complete" : "incomplete";
    return isCompleteCsi(data);
  }
  if (after.startsWith("]")) return isCompleteOsc(data);
  if (after.startsWith("P")) return data.endsWith(`${ESC}\\`) ? "complete" : "incomplete";
  if (after.startsWith("_")) return data.endsWith(`${ESC}\\`) ? "complete" : "incomplete";
  if (after.startsWith("O")) return after.length >= 2 ? "complete" : "incomplete";
  if (after.length === 1) return "complete";
  return "complete";
}

function isCompleteCsi(data: string): "complete" | "incomplete" {
  if (!data.startsWith(`${ESC}[`)) return "complete";
  if (data.length < 3) return "incomplete";
  const payload = data.slice(2);
  const last = payload[payload.length - 1];
  const lastCode = last.charCodeAt(0);
  if (lastCode >= CSI_FINAL_BYTE_MIN && lastCode <= CSI_FINAL_BYTE_MAX) {
    if (payload.startsWith("<")) {
      if (/^<\d+;\d+;\d+[Mm]$/.test(payload)) return "complete";
      if (last === "M" || last === "m") {
        const parts = payload.slice(1, -1).split(";");
        if (parts.length === 3 && parts.every((p) => /^\d+$/.test(p))) return "complete";
      }
      return "incomplete";
    }
    return "complete";
  }
  return "incomplete";
}

function isCompleteOsc(data: string): "complete" | "incomplete" {
  if (!data.startsWith(`${ESC}]`)) return "complete";
  return data.endsWith(`${ESC}\\`) || data.endsWith("\x07") ? "complete" : "incomplete";
}

function parseUnmodifiedKittyPrintable(sequence: string): number | undefined {
  // Group 4 là modifier (1-indexed). Thiếu nó khiến mọi CSI-u có modifier — kể cả
  // Shift+<letter> mà terminal báo đầy đủ — không khớp, nên ký tự in được bị nuốt
  // và sau đó lại được chèn một lần nữa bởi nhánh "printable char" (double input).
// eslint-disable-next-line no-control-regex
  const match = /^\x1b\[(\d+)(?::(\d*))?(?::(\d+))?(?:;(\d+))?(?::(\d+))?u$/.exec(sequence);
  if (!match) return undefined;
  const modifier = match[4] === undefined ? 1 : Number.parseInt(match[4], 10);
  // Chỉ chấp nhận "unmodified": modifier 1 (không phím bổ trợ) hoặc lock mask 65/129.
  // Kitty báo caps/num lock trong bit 64/128.
  if (!Number.isFinite(modifier) || (modifier - 1) & ~(KITTY_CAPS_LOCK_BIT + KITTY_NUM_LOCK_BIT)) return undefined;
  const cp = Number.parseInt(match[1], 10);
  return cp >= PRINTABLE_ASCII_MIN ? cp : undefined;
}

function extractCompleteSequences(buffer: string): { sequences: string[]; remainder: string } {
  const sequences: string[] = [];
  let pos = 0;

  while (pos < buffer.length) {
    const remaining = buffer.slice(pos);
    if (remaining.startsWith(ESC)) {
      const consumed = consumeEscapedSequence(remaining);
      // Chuỗi chưa hoàn chỉnh: giữ lại làm remainder cho lần đọc sau.
      if (consumed === null) return { sequences, remainder: remaining };
      if (consumed.sequence !== null) sequences.push(consumed.sequence);
      pos += consumed.consumed;
    } else {
      // Consume one whole code point. Indexing by UTF-16 code unit split every
      // astral character (emoji, rare CJK) into two lone surrogates, which then
      // rendered as replacement characters.
      const codePoint = remaining.codePointAt(0);
      if (codePoint === undefined) {
        sequences.push(remaining[0]);
        pos += 1;
        continue;
      }
      const char = String.fromCodePoint(codePoint);
      sequences.push(char);
      pos += char.length;
    }
  }
  return { sequences, remainder: "" };
}

/**
 * Xử lý chuỗi bắt đầu bằng ESC.
 * Trả {sequence, consumed} nếu đã hoàn chỉnh; sequence = null khi phần này
 * được tiêu thụ nhưng không phát ra event (nhánh terminal-reply).
 * Trả null khi chuỗi chưa hoàn chỉnh (cần giữ lại để chờ thêm input).
 */
function consumeEscapedSequence(remaining: string): {
  sequence: string | null;
  consumed: number;
} | null {
  const terminalReply =
    isControlString(remaining) &&
    TERMINAL_REPLY_HEADER_PATTERN.test(remaining);
  let seqEnd = 1;
  while (seqEnd <= remaining.length) {
    if (terminalReply && seqEnd > 2) {
      const char = remaining[seqEnd - 1];
      if (char === "\x18" || char === "\x1a") {
        return { sequence: null, consumed: seqEnd };
      }
      if (char === ESC && seqEnd < remaining.length && remaining[seqEnd] !== "\\") {
        return { sequence: null, consumed: seqEnd - 1 };
      }
    }
    const candidate = remaining.slice(0, seqEnd);
    if (isCompleteSequence(candidate) === "complete") {
      if (candidate === "\x1b\x1b") {
        const nextChar = remaining[seqEnd];
        if (
          nextChar === "[" ||
          nextChar === "]" ||
          nextChar === "O" ||
          nextChar === "P" ||
          nextChar === "_"
        ) {
          return { sequence: ESC, consumed: 1 };
        }
      }
      return { sequence: candidate, consumed: seqEnd };
    }
    seqEnd++;
  }
  return null;
}

export interface StdinBufferEvents {
  data: [string];
  paste: [string];
}

export class StdinBuffer extends EventEmitter {
  private buffer = "";
  private timeout: ReturnType<typeof setTimeout> | null = null;
  private readonly timeoutMs: number;
  private readonly escapeTimeoutMs: number;
  private pasteMode = false;
  private pasteBuffer = "";
  private pendingKittyPrintable: number | undefined;
  /**
   * Streaming UTF-8 decoder. Keeps incomplete multi-byte sequences until the
   * rest of the bytes arrive, so a character split across stdin chunks is
   * reconstructed instead of being mangled.
   */
  private decoder = new TextDecoder("utf-8", { fatal: false });

  constructor(options: { timeout?: number; escapeTimeout?: number } = {}) {
    super();
    this.timeoutMs = options.timeout ?? DEFAULT_SEQUENCE_TIMEOUT_MS;
    this.escapeTimeoutMs = options.escapeTimeout ?? DEFAULT_ESCAPE_TIMEOUT_MS;
  }

  process(data: string | Buffer): void {
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
    let str: string;
    // True only when the caller handed us nothing at all (an empty chunk), not
    // when decoding a partial multi-byte sequence produced nothing yet.
    const inputWasEmpty = (typeof data === "string" ? data : data).length === 0;
    if (Buffer.isBuffer(data)) {
      // Any single byte >= 0x80 used to become ESC + (byte - 128), which
      // corrupted every non-ASCII character whose bytes arrive in separate
      // chunks: the lead byte became one bogus escape and the continuation
      // byte another ("é" -> "\x1bC\x1b)"). Decoding incrementally keeps the
      // partial sequence pending until the rest of the character shows up.
      str = c1ToEscapes(this.decoder.decode(data, { stream: true }));
    } else {
      str = c1ToEscapes(data);
    }
    if (inputWasEmpty && this.buffer.length === 0) {
      this.emit("data", "");
      return;
    }
    this.buffer += str;

    if (this.pasteMode) {
      this.pasteBuffer += this.buffer;
      this.buffer = "";
      const end = this.pasteBuffer.indexOf(BRACKETED_PASTE_END);
      if (end !== -1) {
        const content = this.pasteBuffer.slice(0, end);
        const rest = this.pasteBuffer.slice(end + BRACKETED_PASTE_END.length);
        this.pasteMode = false;
        this.pasteBuffer = "";
        this.pendingKittyPrintable = undefined;
        this.emit("paste", content);
        if (rest.length > 0) this.process(rest);
      }
      return;
    }

    const start = this.buffer.indexOf(BRACKETED_PASTE_START);
    if (start !== -1) {
      if (start > 0) {
        const before = this.buffer.slice(0, start);
        for (const seq of extractCompleteSequences(before).sequences) this.emitData(seq);
      }
      this.pendingKittyPrintable = undefined;
      this.buffer = this.buffer.slice(start + BRACKETED_PASTE_START.length);
      this.pasteMode = true;
      this.pasteBuffer = this.buffer;
      this.buffer = "";
      const end = this.pasteBuffer.indexOf(BRACKETED_PASTE_END);
      if (end !== -1) {
        const content = this.pasteBuffer.slice(0, end);
        const rest = this.pasteBuffer.slice(end + BRACKETED_PASTE_END.length);
        this.pasteMode = false;
        this.pasteBuffer = "";
        this.pendingKittyPrintable = undefined;
        this.emit("paste", content);
        if (rest.length > 0) this.process(rest);
      }
      return;
    }

    const result = extractCompleteSequences(this.buffer);
    this.buffer = result.remainder;
    for (const seq of result.sequences) this.emitData(seq);

    if (this.buffer.length > 0) {
      if (TERMINAL_REPLY_HEADER_PATTERN.test(this.buffer)) return;
      const wait = this.buffer === ESC ? this.escapeTimeoutMs : this.timeoutMs;
      this.timeout = setTimeout(() => {
        const flushed = this.flush();
        for (const seq of flushed) {
          if (seq.length > 2 && isControlString(seq)) {
            this.emitData(seq.slice(0, 2));
            this.process(seq.slice(2));
          } else {
            this.emitData(seq);
          }
        }
      }, wait);
    }
  }

  private emitData(sequence: string): void {
    const raw = sequence.length === 1 ? sequence.codePointAt(0) : undefined;
    if (raw !== undefined && raw === this.pendingKittyPrintable) {
      this.pendingKittyPrintable = undefined;
      return;
    }
    this.pendingKittyPrintable = parseUnmodifiedKittyPrintable(sequence);
    this.emit("data", sequence);
  }

  flush(): string[] {
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
    if (this.buffer.length === 0) return [];
    const sequences = [this.buffer];
    this.buffer = "";
    this.pendingKittyPrintable = undefined;
    return sequences;
  }

  clear(): void {
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
    this.buffer = "";
    this.pasteMode = false;
    this.pasteBuffer = "";
    this.pendingKittyPrintable = undefined;
    // Drop any half-decoded multi-byte sequence pending from an earlier chunk.
    this.decoder = new TextDecoder("utf-8", { fatal: false });
  }

  getBuffer(): string {
    return this.buffer;
  }

  destroy(): void {
    this.clear();
  }
}
