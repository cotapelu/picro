// TextInput - ô nhập một dòng kiểu pi-tui Input
// Bắt chước nguyên tắc pi-tui components/input.ts:
//   - Giá trị + vị trí con trỏ, hiển thị con trỏ giả khi được focus
//   - Cửa sổ cuộn ngang: giữ con trỏ trong khung, căn nửa khung
//   - Con trỏ dịch theo grapheme (xử lý emoji/kết hợp)
//   - Hỗ trợ placeholder khi rỗng
//   - Dùng danh tính phím (inkKeyId + KeybindingsManager) thay vì so byte thô
// Port sang Ink TSX, khong copy code truc iep.

import React, { useCallback, useRef, useState } from "react";

const DEFAULT_WIDTH = 80;
const MIN_PRINTABLE_CHAR_CODE = 32;
import { Box, Text, useInput, type Key } from "ink";
import { splitInputTokens, controlCharToKey } from "../core/input-chunk.js";
import { theme, fg } from "../theme/index.js";
import { KillRing } from "../../../ui-shared/fuzzy/KillRing.js";
import { UndoStack } from "../../../ui-shared/fuzzy/UndoStack.js";
import { findWordBackward, findWordForward } from "../../../ui-shared/fuzzy/WordNavigation.js";
import { decodePrintableKey } from "../core/Keys.js";
import { inkKeyId } from "../core/InkKeys.js";
import { getKeybindings } from "../core/Keybindings.js";
import { parsePastePayload } from "../../../ui-shared/editor/parsePastePayload.js";
import { removeGrapheme, toGraphemes } from "../../../ui-shared/editor/removeGrapheme.js";
export { removeGrapheme } from "../../../ui-shared/editor/removeGrapheme.js";

export interface TextInputProps {
  value?: string;
  placeholder?: string;
  prompt?: string;
  onSubmit?: (value: string) => void;
  onChange?: (value: string) => void;
  onEscape?: () => void;
  disabled?: boolean;
  /** Cho phép lớp ngoài can thiệp phím điều hướng (vd cuộn transcript). */
  onKey?: (data: string, isUp: boolean, isDown: boolean) => void;
  /** Nhấn Tab. */
  onTab?: () => void;
  /** Ctrl+R. */
  onCtrlR?: () => void;
  /** Ctrl+S. */
  onCtrlS?: () => void;
  /** Ctrl+P. */
  onCtrlP?: () => void;
  /** Ctrl+N. */
  onCtrlN?: () => void;
  /**
   * TextInput CÓ tự xử lý bàn phím không. Mặc định false = passive (chỉ hiển
   * thị; cha tự xử lý phím — vd LoginPanel, ThinkingSelector). Chỉ các màn
   * ỦY QUYỀN toàn bộ bàn phím cho TextInput (ModelSelector, SessionSelector,
   * ExtensionInput) mặc true.
   *
   * Lưu ý: KHÔNG dùng useFocus làm gate — focus manager của ink không cấp
   * focus đáng tin cẽ cho overlay mount sau (regression thực tế: mọi phím
   * trong overlay selector bị early-return, người dùng không gõ/điều hướng
   * được). App đảm b bảo chỉ một ô nhập tương tác Mount tại một thời điểm.
   */
  interactive?: boolean;
  /** Chiều rộng khung nhìn (chỉ để tương thích API). */
  width?: number;
}

export const TextInput: React.FC<TextInputProps> = ({
  value = "",
  placeholder = "",
  prompt = "> ",
  onSubmit,
  onChange,
  onEscape,
  disabled = false,
  onKey,
  onTab,
  onCtrlR,
  onCtrlS,
  onCtrlP,
  onCtrlN,
  interactive = false,
  width,
}) => {
  const [text, setText] = useState(value);
  const [cursor, setCursor] = useState(text.length);
  const viewportWidth = width ?? DEFAULT_WIDTH;
  const ref = useRef({ text, cursor });
  const killRing = useRef(new KillRing());
  const undoStack = useRef(new UndoStack<{ value: string; cursor: number }>());
  const lastAction = useRef<"kill" | "yank" | "type-word" | null>(null);

  /** Chèn văn bản tại con trỏ (một lượt undo cho cả đoạn). */
  const insertAtCursor = (payload: string): void => {
    if (!payload) return;
    undoStack.current.push({ value: ref.current.text, cursor: ref.current.cursor });
    const before = ref.current.text.slice(0, ref.current.cursor);
    const after = ref.current.text.slice(ref.current.cursor);
    apply(before + payload + after, ref.current.cursor + payload.length);
  };

  // Không còn useEffect đồng bộ props → state (anti-pattern của React docs:
  // "don't sync props to state"). Pattern CHUẨN: tracker giá trị trước đó,
  // điều chỉnh TRONG LÚC RENDER — React re-render ngay trước khi commit, không
  // thừa nhịp, không lệch. Cha vẫn là nguồn sự thật khi `value` đổi.
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    ref.current = { text: value, cursor: Math.min(value.length, cursor) };
    setText(value);
    setCursor(ref.current.cursor);
  }

  const apply = useCallback((nextText: string, nextCursor: number) => {
    ref.current = { text: nextText, cursor: nextCursor };
    setText(nextText);
    setCursor(nextCursor);
    // Thông báo NGAY tại mutation point (không qua useEffect — tránh nhịp render
    // thừa và báo giá trị cũ).
    setPrevValue(nextText);
    onChange?.(nextText);
  }, []);

  // Bracketed paste: nội dung dán được bọc [200~...[201~ và bắt đầu bằng
  // ESC, nên mọi kiểm tra "ký tự in được" đều từ chối nó — phải xử lý TRƯỚC.
  const pasteBuffer = useRef("");
  const pasteActive = useRef(false);

  const kb = getKeybindings();

  // Toàn bộ logic xử lý một "phím đơn" (hoặc một chunk ESC sequence).
  // Tách ra để chunk nhiều ký tự (IME, gõ nhanh) tái sử dụng nhánh xử lý phím.
  const handleInput = (input: string, key: Key) => {
    // Dịch sự kiện Ink thành DANH TÍNH phím (giống Keys.ts), rồi mới so khớp.
    // Ink không giao byte thô: Ctrl+C -> ("c", key.ctrl), Esc -> ("", key.escape).
    const keyId = inkKeyId(input, key);

    // keyId là undefined khi Ink không thể dịch thành danh tính phím
    // (ví dụ ký tự in được thuần không có modifier). Xử lý ngay ở đây.
    if (keyId === undefined) {
      const printable = decodePrintableKey(input) ??
        (input.length >= 1 && !key.ctrl && !key.meta && input.charCodeAt(0) >= MIN_PRINTABLE_CHAR_CODE ? input : undefined);
      if (printable !== undefined) insertAtCursor(printable);
      return;
    }

    const pasteResult = handleBracketedPaste(input);
    if (pasteResult.handled) return;

    if (handleSubmitKey(keyId)) return;
    if (handleEscapeKey(keyId)) return;
    if (handleTabAndCtrlKeys(keyId, input, key)) return;
    if (handleNavigationKey(keyId, key, input)) return;
    if (handleDeleteKeys(keyId)) return;
    if (handleKillRingKeys(keyId)) return;
    if (handleUndoKey(keyId)) return;
    if (handleCursorMovement(keyId)) return;

    // --- Ký tự in được (có modifier nhưng không khớp keybinding) ---
    // keyId có thể là ký tự đơn (vd 'g') khi Ink map được, hoặc undefined khi không map được.
    // decodePrintableKey chỉ xử lý CSI-u sequences, nên cần fallback cho keyId là ký tự thường.
    let printable = decodePrintableKey(input);
    if (printable === undefined && keyId !== undefined && keyId.length === 1 && keyId.charCodeAt(0) >= MIN_PRINTABLE_CHAR_CODE) {
      printable = keyId;
    }
    if (printable !== undefined) {
      insertAtCursor(printable);
      return;
    }
  };

function handleDeleteKeys(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.deleteCharBackward") || keyId === "shift+backspace") {
    undoStack.current.push({ value: ref.current.text, cursor: ref.current.cursor });
    const next = removeGrapheme(ref.current.text, ref.current.cursor, "backward");
    apply(next.text, next.cursor);
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.deleteCharForward") || keyId === "shift+delete") {
    undoStack.current.push({ value: ref.current.text, cursor: ref.current.cursor });
    const next = removeGrapheme(ref.current.text, ref.current.cursor, "forward");
    apply(next.text, next.cursor);
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.deleteWordBackward") || keyId === "ctrl+w" || keyId === "alt+backspace") {
    const target = findWordBackward(ref.current.text, ref.current.cursor);
    killRing.current.push(ref.current.text.slice(target, ref.current.cursor), {
      prepend: true,
      accumulate: lastAction.current === "kill",
    });
    lastAction.current = "kill";
    apply(ref.current.text.slice(0, target) + ref.current.text.slice(ref.current.cursor), target);
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.deleteToLineStart") || keyId === "ctrl+u") {
    undoStack.current.push({ value: ref.current.text, cursor: ref.current.cursor });
    if (ref.current.cursor > 0) {
      killRing.current.push(ref.current.text.slice(0, ref.current.cursor), {
        prepend: true,
        accumulate: lastAction.current === "kill",
      });
      lastAction.current = "kill";
      apply(ref.current.text.slice(ref.current.cursor), 0);
    }
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.deleteToLineEnd") || keyId === "ctrl+k") {
    undoStack.current.push({ value: ref.current.text, cursor: ref.current.cursor });
    if (ref.current.cursor < ref.current.text.length) {
      killRing.current.push(ref.current.text.slice(ref.current.cursor), {
        prepend: false,
        accumulate: lastAction.current === "kill",
      });
      lastAction.current = "kill";
      apply(ref.current.text.slice(0, ref.current.cursor), ref.current.cursor);
    }
    return true;
  }
  return false;
}

function handleBracketedPaste(input: string): { handled: boolean; payload?: string } {
  if (pasteActive.current || input.includes("\x1b[200~")) {
    if (!pasteActive.current) {
      const start = input.indexOf("\x1b[200~");
      const before = input.slice(0, start);
      pasteActive.current = true;
      pasteBuffer.current = input.slice(start + "\x1b[200~".length);
      if (before.length > 0) insertAtCursor(before);
    } else {
      pasteBuffer.current += input;
    }
    const end = pasteBuffer.current.indexOf("\x1b[201~");
    if (end !== -1) {
      const payload = parsePastePayload(pasteBuffer.current) ?? pasteBuffer.current.slice(0, end);
      pasteBuffer.current = "";
      pasteActive.current = false;
      if (payload) insertAtCursor(payload);
    }
    return { handled: true };
  }
  return { handled: false };
}

function handleKillRingKeys(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.yank") || keyId === "ctrl+y") {
    const text = killRing.current.peek();
    if (text) {
      insertAtCursor(text);
      lastAction.current = "yank";
    }
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.yankPop") || keyId === "alt+y") {
    if (lastAction.current === "yank" && killRing.current.length > 1) {
      const prev = killRing.current.peek() ?? "";
      const stripped =
        ref.current.text.slice(0, ref.current.cursor - prev.length) + ref.current.text.slice(ref.current.cursor);
      killRing.current.rotate();
      const next = killRing.current.peek() ?? "";
      apply(stripped.slice(0, ref.current.cursor - prev.length) + next + stripped.slice(ref.current.cursor - prev.length), ref.current.cursor - prev.length + next.length);
    }
    return true;
  }
  return false;
}

function handleUndoKey(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.undo") || keyId === "ctrl+-") {
    const snapshot = undoStack.current.pop();
    if (snapshot) {
      apply(snapshot.value, snapshot.cursor);
    }
    return true;
  }
  return false;
}

function handleSubmitKey(keyId: string): boolean {
  if (keyId === "enter") {
    onSubmit?.(ref.current.text);
    apply("", 0);
    return true;
  }
  return false;
}

function handleEscapeKey(keyId: string): boolean {
  if (keyId === "escape") {
    onEscape?.();
    return true;
  }
  return false;
}

function handleTabAndCtrlKeys(keyId: string, input: string, key: Key): boolean {
  if (keyId === "tab") {
    onTab?.();
    return true;
  }
  if (key.ctrl && input === "r") {
    onCtrlR?.();
    return true;
  }
  if (key.ctrl && input === "s") {
    onCtrlS?.();
    return true;
  }
  if (key.ctrl && input === "p") {
    onCtrlP?.();
    return true;
  }
  if (key.ctrl && input === "n") {
    onCtrlN?.();
    return true;
  }
  return false;
}

function handleNavigationKey(keyId: string, key: Key, input: string): boolean {
  if (key.upArrow || key.downArrow) {
    onKey?.(input, key.upArrow === true, key.downArrow === true);
    return true;
  }
  return false;
}

function handleCursorMovement(keyId: string): boolean {
  if (handleCursorLeft(keyId)) return true;
  if (handleCursorRight(keyId)) return true;
  if (handleCursorWordLeft(keyId)) return true;
  if (handleCursorWordRight(keyId)) return true;
  if (handleCursorLineStart(keyId)) return true;
  if (handleCursorLineEnd(keyId)) return true;
  return false;
}

function handleCursorLeft(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.cursorLeft") || keyId === "ctrl+b") {
    const g = toGraphemes(ref.current.text.slice(0, ref.current.cursor));
    const len = g.at(-1)?.length ?? 1;
    setCursor(Math.max(0, ref.current.cursor - len));
    return true;
  }
  return false;
}

function handleCursorRight(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.cursorRight") || keyId === "ctrl+f") {
    const g = toGraphemes(ref.current.text.slice(ref.current.cursor));
    const len = g[0]?.length ?? 1;
    setCursor(Math.min(ref.current.text.length, ref.current.cursor + len));
    return true;
  }
  return false;
}

function handleCursorWordLeft(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.cursorWordLeft") || keyId === "alt+left" || keyId === "ctrl+left" || keyId === "alt+b") {
    setCursor(findWordBackward(ref.current.text, ref.current.cursor));
    return true;
  }
  return false;
}

function handleCursorWordRight(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.cursorWordRight") || keyId === "alt+right" || keyId === "ctrl+right" || keyId === "alt+f") {
    setCursor(findWordForward(ref.current.text, ref.current.cursor));
    return true;
  }
  return false;
}

function handleCursorLineStart(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.cursorLineStart") || keyId === "home" || keyId === "ctrl+a") {
    setCursor(0);
    return true;
  }
  return false;
}

function handleCursorLineEnd(keyId: string): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.cursorLineEnd") || keyId === "end" || keyId === "ctrl+e") {
    setCursor(ref.current.text.length);
    return true;
  }
  return false;
}

  // Chỉ xử lý phím khi cha ủy quyền (interactive) — App bảo đản chỉ một ô
  // nhập tương tác mount tại một thời điểm (overlay XOR editor).
  useInput((input, key) => {
    if (!interactive || disabled) return;

    // Ink giao NGUYÊN chunk thô cho useInput: gõ nhanh / IME (Unikey Telex)
    // có thể nhét nhiều code unit trong một chunk (vd "ệ" = e + ◌̣ + ◌̂).
    // Tách thành từng token và xử lý riêng — không tách thì chữ biến mất
    // (bug ô nhập liệu: gõ không hiện, không lọc được danh sách).
    if (input.length > 1 && !input.includes("\x1b") && !(key && (key.ctrl || key.meta))) {
      for (const token of splitInputTokens(input)) {
        if (token.kind === "text") {
          insertAtCursor(token.text);
        } else if (token.kind === "control") {
          const syn = controlCharToKey(token.ch);
          handleInput(syn.input, syn.key as Key);
        }
      }
      return;
    }
    handleInput(input, key);
  });

  return renderTextInput(text, cursor, prompt, placeholder, viewportWidth, theme);
};

function renderTextInput(
  text: string,
  cursor: number,
  prompt: string,
  placeholder: string,
  viewportWidth: number,
  theme: typeof import("../theme/index.js").theme,
): React.ReactElement {
  const AVAILABLE = Math.max(1, viewportWidth - prompt.length);
  const total = text.length;
  let visibleText = text;
  let start: number;
  let cursorCol = cursor;

  if (total > AVAILABLE) {
    const scrollWidth = cursor === total ? AVAILABLE - 1 : AVAILABLE;
    const half = Math.floor(scrollWidth / 2);
    if (cursor < half) {
      start = 0;
    } else if (cursor > total - half) {
      start = Math.max(0, total - scrollWidth);
    } else {
      start = Math.max(0, cursor - half);
    }
    visibleText = text.slice(start, start + scrollWidth);
    cursorCol = cursor - start;
  }

  const g = toGraphemes(visibleText.slice(cursorCol));
  const atCursor = g[0] ?? " ";
  const rest = visibleText.slice(cursorCol + atCursor.length);
  const before = visibleText.slice(0, cursorCol);

  // Khi cursor ở cuối text, atCursor là space → inverse space khó thấy.
  // Dùng block cursor "█" để rõ ràng hơn.
  const displayCursor = cursorCol >= visibleText.length ? "█" : atCursor;

  return (
    <Box flexDirection="row">
      <Text>{prompt}</Text>
      {text.length === 0 && placeholder ? (
        <Text>{fg("dim", placeholder)}</Text>
      ) : (
        <Text>{`${before}${theme.inverse(displayCursor)}${rest}`}</Text>
      )}
    </Box>
  );
}
