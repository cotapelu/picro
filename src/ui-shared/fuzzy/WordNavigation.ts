// WordNavigation - di chuyển con trỏ theo từ
// Bắt chước nguyên tắc pi-tui word-navigation.ts:
//   - Bỏ qua khoảng trắng, dừng ở ranh giới từ/dấu câu kế tiếp
//   - Tôn trọng ranh giới dấu câu ASCII bên trong từ
// Port sang TSX riêng, khon copy code truc iep.

import { isWhitespaceChar, PUNCTUATION_REGEX } from "./TextPredicates.js";

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

type WordSegment = { segment: string; isWordLike?: boolean };

function skipWhitespaceBackward(
  segments: WordSegment[],
  newCursor: number,
): { segments: WordSegment[]; newCursor: number } {
  while (
    segments.length > 0 &&
    isWhitespaceChar(segments[segments.length - 1]?.segment ?? "")
  ) {
    newCursor -= segments.pop()?.segment.length ?? 0;
  }
  return { segments, newCursor };
}

function handleWordLikeBackward(
  last: WordSegment,
  newCursor: number,
): number {
  const matches = [...last.segment.matchAll(new RegExp(PUNCTUATION_REGEX, "g"))];
  if (matches.length <= 0) {
    return newCursor - last.segment.length;
  }
  const lastMatch = matches[matches.length - 1];
  const matchedText = lastMatch?.[0];
  if (lastMatch === undefined || matchedText === undefined) {
    return newCursor - last.segment.length;
  }
  return newCursor - (last.segment.length - (lastMatch.index + matchedText.length));
}

function skipNonWordLikeBackward(
  segments: WordSegment[],
  newCursor: number,
): number {
  while (
    segments.length > 0 &&
    segments[segments.length - 1]?.isWordLike !== true &&
    !isWhitespaceChar(segments[segments.length - 1]?.segment ?? "")
  ) {
    newCursor -= segments.pop()?.segment.length ?? 0;
  }
  return newCursor;
}

export function findWordBackward(text: string, cursor: number): number {
  if (cursor <= 0) return 0;
  const from = Math.min(cursor, text.length);

  const before = text.slice(0, from);
  const segments: WordSegment[] = [...wordSegmenter.segment(before)];
  let newCursor = from;

  const { segments: remaining, newCursor: afterSkip } = skipWhitespaceBackward(segments, newCursor);
  newCursor = afterSkip;
  if (remaining.length === 0) return newCursor;

  const last = remaining[remaining.length - 1];
  if (!last) return newCursor;
  if (last.isWordLike === true) {
    return handleWordLikeBackward(last, newCursor);
  }
  return skipNonWordLikeBackward(remaining, newCursor);
}

function skipWhitespaceForward(
  iterator: Iterator<WordSegment>,
  newCursor: number,
): { newCursor: number; next: IteratorResult<WordSegment> } {
  let next: IteratorResult<WordSegment> = iterator.next();
  while (!next.done && isWhitespaceChar(next.value.segment)) {
    newCursor += next.value.segment.length;
    next = iterator.next();
  }
  return { newCursor, next };
}

export function findWordForward(text: string, cursor: number): number {
  if (cursor >= text.length) return text.length;

  const after = text.slice(cursor);
  const iterator = wordSegmenter.segment(after)[Symbol.iterator]() as Iterator<WordSegment>;
  let newCursor = cursor;

  const { newCursor: afterSkip, next } = skipWhitespaceForward(iterator, newCursor);
  newCursor = afterSkip;
  if (next.done === true) return newCursor;

  if (next.value.isWordLike === true) {
    newCursor += new RegExp(PUNCTUATION_REGEX).exec(next.value.segment)?.index ?? next.value.segment.length;
    return newCursor;
  }

  let current: IteratorResult<WordSegment> = next;
  while (current.done !== true && current.value.isWordLike !== true && !isWhitespaceChar(current.value.segment)) {
    newCursor += current.value.segment.length;
    current = iterator.next();
  }
  return newCursor;
}
