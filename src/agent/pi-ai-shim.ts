// SPDX-License-Identifier: Apache-2.0
/**
 * Shim for pi-ai types and utilities.
 * This provides minimal implementations for runtime compatibility.
 */

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

/**
 * Shape tối thiểu isContextOverflow cần đọc: tương thích cả AssistantMessage
 * (llm) lẫn message pi-ai cũ có usage.total. Trường không có => undefined.
 */
export interface ContextOverflowProbe {
  stopReason?: string;
  usage?: { total?: number };
}

export function isContextOverflow(message: ContextOverflowProbe | undefined, contextWindow: number): boolean {
  if (!message) return false;
  if (message.stopReason === 'context_overflow') return true;
  if (message.usage && message.usage.total && message.usage.total > contextWindow) return true;
  return false;
}
