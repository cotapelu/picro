// SPDX-License-Identifier: Apache-2.0
/**
 * Pure helpers for AgentLoop execution.
 * Extracted from agent-loop.ts to reduce God Object size.
 * All functions are side-effect free and do not depend on class instance state.
 */

import type { ConversationTurn, ToolResult } from "./types.js";

/**
 * Combine multiple AbortSignals into one. If any input signal aborts, the
 * returned signal aborts. Returns a fresh signal when no valid inputs.
 */
export function combineSignals(
  ...signals: (AbortSignal | undefined)[]
): AbortSignal {
  const validSignals = signals.filter((s): s is AbortSignal => Boolean(s));
  if (validSignals.length === 0) {
    const controller = new AbortController();
    return controller.signal;
  }
  if (validSignals.length === 1) {
    return validSignals[0];
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const s of validSignals) {
    if (s.aborted) {
      controller.abort();
      break;
    }
    s.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}

/** Extract plain text from a ToolResult (error message or text blocks). */
export function getResultText(result: ToolResult): string {
  if ("error" in result) return result.error;
  const successful = result;
  if (typeof successful.content === "string") return successful.content;
  return successful.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/** Convert conversation turns to plain text (text blocks only). */
export function turnsToText(turns: readonly ConversationTurn[]): string {
  const parts: string[] = [];
  for (const turn of turns) {
    for (const block of turn.content) {
      if (block.type === "text") {
        parts.push(block.text);
      }
    }
  }
  return parts.join("\n");
}
