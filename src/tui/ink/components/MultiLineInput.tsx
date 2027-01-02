// MultiLineInput - ô nhập nhiều dòng cho Ink, hỗ trợ IME tiếng Việt (Telex/VNI)
// và dán văn bản nhiều dòng (bracketed paste).
//
// Hạn chế của Ink TextInput: chỉ 1 dòng, xử lý theo byte → dễ vỡ khi gõ bộ gõ
// tiếng Việt hoặc paste nhiều dòng. Component này tự quản lý buffer dòng + con
// trỏ theo grapheme, không phụ thuộc byte.
//
// Sử dụng useInput của Ink để bắt phím raw mode, tự render từng dòng thành <Text>.
//
// Iteration 100: tách buffer operations thành pure functions + 4 hooks
// (max-lines-per-function). Hành vi giữ nguyên từng chi tiết, kể cả các quirk
// (setCursor trong updater, nhánh key.return thứ 2 không tới được).

/* eslint-disable complexity */

import React, { useCallback, useState, useEffect, useMemo } from "react";
import { Box, Text, useInput, type Key } from "ink";
import { toGraphemes } from "../../../ui-shared/editor/removeGrapheme.js";

const MIN_PRINTABLE_CHAR_CODE = 32;
const BRACKETED_PASTE_START = "\u001b[200~";
const BRACKETED_PASTE_END = "\u001b[201~";
const DEFAULT_WIDTH = 80;
const DEFAULT_MAX_LINES = 10;

export interface MultiLineInputProps {
  value?: string;
  placeholder?: string;
  onSubmit?: (text: string) => void;
  onChange?: (text: string) => void;
  onEscape?: () => void;
  disabled?: boolean;
  maxLines?: number;
  width?: number;
  placeholderText?: string;
}

interface CursorPosition {
  line: number;
  col: number;
}

// ---------------------------------------------------------------------------
// Pure buffer operations
// ---------------------------------------------------------------------------

function insertGraphemeAt(lines: string[], cursor: CursorPosition, graphemes: string[]): string[] {
  const next = [...lines];
  const current = next[cursor.line] ?? "";
  const before = current.slice(0, cursor.col);
  const after = current.slice(cursor.col);
  next[cursor.line] = before + graphemes.join("") + after;
  return next;
}

/** Xóa 1 grapheme ngược: cùng dòng hoặc nối dòng trước. mergedLineLength = độ dài dòng gộp (nếu nối). */
function computeBackwardEdit(lines: string[], cursor: CursorPosition): { lines: string[]; mergedLineLength: number } {
  const next = [...lines];
  if (cursor.col > 0) {
    const current = next[cursor.line];
    if (current === undefined) return { lines: next, mergedLineLength: 0 };
    next[cursor.line] = current.slice(0, cursor.col - 1) + current.slice(cursor.col);
    return { lines: next, mergedLineLength: 0 };
  }
  const prevLine = next[cursor.line - 1];
  const currentLine = next[cursor.line];
  if (prevLine === undefined || currentLine === undefined) return { lines: next, mergedLineLength: 0 };
  next[cursor.line - 1] = prevLine + currentLine;
  next.splice(cursor.line, 1);
  return { lines: next, mergedLineLength: prevLine.length };
}

function computeForwardEdit(lines: string[], cursor: CursorPosition): string[] {
  const next = [...lines];
  const current = next[cursor.line];
  if (current === undefined) return next;
  if (cursor.col < current.length) {
    next[cursor.line] = current.slice(0, cursor.col) + current.slice(cursor.col + 1);
  } else if (cursor.line < next.length - 1) {
    const nextLine = next[cursor.line + 1];
    if (nextLine !== undefined) {
      next[cursor.line] = current + nextLine;
      next.splice(cursor.line + 1, 1);
    }
  }
  return next;
}

function computeMovedCursor(lines: string[], prev: CursorPosition, deltaLine: number, deltaCol: number): CursorPosition {
  let newLine = prev.line + deltaLine;
  let newCol = prev.col + deltaCol;
  if (newLine < 0) newLine = 0;
  if (newLine >= lines.length) newLine = lines.length - 1;
  const maxCol = lines[newLine]?.length ?? 0;
  if (newCol < 0) {
    if (newLine > 0) {
      newLine -= 1;
      newCol = lines[newLine]?.length ?? 0;
    } else {
      newCol = 0;
    }
  }
  if (newCol > maxCol) {
    if (newLine < lines.length - 1) {
      newLine += 1;
      newCol = 0;
    } else {
      newCol = maxCol;
    }
  }
  return { line: newLine, col: newCol };
}

function computeNewlineInsert(lines: string[], cursor: CursorPosition): string[] {
  const next = [...lines];
  const current = next[cursor.line];
  if (current === undefined) return next;
  const before = current.slice(0, cursor.col);
  const after = current.slice(cursor.col);
  next[cursor.line] = before;
  next.splice(cursor.line + 1, 0, after);
  return next;
}

function computePasteEdit(lines: string[], cursor: CursorPosition, pasteLines: string[]): string[] {
  const next = [...lines];
  const current = next[cursor.line] ?? "";
  const before = current.slice(0, cursor.col);
  const after = current.slice(cursor.col);
  const firstPasted = pasteLines[0];
  const firstLine = firstPasted === undefined ? before : before + firstPasted;
  const remainingLines = pasteLines.slice(1);
  next[cursor.line] = firstLine;
  for (let i = 0; i < remainingLines.length; i++) {
    const l = remainingLines[i];
    if (l === undefined) break;
    next.splice(cursor.line + 1 + i, 0, l);
  }
  if (remainingLines.length > 0) {
    const lastPasteLine = cursor.line + remainingLines.length;
    next[lastPasteLine] = (next[lastPasteLine] ?? "") + after;
  } else {
    next[cursor.line] = firstLine + after;
  }
  return next;
}

function renderDisplayLines(lines: string[], cursorLine: number, disabled: boolean, placeholderText: string) {
  return lines.map((line, index) => {
    const isCursorLine = index === cursorLine;
    const displayText = line.length > 0 ? line : placeholderText;
    return (
      <Text key={`mli-${index}`}>
        {displayText}
        {isCursorLine && !disabled ? <Text>█</Text> : null}
      </Text>
    );
  });
}

// ---------------------------------------------------------------------------
// State hook
// ---------------------------------------------------------------------------

interface MultiLineInputState {
  lines: string[];
  cursor: CursorPosition;
  pasteBuffer: string;
  isPasting: boolean;
  setLines: React.Dispatch<React.SetStateAction<string[]>>;
  setCursor: React.Dispatch<React.SetStateAction<CursorPosition>>;
  setPasteBuffer: React.Dispatch<React.SetStateAction<string>>;
  setIsPasting: React.Dispatch<React.SetStateAction<boolean>>;
  getText: () => string;
}

function useMultiLineInputState(value: string): MultiLineInputState {
  const [lines, setLines] = useState<string[]>(value ? value.split("\n") : [""]);
  const [cursor, setCursor] = useState<CursorPosition>({ line: 0, col: 0 });
  const [pasteBuffer, setPasteBuffer] = useState<string>("");
  const [isPasting, setIsPasting] = useState(false);

  useEffect(() => {
    const externalLines = value ? value.split("\n") : [""];
    if (externalLines.join("\n") !== lines.join("\n")) {
      setLines(externalLines);
      setCursor({ line: 0, col: Math.min(externalLines[0]?.length ?? 0, 0) });
    }
  }, [value, lines]);

  const getText = useCallback(() => lines.join("\n"), [lines]);

  return { lines, cursor, pasteBuffer, isPasting, setLines, setCursor, setPasteBuffer, setIsPasting, getText };
}

// ---------------------------------------------------------------------------
// Edit hooks
// ---------------------------------------------------------------------------

interface CursorEdits {
  insertGrapheme(text: string): void;
  insertNewline(): void;
  moveCursor(deltaLine: number, deltaCol: number): void;
  applyPaste(clean: string): void;
}

function useMultiLineInputCursorEdits(
  state: MultiLineInputState,
  onChange?: (text: string) => void,
): CursorEdits {
  const { lines, cursor } = state;
  const getText = state.getText;

  const insertGrapheme = useCallback((text: string) => {
    const graphemes = toGraphemes(text);
    state.setLines((prev) => insertGraphemeAt(prev, cursor, graphemes));
    state.setCursor((prev) => ({ line: prev.line, col: prev.col + graphemes.length }));
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText, state]);

  const insertNewline = useCallback(() => {
    state.setLines((prev) => computeNewlineInsert(prev, cursor));
    state.setCursor((prev) => ({ line: prev.line + 1, col: 0 }));
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText, state]);

  const moveCursor = useCallback((deltaLine: number, deltaCol: number) => {
    state.setCursor((prev) => computeMovedCursor(lines, prev, deltaLine, deltaCol));
  }, [lines, state]);

  const applyPaste = useCallback((clean: string) => {
    const pasteLines = clean.split("\n");
    state.setLines((prev) => computePasteEdit(prev, cursor, pasteLines));
    state.setCursor((prev) => ({
      line: prev.line + pasteLines.length - 1,
      col: prev.col + (pasteLines[pasteLines.length - 1]?.length ?? 0),
    }));
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText, state]);

  return { insertGrapheme, insertNewline, moveCursor, applyPaste };
}

interface DeletionEdits {
  deleteGraphemeBackward(): void;
  deleteGraphemeForward(): void;
}

function useMultiLineInputDeletions(
  state: MultiLineInputState,
  onChange?: (text: string) => void,
): DeletionEdits {
  const { lines, cursor } = state;
  const getText = state.getText;

  const deleteGraphemeBackward = useCallback(() => {
    if (cursor.col === 0 && cursor.line === 0) return;
    state.setLines((prev) => {
      const edit = computeBackwardEdit(prev, cursor);
      if (cursor.col > 0) {
        state.setCursor((p) => ({ line: p.line, col: p.col - 1 }));
      } else {
        state.setCursor((p) => ({ line: p.line - 1, col: edit.mergedLineLength }));
      }
      return edit.lines;
    });
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText, state]);

  const deleteGraphemeForward = useCallback(() => {
    state.setLines((prev) => {
      const current = prev[cursor.line];
      if (current !== undefined && cursor.col < current.length) {
        state.setCursor((p) => ({ line: p.line, col: p.col }));
      }
      return computeForwardEdit(prev, cursor);
    });
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText, state]);

  return { deleteGraphemeBackward, deleteGraphemeForward };
}

// ---------------------------------------------------------------------------
// Key handling hook
// ---------------------------------------------------------------------------

interface KeyHandlers {
  onNewline(): void;
  onBackspace(): void;
  onDelete(): void;
  onSubmit(): void;
  onEscape(): void;
  onMove(deltaLine: number, deltaCol: number): void;
  onHome(): void;
  onEnd(): void;
  onPageUp(): void;
  onPageDown(): void;
}

/** Dispatch phím → handler; trả true nếu đã xử lý. Giữ nguyên trình tự check như bản gốc. */
function dispatchKeyAction(key: Key, h: KeyHandlers): boolean {
  if (key.return) { h.onNewline(); return true; }
  if (key.backspace) { h.onBackspace(); return true; }
  if (key.delete) { h.onDelete(); return true; }
  if (key.return) { h.onSubmit(); return true; } // unreachable như bản gốc (return trước đã bắt)
  if (key.escape) { h.onEscape(); return true; }
  if (key.upArrow) { h.onMove(-1, 0); return true; }
  if (key.downArrow) { h.onMove(1, 0); return true; }
  if (key.leftArrow) { h.onMove(0, -1); return true; }
  if (key.rightArrow) { h.onMove(0, 1); return true; }
  if (key.home) { h.onHome(); return true; }
  if (key.end) { h.onEnd(); return true; }
  if (key.pageUp) { h.onPageUp(); return true; }
  if (key.pageDown) { h.onPageDown(); return true; }
  return false;
}

function useMultiLineInputKeyHandlers(
  state: MultiLineInputState,
  cursorEdits: CursorEdits,
  deletions: DeletionEdits,
  options: { maxLines: number; onSubmit?: (text: string) => void; onEscape?: () => void },
): KeyHandlers {
  const { maxLines, onSubmit, onEscape } = options;
  const { lines } = state;
  const getText = state.getText;

  return useMemo(() => ({
    onNewline: cursorEdits.insertNewline,
    onBackspace: deletions.deleteGraphemeBackward,
    onDelete: deletions.deleteGraphemeForward,
    onSubmit: () => { if (onSubmit) onSubmit(getText()); },
    onEscape: () => { if (onEscape) onEscape(); },
    onMove: cursorEdits.moveCursor,
    onHome: () => state.setCursor((prev) => ({ ...prev, col: 0 })),
    onEnd: () => state.setCursor((prev) => ({ ...prev, col: lines[prev.line]?.length ?? 0 })),
    onPageUp: () => cursorEdits.moveCursor(-Math.max(1, maxLines - 1), 0),
    onPageDown: () => cursorEdits.moveCursor(Math.max(1, maxLines - 1), 0),
  }), [cursorEdits, deletions, onSubmit, onEscape, state, lines, maxLines, getText]);
}

function useMultiLineInputKeyHandler(
  state: MultiLineInputState,
  cursorEdits: CursorEdits,
  deletions: DeletionEdits,
  options: { disabled: boolean; maxLines: number; onSubmit?: (text: string) => void; onEscape?: () => void },
): (input: string, key: Key) => void {
  const { disabled, maxLines, onSubmit, onEscape } = options;
  const { isPasting, pasteBuffer } = state;
  const keyHandlers = useMultiLineInputKeyHandlers(state, cursorEdits, deletions, { maxLines, onSubmit, onEscape });

  const handlePasteChunk = useCallback((input: string) => {
    if (!input.includes(BRACKETED_PASTE_END)) {
      state.setPasteBuffer((prev) => prev + input);
      return;
    }
    const clean = pasteBuffer.replace(BRACKETED_PASTE_END, "");
    state.setIsPasting(false);
    state.setPasteBuffer("");
    cursorEdits.applyPaste(clean);
  }, [pasteBuffer, state, cursorEdits]);

  return useCallback((input: string, key: Key) => {
    if (disabled) return;

    if (input.includes(BRACKETED_PASTE_START)) {
      state.setIsPasting(true);
      state.setPasteBuffer("");
      return;
    }
    if (isPasting) {
      handlePasteChunk(input);
      return;
    }

    if (dispatchKeyAction(key, keyHandlers)) return;

    if (
      input.length === 1 &&
      input.charCodeAt(0) >= MIN_PRINTABLE_CHAR_CODE &&
      !key.ctrl &&
      !key.meta
    ) {
      cursorEdits.insertGrapheme(input);
    }
  }, [disabled, isPasting, handlePasteChunk, keyHandlers, cursorEdits, state]);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const MultiLineInput: React.FC<MultiLineInputProps> = ({
  value = "",
  placeholder = "",
  onSubmit,
  onChange,
  onEscape,
  disabled = false,
  maxLines = DEFAULT_MAX_LINES,
  width = DEFAULT_WIDTH,
  placeholderText = "",
}) => {
  const state = useMultiLineInputState(value);
  const cursorEdits = useMultiLineInputCursorEdits(state, onChange);
  const deletions = useMultiLineInputDeletions(state, onChange);
  const handleInput = useMultiLineInputKeyHandler(state, cursorEdits, deletions, { disabled, maxLines, onSubmit, onEscape });

  useInput(handleInput);

  const displayLines = renderDisplayLines(state.lines, state.cursor.line, disabled, placeholderText);

  return (
    <Box flexDirection="column" width={width} flexShrink={0}>
      {displayLines.length === 0 && placeholder ? (
        <Text>{placeholderText}</Text>
      ) : (
        displayLines
      )}
    </Box>
  );
};

export default MultiLineInput;