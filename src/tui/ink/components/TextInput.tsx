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
import { getKeybindings } from "../core/Keybindings.js";
import { toGraphemes } from "../../../ui-shared/editor/removeGrapheme.js";
import { handleInput, insertAtCursor } from "./text-input-keys.js";
export { removeGrapheme } from "../../../ui-shared/editor/removeGrapheme.js";

const DEFAULT_WIDTH = 80;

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
