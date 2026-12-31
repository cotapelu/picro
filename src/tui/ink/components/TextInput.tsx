// TextInput - ô nhập một dòng kiểu pi-tui Input
// Bắt chước nguyên tắc pi-tui components/input.ts:
//   - Giá trị + vị trí con trỏ, hiển thị con trỏ giả khi được focus
//   - Cửa sổ cuộn ngang: giữ con trỏ trong khung, căn nửa khung
//   - Con trỏ dịch theo grapheme (xử lý emoji/kết hợp)
//   - Hỗ trợ placeholder khi rỗng
//   - Dùng danh tính phím (inkKeyId + KeybindingsManager) thay vì so byte thô
// Port sang Ink TSX, khong copy code truc iep.

import React, { useCallback, useRef, useState } from "react";
import { Box, Text, useInput, type Key } from "ink";
import { splitInputTokens, controlCharToKey } from "../core/input-chunk.js";
import { theme, fg } from "../theme/index.js";
import { KillRing } from "../../../ui-shared/fuzzy/KillRing.js";
import { UndoStack } from "../../../ui-shared/fuzzy/UndoStack.js";
import { findWordBackward } from "../../../ui-shared/fuzzy/WordNavigation.js";
import { decodePrintableKey } from "../core/Keys.js";
import { inkKeyId } from "../core/InkKeys.js";
import { getKeybindings } from "../core/Keybindings.js";
import { removeGrapheme, toGraphemes } from "../../../ui-shared/editor/removeGrapheme.js";
export { removeGrapheme } from "../../../ui-shared/editor/removeGrapheme.js";

const DEFAULT_WIDTH = 80;
const MIN_PRINTABLE_CHAR_CODE = 32;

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

function insertAtCursor(
  payload: string,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  apply: (nextText: string, nextCursor: number) => void,
): void {
  if (!payload) return;
  undoStack.current.push({ value: ref.current.text, cursor: ref.current.cursor });
  const before = ref.current.text.slice(0, ref.current.cursor);
  const after = ref.current.text.slice(ref.current.cursor);
  apply(before + payload + after, ref.current.cursor + payload.length);
}

function deleteGrapheme(
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  apply: (nextText: string, nextCursor: number) => void,
  direction: 'backward' | 'forward',
): void {
  undoStack.current.push({ value: ref.current.text, cursor: ref.current.cursor });
  const next = removeGrapheme(ref.current.text, ref.current.cursor, direction);
  apply(next.text, next.cursor);
}

function deleteWordBackward(
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  killRing: React.MutableRefObject<KillRing>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
): void {
  const target = findWordBackward(ref.current.text, ref.current.cursor);
  killRing.current.push(ref.current.text.slice(target, ref.current.cursor), {
    prepend: true,
    accumulate: lastAction.current === "kill",
  });
  lastAction.current = "kill";
  apply(ref.current.text.slice(0, target) + ref.current.text.slice(ref.current.cursor), target);
}

function handleDeleteKeys(
  keyId: string,
  kb: ReturnType<typeof getKeybindings>,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  killRing: React.MutableRefObject<KillRing>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.deleteCharBackward") || keyId === "shift+backspace") {
    deleteGrapheme(ref, undoStack, apply, 'backward');
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.deleteCharForward") || keyId === "shift+delete") {
    deleteGrapheme(ref, undoStack, apply, 'forward');
    return true;
  }
  return handleWordOrLineDelete(keyId, kb, ref, killRing, undoStack, lastAction, apply);
}

/** Handle word/line deletion keys after the single-character delete keys. */
function handleWordOrLineDelete(
  keyId: string,
  kb: ReturnType<typeof getKeybindings>,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  killRing: React.MutableRefObject<KillRing>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.deleteWordBackward") || keyId === "ctrl+w" || keyId === "alt+backspace") {
    deleteWordBackward(ref, killRing, lastAction, apply);
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.deleteToLineStart") || keyId === "ctrl+u") {
    return deleteToLineStart(ref, undoStack, killRing, lastAction, apply);
  }
  if (kb.matchesKeyId(keyId, "tui.editor.deleteToLineEnd") || keyId === "ctrl+k") {
    return deleteToLineEnd(ref, undoStack, killRing, lastAction, apply);
  }
  return false;
}

/** Delete back to the start of the current line. */
function deleteToLineStart(
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  killRing: React.MutableRefObject<KillRing>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
): boolean {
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

/** Delete forward to the end of the current line. */
function deleteToLineEnd(
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  killRing: React.MutableRefObject<KillRing>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
): boolean {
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

function handleBracketedPaste(input: string): { handled: boolean; payload?: string } {

  if (input.includes("\u001b[200~")) {

    return { handled: true, payload: input.replace(/\u001b\[200~|\u001b\[201~/g, "") };
  }
  return { handled: false };
}

function handleKillRingKeys(
  keyId: string,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  killRing: React.MutableRefObject<KillRing>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
): boolean {
  if (keyId === "ctrl+y") {
    const yanked = killRing.current.peek();
    if (yanked) {
      lastAction.current = "yank";
      const before = ref.current.text.slice(0, ref.current.cursor);
      const after = ref.current.text.slice(ref.current.cursor);
      apply(before + yanked + after, ref.current.cursor + yanked.length);
    }
    return true;
  }
  return false;
}

function handleUndoKey(
  keyId: string,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  apply: (nextText: string, nextCursor: number) => void,
): boolean {
  if (keyId === "ctrl+z" || keyId === "alt+u") {
    const prev = undoStack.current.pop();
    if (prev) {
      apply(prev.value, prev.cursor);
    }
    return true;
  }
  return false;
}

function handleSubmitKey(
  keyId: string,
  kb: ReturnType<typeof getKeybindings>,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  apply: (nextText: string, nextCursor: number) => void,
  onSubmit?: (value: string) => void,
): boolean {
  if (kb.matchesKeyId(keyId, "tui.input.submit")) {
    if (onSubmit) onSubmit(ref.current.text);
    return true;
  }
  return false;
}

function handleEscapeKey(keyId: string, onEscape?: () => void): boolean {
  if (keyId === "escape") {
    if (onEscape) onEscape();
    return true;
  }
  return false;
}

function handleTabAndCtrlKeys(
  keyId: string,
  input: string,
  key: Key,
  kb: ReturnType<typeof getKeybindings>,
  onTab?: () => void,
  onCtrlR?: () => void,
  onCtrlS?: () => void,
  onCtrlP?: () => void,
  onCtrlN?: () => void,
): boolean {
  const actions: ReadonlyArray<{ keyId: string; run: () => boolean }> = [
    { keyId: "tab", run: () => invokeAction(onTab) },
    { keyId: "ctrl+r", run: () => invokeAction(onCtrlR) },
    { keyId: "ctrl+s", run: () => invokeAction(onCtrlS) },
    { keyId: "ctrl+p", run: () => invokeAction(onCtrlP) },
    { keyId: "ctrl+n", run: () => invokeAction(onCtrlN) },
  ];
  for (const action of actions) {
    if (action.keyId === keyId) return action.run();
  }
  return false;
}

/** Invoke an optional callback; true when it ran, false when absent. */
function invokeAction(action?: () => void): boolean {
  if (action) {
    action();
    return true;
  }
  return false;
}

function handleNavigationKey(
  keyId: string,
  key: Key,
  input: string,
  kb: ReturnType<typeof getKeybindings>,
  onKey?: (data: string, isUp: boolean, isDown: boolean) => void,
): boolean {
  if (kb.matchesKeyId(keyId, "tui.editor.cursorUp") || keyId === "up") {
    if (onKey) onKey(input, true, false);
    return true;
  }
  if (kb.matchesKeyId(keyId, "tui.editor.cursorDown") || keyId === "down") {
    if (onKey) onKey(input, false, true);
    return true;
  }
  return false;
}

function handleCursorMovement(keyId: string, kb: ReturnType<typeof getKeybindings>): boolean {
  return (
    kb.matchesKeyId(keyId, "tui.editor.cursorLeft") ||
    kb.matchesKeyId(keyId, "tui.editor.cursorRight") ||
    kb.matchesKeyId(keyId, "tui.editor.cursorWordLeft") ||
    kb.matchesKeyId(keyId, "tui.editor.cursorWordRight") ||
    kb.matchesKeyId(keyId, "tui.editor.cursorLineStart") ||
    kb.matchesKeyId(keyId, "tui.editor.cursorLineEnd")
  );
}

function printableForUndefinedKey(input: string, key: Key): string | undefined {
  return decodePrintableKey(input) ??
    (input.length >= 1 && !key.ctrl && !key.meta && input.charCodeAt(0) >= MIN_PRINTABLE_CHAR_CODE ? input : undefined);
}

function printableForDefinedKey(input: string, keyId: string): string | undefined {
  const decoded = decodePrintableKey(input);
  if (decoded !== undefined) return decoded;
  if (keyId.length === 1 && keyId.charCodeAt(0) >= MIN_PRINTABLE_CHAR_CODE) return keyId;
  return undefined;
}

function dispatchKey(
  keyId: string,
  input: string,
  key: Key,
  kb: ReturnType<typeof getKeybindings>,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  killRing: React.MutableRefObject<KillRing>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
  onSubmit?: (value: string) => void,
  onEscape?: () => void,
  onKey?: (data: string, isUp: boolean, isDown: boolean) => void,
  onTab?: () => void,
  onCtrlR?: () => void,
  onCtrlS?: () => void,
  onCtrlP?: () => void,
  onCtrlN?: () => void,
): boolean {
  if (handleSubmitKey(keyId, kb, ref, apply, onSubmit)) return true;
  if (handleEscapeKey(keyId, onEscape)) return true;
  if (handleTabAndCtrlKeys(keyId, input, key, kb, onTab, onCtrlR, onCtrlS, onCtrlP, onCtrlN)) return true;
  if (handleNavigationKey(keyId, key, input, kb, onKey)) return true;
  if (handleDeleteKeys(keyId, kb, ref, killRing, undoStack, lastAction, apply)) return true;
  if (handleKillRingKeys(keyId, ref, killRing, lastAction, apply)) return true;
  if (handleUndoKey(keyId, undoStack, ref, apply)) return true;
  if (handleCursorMovement(keyId, kb)) return true;
  return false;
}

function handleInput(
  input: string,
  key: Key,
  kb: ReturnType<typeof getKeybindings>,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  killRing: React.MutableRefObject<KillRing>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
  onSubmit?: (value: string) => void,
  onEscape?: () => void,
  onKey?: (data: string, isUp: boolean, isDown: boolean) => void,
  onTab?: () => void,
  onCtrlR?: () => void,
  onCtrlS?: () => void,
  onCtrlP?: () => void,
  onCtrlN?: () => void,
): void {
  const keyId = inkKeyId(input, key);

  if (keyId === undefined) {
    const printable = printableForUndefinedKey(input, key);
    if (printable !== undefined) {
      insertAtCursor(printable, ref, undoStack, apply);
    }
    return;
  }

  const pasteResult = handleBracketedPaste(input);
  if (pasteResult.handled) return;

  if (dispatchKey(keyId, input, key, kb, ref, undoStack, killRing, lastAction, apply,
    onSubmit, onEscape, onKey, onTab, onCtrlR, onCtrlS, onCtrlP, onCtrlN)) return;

  const printable = printableForDefinedKey(input, keyId);
  if (printable !== undefined) {
    insertAtCursor(printable, ref, undoStack, apply);
    return;
  }
}

/** Whether the input should be processed as multiple tokens (text/control). */
function isMultiTokenInput(input: string, key: Key | undefined): boolean {
  if (input.length <= 1) return false;
  if (input.includes("\u001b")) return false;
  return !(key && (key.ctrl || key.meta));
}

function createTextInputKeyHandler(
  interactive: boolean,
  disabled: boolean,
  ref: React.MutableRefObject<{ text: string; cursor: number }>,
  undoStack: React.MutableRefObject<UndoStack<{ value: string; cursor: number }>>,
  killRing: React.MutableRefObject<KillRing>,
  lastAction: React.MutableRefObject<"kill" | "yank" | "type-word" | null>,
  apply: (nextText: string, nextCursor: number) => void,
  kb: ReturnType<typeof getKeybindings>,
  onSubmit?: (value: string) => void,
  onEscape?: () => void,
  onKey?: (data: string, isUp: boolean, isDown: boolean) => void,
  onTab?: () => void,
  onCtrlR?: () => void,
  onCtrlS?: () => void,
  onCtrlP?: () => void,
  onCtrlN?: () => void,
): (input: string, key: Key) => void {
  return (input, key) => {
    if (!interactive || disabled) return;

    if (isMultiTokenInput(input, key)) {
      for (const token of splitInputTokens(input)) {
        if (token.kind === "text") {
          insertAtCursor(token.text, ref, undoStack, apply);
        } else if (token.kind === "control") {
          const syn = controlCharToKey(token.ch);
          handleInput(syn.input, syn.key as Key, kb, ref, undoStack, killRing, lastAction, apply,
            onSubmit, onEscape, onKey, onTab, onCtrlR, onCtrlS, onCtrlP, onCtrlN);
        }
      }
      return;
    }
    handleInput(input, key, kb, ref, undoStack, killRing, lastAction, apply,
      onSubmit, onEscape, onKey, onTab, onCtrlR, onCtrlS, onCtrlP, onCtrlN);
  };
}

export const TextInput: React.FC<TextInputProps> = ({
  value = "",
  placeholder = "",
  prompt = "> ",
  onSubmit,
  onChange,
  onEscape,
  disabled = false,
  interactive = false,
  width,
  onKey,
  onTab,
  onCtrlR,
  onCtrlS,
  onCtrlP,
  onCtrlN,
}) => {
  const [text, setText] = useState(value);
  const [cursor, setCursor] = useState(text.length);
  const viewportWidth = width ?? DEFAULT_WIDTH;
  const ref = useRef({ text, cursor });
  const killRing = useRef(new KillRing());
  const undoStack = useRef(new UndoStack<{ value: string; cursor: number }>());
  const lastAction = useRef<"kill" | "yank" | "type-word" | null>(null);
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
    setPrevValue(nextText);
    onChange?.(nextText);
  }, []);

  const kb = getKeybindings();
  const handleKeyInput = createTextInputKeyHandler(
    interactive, disabled, ref, undoStack, killRing, lastAction, apply, kb,
    onSubmit, onEscape, onKey, onTab, onCtrlR, onCtrlS, onCtrlP, onCtrlN,
  );

  useInput(handleKeyInput);
  return renderTextInput(text, cursor, prompt, placeholder, viewportWidth, theme);
};

function renderTextInput(
  text: string,
  cursor: number,
  prompt: string,
  placeholder: string,
  viewportWidth: number,
  themeType: typeof import("../theme/index.js").theme,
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

  const displayCursor = cursorCol >= visibleText.length ? "█" : atCursor;

  return (
    <Box flexDirection="row">
      <Text>{prompt}</Text>
      {text.length === 0 && placeholder ? (
        <Text>{fg("dim", placeholder)}</Text>
      ) : (
        <Text>{`${before}${themeType.inverse(displayCursor)}${rest}`}</Text>
      )}
    </Box>
  );
}
