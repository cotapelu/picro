// removeGrapheme — tách từ component TextInput.tsx (logic thuần).

/** Tách chuỗi theo grapheme để con trỏ không cắt giữa ký tự. */
export function toGraphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return [...seg.segment(text)].map((s) => s.segment);
  }
  // eslint-disable-next-line typescript/no-misused-spread
  return [...text];
}

/**
 * Remove one grapheme from `text`, either side of `cursor`.
 *
 * Backward removal (Backspace) deletes the grapheme ending at the cursor;
 * forward removal (Delete) deletes the grapheme starting at the cursor. Ink
 * reports both keys, and treating `key.delete` as a second Backspace made the
 * Delete key erase the character before the cursor instead of after it.
 */
export function removeGrapheme(
  text: string,
  cursor: number,
  direction: "backward" | "forward",
): { text: string; cursor: number } {
  if (direction === "backward") {
    if (cursor <= 0) return { text, cursor };
    const remove = toGraphemes(text.slice(0, cursor)).at(-1)?.length ?? 1;
    const start = Math.max(0, cursor - remove);
    return { text: text.slice(0, start) + text.slice(cursor), cursor: start };
  }
  if (cursor >= text.length) return { text, cursor };
  const remove = toGraphemes(text.slice(cursor))[0]?.length ?? 1;
  return { text: text.slice(0, cursor) + text.slice(cursor + remove), cursor };
}