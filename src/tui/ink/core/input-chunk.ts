/**
 * stdin chunk normalization — theo ý tưởng StdinBuffer của pi-mono
 * (stdin được chuẩn hóa thành từng code point / sequence hoàn chỉnh trước khi
 * dispatch tới component).
 *
 * Ink KHÔNG tự tách chunk: khi terminal (hoặc IME như Unikey/Telex, gõ nhanh,
 * dán không qua bracketed-paste) gom nhiều ký tự vào một `data` event, ink
 * giao nguyên chunk đó cho `useInput`. Handler nào test `length === 1` hoặc
 * `charCodeAt(0) >= 32` sẽ nuốt câm cả chunk (vd: "ế" dạng e + ́ + ̂ là 3
 * code units → biến mất), hoặc tệ hơn, chèn cả ký tự điều khiển vào văn bản.
 *
 * Module này tách một chunk thô thành các token xử lý được:
 *   - text    : chuỗi in được liền mạch (gõ nhanh, ký tự Việt, emoji, ...)
 *   - control : một code unit điều khiển đơn lẻ (backspace, Enter, Ctrl+x, ...)
 *   - escape  : phần còn lại của chunk bắt đầu bằng ESC (chuỗi escape nguyên khối)
 */

export type InputToken =
  | { kind: 'text'; text: string }
  | { kind: 'control'; ch: string }
  | { kind: 'escape'; data: string };

const CONTROL_CP_LOW = 0x20;
const CONTROL_CP_DEL = 0x7f;
const C1_CONTROL_LOW = 0x80;
const C1_CONTROL_HIGH = 0x9f;
const UNICODE_BMP_MAX = 0xffff;
const CTRL_LETTER_MAX = 26;
const CTRL_BASE_OFFSET = 96;

const isControlCodePoint = (cp: number): boolean =>
  cp < CONTROL_CP_LOW || cp === CONTROL_CP_DEL || (cp >= C1_CONTROL_LOW && cp <= C1_CONTROL_HIGH);

/** Tách chunk thô thành chuỗi token (giữ nguyên thứ tự). */
export function splitInputTokens(input: string): InputToken[] {
  const tokens: InputToken[] = [];
  let text = '';
  let i = 0;
  const flush = (): void => {
    if (text.length > 0) {
      tokens.push({ kind: 'text', text });
      text = '';
    }
  };
  while (i < input.length) {
    const ch = input[i];
    if (ch === undefined) break;
    if (ch === '\x1b') {
      // Escape bắt đầu một sequence; phần còn lại thuộc về sequence đó.
      flush();
      tokens.push({ kind: 'escape', data: input.slice(i) });
      return tokens;
    }
    const cp = input.codePointAt(i);
    if (cp === undefined) break;
    const width = cp > UNICODE_BMP_MAX ? 2 : 1;
    if (isControlCodePoint(cp)) {
      flush();
      tokens.push({ kind: 'control', ch: String.fromCodePoint(cp) });
      i += width;
      continue;
    }
    text += String.fromCodePoint(cp);
    i += width;
  }
  flush();
  return tokens;
}

/** true nếu toàn bộ chunk đều là ký tự in được (không control char nào). */
export function isPrintableText(input: string): boolean {
  if (input.length === 0) return false;
  for (const ch of input) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) return false;
    if (isControlCodePoint(cp)) return false;
  }
  return true;
}

export interface SyntheticKeyEvent {
  input: string;
  key: { backspace?: boolean; return?: boolean; tab?: boolean; ctrl?: boolean };
}

/**
 * Dịch một control char thành sự kiện phím tương ứng, để callers tái sử dụng
 * nhánh xử lý phím đơn lẻ hiện có thay vì nhân đôi logic.
 * - 0x7f / 0x08          → backspace
 * - \r / \n              → return (submit)
 * - \t                   → tab
 * - 0x01..0x1a           → ctrl+<letter> (Ctrl+A..Ctrl+Z)
 * - còn lại (C1 ...)     → key rỗng, input nguyên bản (sẽ không khớp nhánh nào)
 */
export function controlCharToKey(ch: string): SyntheticKeyEvent {
  switch (ch) {
    case '\x7f':
    case '\x08':
      return { input: ch, key: { backspace: true } };
    case '\r':
    case '\n':
      return { input: ch, key: { return: true } };
    case '\t':
      return { input: ch, key: { tab: true } };
    default: {
      const code = ch.codePointAt(0);
      if (code === undefined || code < 1 || code > CTRL_LETTER_MAX) {
        return { input: ch, key: {} };
      }
      return { input: String.fromCharCode(code + CTRL_BASE_OFFSET), key: { ctrl: true } };
    }
  }
}
