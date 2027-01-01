// text-input-keys - pure key-handling cluster cho TextInput (tách từ
// TextInput.tsx — Iteration 114, file-level max-lines). Không React; nhận ref/callback.

import type { Key } from "ink";
import { KillRing } from "../../../ui-shared/fuzzy/KillRing.js";
import { UndoStack } from "../../../ui-shared/fuzzy/UndoStack.js";
import { findWordBackward } from "../../../ui-shared/fuzzy/WordNavigation.js";
import { decodePrintableKey } from "../core/Keys.js";
import { inkKeyId } from "../core/InkKeys.js";
import { getKeybindings } from "../core/Keybindings.js";
import { removeGrapheme } from "../../../ui-shared/editor/removeGrapheme.js";

const MIN_PRINTABLE_CHAR_CODE = 32;

export function insertAtCursor(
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
  void ref;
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
  void apply;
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
  void input;
  void key;
  void kb;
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
  void key;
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

export function handleInput(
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
