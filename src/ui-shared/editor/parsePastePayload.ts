// parsePastePayload — tách từ component Editor.tsx (logic thuần).
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Extract the payload of a bracketed-paste block, or null when `data` is not one.
 *
 * Terminal.ts enables bracketed paste and forwards a paste as
 * "\x1b[200~<content>\x1b[201~", which reaches useInput verbatim. That data
 * begins with ESC (0x1B), so any "is this printable input" check rejects it -
 * the paste used to be dropped on the floor.
 */
export function parsePastePayload(data: string): string | null {
  const start = data.indexOf(PASTE_START);
  if (start === -1) return null;
  const contentStart = start + PASTE_START.length;
  const end = data.indexOf(PASTE_END, contentStart);
  // A missing end marker previously made slice(start, -1) silently drop the last
  // character of the payload; treat everything after the start marker as content.
  return end === -1 ? data.slice(contentStart) : data.slice(contentStart, end);
}