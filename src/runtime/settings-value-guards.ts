// SPDX-License-Identifier: Apache-2.0
/**
 * Type guards chuyển giá trị string từ UI (updateSetting trả `value: string`)
 * về các union type mà setter của SettingsManager expect.
 *
 * Bảng /settings chỉ cung cấp lựa chọn cố định, nhưng value đi xuống controller
 * dạng string — guard đảm bảo giá trị ngoài danh sách không được ghi vào
 * settings (trước đây type any cho phép ghi bừa).
 *
 * Shape union phải khớp inline type trong settings-manager.ts; lệch sẽ bị
 * typecheck bắt tại call-site nên không thể drift âm thầm.
 */

import type { ThinkingLevel, QueueMode, TransportType } from "../agent/types.js";

export type DoubleEscapeAction = "fork" | "tree" | "none";

const THINKING_LEVEL_VALUES: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh"];
const QUEUE_MODE_VALUES: readonly string[] = ["all", "one-at-a-time"];
const DOUBLE_ESCAPE_ACTION_VALUES: readonly string[] = ["fork", "tree", "none"];
const TRANSPORT_VALUES: readonly string[] = ["sse", "websocket", "polling"];

export function isThinkingLevel(value: string): value is ThinkingLevel {
  return THINKING_LEVEL_VALUES.includes(value);
}

export function isQueueMode(value: string): value is QueueMode {
  return QUEUE_MODE_VALUES.includes(value);
}

export function isDoubleEscapeAction(value: string): value is DoubleEscapeAction {
  return DOUBLE_ESCAPE_ACTION_VALUES.includes(value);
}

export function isTransport(value: string): value is TransportType {
  return TRANSPORT_VALUES.includes(value);
}