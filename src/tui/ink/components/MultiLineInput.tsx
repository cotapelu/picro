// MultiLineInput - ô nhập nhiều dòng cho Ink, hỗ trợ IME tiếng Việt (Telex/VNI)
// và dán văn bản nhiều dòng (bracketed paste).
//
// Hạn chế của Ink TextInput: chỉ 1 dòng, xử lý theo byte → dễ vỡ khi gõ bộ gõ
// tiếng Việt hoặc paste nhiều dòng. Component này tự quản lý buffer dòng + con
// trỏ theo grapheme, không phụ thuộc byte.
//
// Sử dụng useInput của Ink để bắt phím raw mode, tự render từng dòng thành <Text>.

/* eslint-disable max-lines-per-function, max-statements, complexity, no-magic-numbers */

import React, { useCallback, useState, useEffect } from "react";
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

  const insertGrapheme = useCallback(
    (text: string) => {
      const graphemes = toGraphemes(text);
      setLines((prev) => {
        const next = [...prev];
        const current = next[cursor.line] ?? "";
        const before = current.slice(0, cursor.col);
        const after = current.slice(cursor.col);
        next[cursor.line] = before + graphemes.join("") + after;
        return next;
      });
      setCursor((prev) => ({
        line: prev.line,
        col: prev.col + graphemes.length,
      }));
      onChange?.(getText());
    },
    [cursor.line, cursor.col, lines, onChange, getText],
  );

  const deleteGraphemeBackward = useCallback(() => {
    if (cursor.col === 0 && cursor.line === 0) return;
    setLines((prev) => {
      const next = [...prev];
      if (cursor.col > 0) {
        const current = next[cursor.line];
        next[cursor.line] = current.slice(0, cursor.col - 1) + current.slice(cursor.col);
        setCursor((prev) => ({ line: prev.line, col: prev.col - 1 }));
      } else {
        const prevLine = next[cursor.line - 1];
        const currentLine = next[cursor.line];
        next[cursor.line - 1] = prevLine + currentLine;
        next.splice(cursor.line, 1);
        setCursor((prev) => ({ line: prev.line - 1, col: prevLine.length }));
      }
      return next;
    });
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText]);

  const deleteGraphemeForward = useCallback(() => {
    setLines((prev) => {
      const next = [...prev];
      const current = next[cursor.line];
      if (cursor.col < current.length) {
        next[cursor.line] = current.slice(0, cursor.col) + current.slice(cursor.col + 1);
        setCursor((prev) => ({ line: prev.line, col: prev.col }));
      } else if (cursor.line < next.length - 1) {
        const nextLine = next[cursor.line + 1];
        next[cursor.line] = current + nextLine;
        next.splice(cursor.line + 1, 1);
      }
      return next;
    });
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText]);

  const moveCursor = useCallback((deltaLine: number, deltaCol: number) => {
    setCursor((prev) => {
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
    });
  }, [lines]);

  const insertNewline = useCallback(() => {
    setLines((prev) => {
      const next = [...prev];
      const current = next[cursor.line];
      const before = current.slice(0, cursor.col);
      const after = current.slice(cursor.col);
      next[cursor.line] = before;
      next.splice(cursor.line + 1, 0, after);
      return next;
    });
    setCursor((prev) => ({ line: prev.line + 1, col: 0 }));
    onChange?.(getText());
  }, [cursor.line, cursor.col, lines, onChange, getText]);

  const handleInput = useCallback(
    (input: string, key: Key) => {
      if (disabled) return;

      if (input.includes(BRACKETED_PASTE_START)) {
        setIsPasting(true);
        setPasteBuffer("");
        return;
      }
      if (isPasting) {
        if (input.includes(BRACKETED_PASTE_END)) {
          const clean = pasteBuffer.replace(BRACKETED_PASTE_END, "");
          setIsPasting(false);
          setPasteBuffer("");
          const pasteLines = clean.split("\n");
          setLines((prev) => {
            const next = [...prev];
            const current = next[cursor.line] ?? "";
            const before = current.slice(0, cursor.col);
            const after = current.slice(cursor.col);
            const firstLine = before + pasteLines[0];
            const remainingLines = pasteLines.slice(1);
            next[cursor.line] = firstLine;
            for (let i = 0; i < remainingLines.length; i++) {
              next.splice(cursor.line + 1 + i, 0, remainingLines[i]);
            }
            if (remainingLines.length > 0) {
              const lastPasteLine = cursor.line + remainingLines.length;
              next[lastPasteLine] = (next[lastPasteLine] ?? "") + after;
            } else {
              next[cursor.line] = firstLine + after;
            }
            return next;
          });
          setCursor((prev) => ({
            line: prev.line + pasteLines.length - 1,
            col: prev.col + (pasteLines[pasteLines.length - 1]?.length ?? 0),
          }));
          onChange?.(getText());
        } else {
          setPasteBuffer((prev) => prev + input);
        }
        return;
      }

      if (key.return) {
        insertNewline();
        return;
      }
      if (key.backspace) {
        deleteGraphemeBackward();
        return;
      }
      if (key.delete) {
        deleteGraphemeForward();
        return;
      }
      if (key.return) {
        if (onSubmit) onSubmit(getText());
        return;
      }
      if (key.escape) {
        if (onEscape) onEscape();
        return;
      }
      if (key.upArrow) {
        moveCursor(-1, 0);
        return;
      }
      if (key.downArrow) {
        moveCursor(1, 0);
        return;
      }
      if (key.leftArrow) {
        moveCursor(0, -1);
        return;
      }
      if (key.rightArrow) {
        moveCursor(0, 1);
        return;
      }
      if (key.home) {
        setCursor((prev) => ({ ...prev, col: 0 }));
        return;
      }
      if (key.end) {
        setCursor((prev) => ({ ...prev, col: lines[prev.line]?.length ?? 0 }));
        return;
      }
      if (key.pageUp) {
        moveCursor(-Math.max(1, maxLines - 1), 0);
        return;
      }
      if (key.pageDown) {
        moveCursor(Math.max(1, maxLines - 1), 0);
        return;
      }

      if (
        input.length === 1 &&
        input.charCodeAt(0) >= MIN_PRINTABLE_CHAR_CODE &&
        !key.ctrl &&
        !key.meta
      ) {
        insertGrapheme(input);
        return;
      }
    },
    [
      disabled,
      isPasting,
      pasteBuffer,
      cursor.line,
      cursor.col,
      lines,
      maxLines,
      width,
      onSubmit,
      onEscape,
      onChange,
      getText,
      insertNewline,
      deleteGraphemeBackward,
      deleteGraphemeForward,
      moveCursor,
      insertGrapheme,
    ],
  );

  useInput(handleInput);

  const displayLines = lines.map((line, index) => {
    const isCursorLine = index === cursor.line;
    const displayText = line.length > 0 ? line : placeholderText;
    return (
      <Text key={`mli-${index}`}>
        {displayText}
        {isCursorLine && !disabled ? <Text>█</Text> : null}
      </Text>
    );
  });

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
