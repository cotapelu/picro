/**
 * Shared head+tail text truncation.
 *
 * Tool results pass through two truncation layers — ToolExecutor (bounds session
 * history) and the LLM provider (bounds the actual request). They used to carry
 * two separate copies of this logic with *different* shapes: the executor kept
 * head-only, the provider kept head+tail. That composed badly — the provider's
 * "keep the tail" half had nothing left to keep, because the executor had already
 * discarded the original tail. One function, one shape, both layers.
 */

/** Default split: 70% head / 30% tail of the retained budget. */
export const DEFAULT_HEAD_RATIO = 0.7;

/** Marker inserted between the retained head and tail. */
const MARKER = '… [tool output truncated: omitted %d chars] …';

export interface TruncationResult {
  /** Text to use in place of the original (identical when nothing was cut). */
  text: string;
  /** Characters dropped from the middle. 0 when nothing was cut. */
  omitted: number;
  /** Whether truncation happened at all. */
  truncated: boolean;
}

/**
 * Keep the first `maxChars * headRatio` and the last `maxChars * (1-headRatio)`
 * characters, joined by a marker stating how much was dropped in between.
 *
 * Keeps the head because it usually carries the answer, and the tail because
 * errors/summaries land there. Returns the input untouched when it already fits.
 */
export function truncateHeadTail(
  text: string,
  maxChars: number,
  headRatio: number = DEFAULT_HEAD_RATIO,
): TruncationResult {
  if (text.length <= maxChars) {
    return { text, omitted: 0, truncated: false };
  }
  const head = Math.floor(maxChars * headRatio);
  const tail = maxChars - head;
  const omitted = text.length - maxChars;
  return {
    text: `${text.slice(0, head)}\n\n${MARKER.replace('%d', String(omitted))}\n\n${text.slice(text.length - tail)}`,
    omitted,
    truncated: true,
  };
}