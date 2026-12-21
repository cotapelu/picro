/**
 * Shared context-usage model + formatting.
 *
 * Three surfaces used to render the same number with three different rules
 * (Ink Footer: always 1 decimal; controller status: 1 decimal only below 1%;
 * /debug: always integer), so `68.4%` showed up as "68.4%" / "68%" / "68%"
 * depending on where you looked. Keep the type and the formatting in one place
 * so every surface reports the same number the same way.
 */

/** Actual or estimated context occupancy of the last LLM request. */
export interface ContextUsage {
  tokens: number;
  contextWindow: number;
  percent: number;
}

/**
 * Build a ContextUsage, or `undefined` when there is nothing meaningful to show.
 * Returns undefined for non-positive tokens or a non-positive window so callers
 * can fall back to their placeholder instead of rendering 0% or NaN.
 */
export function computeContextUsage(
  tokens: number | undefined | null,
  contextWindow: number | undefined | null,
): ContextUsage | undefined {
  if (tokens === null || tokens === undefined || tokens <= 0) return undefined;
  if (contextWindow === null || contextWindow === undefined || contextWindow <= 0) return undefined;
  return { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
}

/**
 * Canonical context-percent rendering: one decimal below 10%, integer above.
 *
 * Below 10% the sub-integer part is the information (0% vs 0.5% vs 1.5% tell
 * you whether context is being spent at all); at higher usage it is noise and
 * the integer is easier to scan.
 */
export function formatContextPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "0%";
  if (percent < 10) return `${Math.round(percent * 10) / 10}%`;
  return `${Math.round(percent)}%`;
}

/** `1234/200000` */
export function formatTokensUsage(usage: Pick<ContextUsage, "tokens" | "contextWindow">): string {
  return `${usage.tokens}/${usage.contextWindow}`;
}

/** `1234/200000 (1.5%)` — single source of truth for the /debug line. */
export function formatContextUsageLine(usage: ContextUsage): string {
  return `${formatTokensUsage(usage)} (${formatContextPercent(usage.percent)})`;
}