// Interactive status helpers — pure functions, không phụ thuộc instance state.
// Tách ra từ InteractiveController để giảm complexity của getStatus().
import type { RuntimeStatus } from './interactive-controller.js';

/** Các accessor lấy giá trị của từng trường để so sánh trạng thái. */
const STATUS_FIELDS: ReadonlyArray<(s: RuntimeStatus) => unknown> = [
  (s) => s.model,
  (s) => s.tokens,
  (s) => s.cwd,
  (s) => s.isProcessing,
  (s) => s.contextPercent,
  (s) => s.thinkingLevel,
  (s) => s.routedModel,
  (s) => s.gitBranch,
  (s) => s.sessionName,
  (s) => s.usage?.input,
  (s) => s.usage?.output,
  (s) => s.usage?.cacheRead,
  (s) => s.usage?.cacheWrite,
  (s) => s.usage?.cost,
  (s) => s.usage?.cacheHitPercent,
];

/** So sánh hai RuntimeStatus có thay đổi nội dung hay không. */
export function statusChanged(cached: RuntimeStatus | null, next: RuntimeStatus): boolean {
  if (!cached) return true;
  return STATUS_FIELDS.some((get) => get(cached) !== get(next));
}

/** Tính cache hit percent từ tokens. */
export function calculateCacheHitPercent(
  tokens: Record<string, unknown>,
  latest: number,
): number | undefined {
  const cacheRead = tokens['cacheRead'] ?? 0;
  return latest > 0 ? (Number(cacheRead) / latest) * 100 : undefined;
}

/** Xây dựng usage object từ session stats. */
export function buildUsageFromStats(stats: any): RuntimeStatus['usage'] {
  const tokens = stats?.tokens ?? {};
  const latest = latestTokenCount(tokens);
  return {
    input: tokens.input ?? 0,
    output: tokens.output ?? 0,
    cacheRead: tokens.cacheRead ?? 0,
    cacheWrite: tokens.cacheWrite ?? 0,
    cost: stats?.cost ?? 0,
    cacheHitPercent: calculateCacheHitPercent(tokens, latest),
  };
}

/** Sum the latest token counts from a stats record. */
function latestTokenCount(tokens: Record<string, unknown>): number {
  const cacheRead = typeof tokens['cacheRead'] === "number" ? tokens['cacheRead'] : 0;
  const cacheWrite = typeof tokens['cacheWrite'] === "number" ? tokens['cacheWrite'] : 0;
  return cacheRead + cacheWrite;
}
