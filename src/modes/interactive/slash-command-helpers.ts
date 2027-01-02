// SPDX-License-Identifier: Apache-2.0
/**
 * Pure helpers for slash-command overlay requests.
 * Extracted from InteractiveController to reduce God Object size.
 * All functions are side-effect free: they build and return OverlayRequest
 * objects (or null), leaving side effects (addToast, requestOverlay) to the
 * controller.
 */

import type { ChatMessageLike, OverlayRequest } from './types.js';

/** Số ký tự tối đa hiển thị cho mỗi dòng lịch sử lệnh. */
const HISTORY_PREVIEW_MAX_CHARS = 60;

/** Số tin nhắn gần nhất hiển thị trong lịch sử lệnh. */
const HISTORY_RECENT_COUNT = 10;

/**
 * Build overlay request for /tree command.
 * Returns null when the tree is empty (controller should show a toast instead).
 */
export function buildTreeOverlayRequest(
  tree: readonly unknown[] | undefined | null,
  leafId: string | null | undefined
): OverlayRequest | null {
  const entries = tree ?? [];
  if (entries.length === 0) return null;
  return {
    kind: 'tree',
    props: { tree: entries, currentLeafId: leafId ?? null },
  };
}

/**
 * Build overlay request for /fork command.
 * Returns null when there are no user messages to fork.
 */
export function buildForkOverlayRequest(
  messages: readonly unknown[]
): OverlayRequest | null {
  if (messages.length === 0) return null;
  const last = messages[messages.length - 1];
  const initialSelectedId = hasEntryId(last) ? last.entryId : undefined;
  return {
    kind: 'fork',
    props: {
      messages,
      initialSelectedId,
    },
  };
}

/** Type guard: x là object có key entryId kiểu string. */
function hasEntryId(x: unknown): x is { entryId: string } {
  if (x === null || typeof x !== 'object') return false;
  const record = x as Record<string, unknown>;
  return typeof record['entryId'] === 'string';
}

/**
 * Build overlay request for /trust command.
 */
export function buildTrustOverlayRequest(): OverlayRequest {
  return { kind: 'trust', props: {} };
}

/**
 * Build overlay request for /help command.
 */
export function buildHelpOverlayRequest(): OverlayRequest {
  return { kind: 'help' };
}

/**
 * Build formatted command-history text from the last 10 messages.
 * Pure: returns string only, side effect (addToast) stays in controller.
 */
export function buildHistoryText(messages: readonly ChatMessageLike[]): string {
  if (messages.length === 0) return 'No command history';
  let msg = 'Command history:\n';
  const recent = messages.slice(-HISTORY_RECENT_COUNT);
  for (const m of recent) {
    const role =
      m.role === 'user' ? '>' : m.role === 'assistant' ? '<' : '!';
    const content =
      typeof m.content === 'string' ? m.content : String(m.content || '');
    msg += `  ${role} ${content.slice(0, HISTORY_PREVIEW_MAX_CHARS)}${content.length > HISTORY_PREVIEW_MAX_CHARS ? '...' : ''}\n`;
  }
  return msg;
}
