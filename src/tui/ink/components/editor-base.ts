// editor-base.ts - Types, constants, và pure functions tách từ Editor.tsx
// Editor.tsx import từ file này để giữ component gọn nhẹ.
// Không chứa React hook hoặc JSX.

import { KillRing } from "../../../ui-shared/fuzzy/KillRing.js";
import { UndoStack } from "../../../ui-shared/fuzzy/UndoStack.js";
import { findWordBackward, findWordForward } from "../../../ui-shared/fuzzy/WordNavigation.js";
import { visibleWidth, wrapTextWithAnsi } from "../../../ui-shared/text/TerminalText.js";
import { isWhitespaceChar } from "../../../ui-shared/fuzzy/TextPredicates.js";
import { parsePastePayload } from "../../../ui-shared/editor/parsePastePayload.js";
import { decodePrintableKey } from "../core/Keys.js";
import { isPrintableText, splitInputTokens } from "../core/input-chunk.js";
import { inkKeyId } from "../core/InkKeys.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import type {
  AutocompleteItem,
  AutocompleteProvider,
  SlashCommand,
} from "../core/Autocomplete.js";
import { getKeybindings } from "../core/Keybindings.js";
import { editInExternalEditor } from "../core/ExternalEditor.js";
import { readClipboardText, readClipboardImage } from "../../../utils/clipboard.js";
import { getLogger } from '../../../observability/logger.js';

export const DEFAULT_ROWS = 24;
export const DEFAULT_WIDTH = 80;
export const DEFAULT_AUTOCOMPLETE_MAX_VISIBLE = 50;
export const SCALE_FACTOR = 0.3;
export const logger = getLogger("picro");

export interface EditorProps {
  /** Nội dung ban đầu của editor. */
  value?: string;
  /** Callback khi người dùng gửi nội dung (nhấn Enter). */
  onSubmit?: (text: string) => void;
  /** Callback khi nội dung thay đổi. */
  onChange?: (text: string) => void;
  /** Vô hiệu hóa nút gửi. */
  disableSubmit?: boolean;
  /** Chiều rộng editor (số cột). */
  width?: number;
  /** Callback khi phím bấm được xử lý (dùng cho navigation ngoài editor). */
  onKey?: (data: string, key: any) => void;
  /** Callback khi paste vào hàng đợi. */
  onQueue?: (text: string) => void;
  /** Callback khi nhấn nút mở rộng/thu gọn editor. */
  onToggleExpand?: () => void;
  /** Callback khi hành động app được kích hoạt (quit, help, v.v.). */
  onAppAction?: (action: AppAction) => void;
  /** Provider gợi ý autocomplete. */
  autocompleteProvider?: AutocompleteProvider;
  /** Số mục gợi ý tối đa hiển thị. */
  autocompleteMaxVisible?: number;
  /** Trạng thái tìm kiếm đang hoạt động. */
  searchActive?: boolean;
  /** Callback khi chiều cao editor thay đổi. */
  onHeightChange?: (height: number) => void;
  /** Callback khi tìm kiếm thay đổi. */
  onSearchChange?: (query: string) => void;
  /** Callback khi submit tìm kiếm. */
  onSearchSubmit?: () => void;
  /** Callback khi hủy tìm kiếm. */
  onSearchCancel?: () => void;
  /** Lấy cwd hiện tại cho autocomplete basePath (backend qua contract). */
  getCwd?: () => string;
  /** Lịch sử duyệt bằng mũi tên lên/xuống. */
  history?: readonly string[];
}

export type AppAction =
  | "clear"
  | "exit"
  | "suspend"
  | "escape"
  | "externalEditor"
  | "clipboardPaste"
  | "modelCycleForward"
  | "modelCycleBackward"
  | "dequeue"
  | "copyMessage"
  | "thinkingCycleForward"
  | "thinkingCycleBackward"
  | "toggleThinkingBlock"
  | "transcriptSearch";

export interface EditorState {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}

export interface EditorSnapshot extends EditorState {
  pastes: Map<number, string>;
  pasteCounter: number;
}

export interface LayoutLine {
  text: string;
  hasCursor: boolean;
  cursorPos?: number;
}

export interface VisualLine {
  logicalLine: number;
  startCol: number;
  length: number;
}

export interface TextChunk {
  text: string;
  startIndex: number;
  endIndex: number;
}

export const PASTE_MARKER_REGEX = /\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]/g;
export const PASTE_MARKER_SINGLE = /^\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]$/;
export const MAX_HISTORY = 100;
export const PASTE_MAX_LINES = 10;
export const PASTE_MAX_CHARS = 1000;
export const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function segmentsOf(text: string): string[] {
  return [...graphemeSegmenter.segment(text)].map((s) => s.segment);
}

/** Wrap một dòng thành chunk có đánh chỉ số nguồn. */
export function wordWrapLine(line: string, maxWidth: number): TextChunk[] {
  if (!line || maxWidth <= 0) return [{ text: "", startIndex: 0, endIndex: 0 }];
  if (visibleWidth(line) <= maxWidth) {
    return [{ text: line, startIndex: 0, endIndex: line.length }];
  }

  const chunks: TextChunk[] = [];
  const segments = segmentsOf(line);
  const graphemeIndex = buildGraphemeIndex(segments);
  let currentWidth = 0;
  let chunkStart = 0;
  let wrapOppIndex = -1;
  let wrapOppWidth = 0;

  const state: WrapState = { currentWidth, chunkStart, wrapOppIndex, wrapOppWidth };

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const gWidth = visibleWidth(seg);
    const charIndex = graphemeIndex[i];
    const isWs = isWhitespaceChar(seg);

    if (state.currentWidth + gWidth > maxWidth) {
      closeOverflowingLine(line, maxWidth, state, chunks, charIndex, gWidth);
    }

    if (gWidth > maxWidth) {
      // Một grapheme rộng hơn cả khung: đệ quy tách nó thành nhiều dòng.
      state.chunkStart = emitOversizedGrapheme(line, seg, charIndex, maxWidth, chunks, state);
      continue;
    }

    state.currentWidth += gWidth;
    const next = segments[i + 1];
    if (isWs && next && !isWhitespaceChar(next)) {
      state.wrapOppIndex = graphemeIndex[i + 1] ?? 0;
      state.wrapOppWidth = state.currentWidth;
    }
  }
  chunks.push({ text: line.slice(state.chunkStart), startIndex: state.chunkStart, endIndex: line.length });
  return chunks;
}

/** Trạng thái hiện tại trong vòng lặp wrap (tránh closure). */
interface WrapState {
  currentWidth: number;
  chunkStart: number;
  wrapOppIndex: number;
  wrapOppWidth: number;
}

/** Đóng dòng hiện tại khi thêm grapheme sẽ vượt maxWidth. */
export function closeOverflowingLine(
  line: string,
  maxWidth: number,
  state: WrapState,
  chunks: TextChunk[],
  charIndex: number,
  gWidth: number,
): void {
  if (state.wrapOppIndex >= 0 && state.currentWidth - state.wrapOppWidth + gWidth <= maxWidth) {
    chunks.push({ text: line.slice(state.chunkStart, state.wrapOppIndex), startIndex: state.chunkStart, endIndex: state.wrapOppIndex });
    state.chunkStart = state.wrapOppIndex;
    state.currentWidth -= state.wrapOppWidth;
  } else if (state.chunkStart < charIndex) {
    chunks.push({ text: line.slice(state.chunkStart, charIndex), startIndex: state.chunkStart, endIndex: charIndex });
    state.chunkStart = charIndex;
    state.currentWidth = 0;
  }
  state.wrapOppIndex = -1;
}

/** Đẩy một grapheme rộng hơn maxWidth thành nhiều chunk, trả về chunkStart mới. */
export function emitOversizedGrapheme(
  line: string,
  seg: string,
  charIndex: number,
  maxWidth: number,
  chunks: TextChunk[],
  state: WrapState,
): number {
  void line;
  const sub = wordWrapLine(seg, maxWidth);
  for (let j = 0; j < sub.length - 1; j++) {
    const sc = sub[j];
    chunks.push({ text: sc.text, startIndex: charIndex + sc.startIndex, endIndex: charIndex + sc.endIndex });
  }
  const last = sub[sub.length - 1];
  state.currentWidth = visibleWidth(last.text);
  state.wrapOppIndex = -1;
  return charIndex + last.startIndex;
}

/** Tạo mapping index grapheme từ các segment. */
export function buildGraphemeIndex(segments: string[]): number[] {
  const index: number[] = [];
  let offset = 0;
  for (const seg of segments) {
    index.push(offset);
    offset += seg.length;
  }
  return index;
}

/** Ngắt một dòng logic thành các dòng hiển thị. */
export function wrapLineIntoDisplay(line: string, maxWidth: number): string[] {
  if (line.length <= maxWidth) return [line];
  return wrapTextWithAnsi(line, maxWidth);
}

/** Lấy danh sách lệnh slash từ provider (duck-typing). */
export function providerCommands(
  provider: AutocompleteProvider,
): SlashCommand[] | undefined {
  const commands = (provider as unknown as { commands?: SlashCommand[] }).commands;
  return Array.isArray(commands) ? commands : undefined;
}

export interface EditorHandle {
  /** Nội dung hiển thị trong editor (chưa mở rộng paste marker). */
  getText(): string;
  /** Đặt lại nội dung (ví dụ sau khi gửi, hoặc khôi phục tin nhắn đã queue). */
  setText(text: string): void;
  /** Chèn văn bản tại con trỏ (clipboard paste, khôi phục hàng đợi). */
  insert(text: string): void;
  /** Vị trí con trỏ (0-based) trong chuỗi nhiều dòng. */
  getCursor(): number;
  /** Thêm vào lịch sử duyệt bằng mũi tên lên/xuống. */
  addToHistory(text: string): void;
}

export const APP_ACTION_KEYS: Record<string, AppAction> = {
  "ctrl+c": "clear",
  "ctrl+d": "exit",
  "ctrl+z": "suspend",
  escape: "escape",
  "ctrl+g": "externalEditor",
  "ctrl+v": "clipboardPaste",
  "ctrl+p": "modelCycleForward",
  "ctrl+n": "modelCycleBackward",
  "ctrl+o": "dequeue",
  "ctrl+y": "copyMessage",
  "ctrl+shift+p": "thinkingCycleForward",
  "ctrl+shift+n": "thinkingCycleBackward",
  "ctrl+shift+t": "toggleThinkingBlock",
  "ctrl+shift+f": "transcriptSearch",
};
