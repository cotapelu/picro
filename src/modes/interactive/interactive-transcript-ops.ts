// SPDX-License-Identifier: Apache-2.0

/**
 * Transcript message operations extracted from interactive-controller-base.ts
 * (iteration 131 slice 2b-1 — God Object split, flat-module pattern iter 129/130).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors (reassigned
 * fields via get/set pairs; in-place maps/sets passed by reference). Pure
 * functions (message converters, summarizers, text extractors) take no deps.
 * Event handlers still live in Base (slice 2b-2 moves them here as callers
 * import these ops).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { TranscriptItem } from './types.js';
import type { TextContent, ThinkingContent } from '../../llm/types.js';
import { convertSessionMessagePure } from './interactive-pure-helpers.js';
// Type-only import (erased at runtime — no value cycle): ChatMessage defined+exported by base.
import type { ChatMessage } from './interactive-controller-base.js';

type ChatMessageRaw = { role?: unknown; content?: unknown; timestamp?: unknown; stopReason?: unknown };

const TRUNCATE_MIDDLE_MAX = 60;
const MSG_ID_PREVIEW_LEN = 8;
const TOOL_PREVIEW_MAX_LEN = 80;
const MAX_THINKING_IN_MEMORY_CHARS = 100_000;

export interface TranscriptDeps {
  runtime: AgentSessionRuntimeInterface;
  getMessages: () => ChatMessage[];
  setMessages: (m: ChatMessage[]) => void;
  getTranscriptCache: () => TranscriptItem[] | null;
  setTranscriptCache: (c: TranscriptItem[] | null) => void;
  transcriptItemCache: Map<string, TranscriptItem>;
  dirtyMessageIds: Set<string>;
  pendingToolIds: Set<string>;
  thinkingById: Map<string, string>;
  getMsgSeq: () => number;
  setMsgSeq: (n: number) => void;
  /** ++this.msgSeq semantics: increment và trả về giá trị mới. */
  nextMsgSeq: () => number;
  getHistory: () => string[];
  setHistory: (h: string[]) => void;
  getOnMessageCallback: () => ((messages: ChatMessage[]) => void) | null;
}

  /**
   * Đọc tin nhắn của phiên hiện tại vào transcript.
   * Gọi khi khởi tạo và sau mỗi lần chuyển/tạo phiên.
   */
export function loadTranscriptFromSession(deps: TranscriptDeps, ): void {
    const session = deps.runtime.session;
    const raw = resolveSessionMessages(session);
    const loaded: ChatMessage[] = [];
    for (const message of raw) {
      const converted = convertSessionMessage(message, loaded.length);
      if (converted) loaded.push(converted);
    }
    deps.setMessages(loaded);
    resetTranscriptCaches(deps, );
    emitMessages(deps, );
    deps.setHistory(buildUserHistory(loaded));
  }

export function resolveSessionMessages(session: { messages?: unknown; state?: { messages?: unknown } }): ChatMessageRaw[] {
    const raw = Array.isArray(session?.messages)
      ? session.messages
      : Array.isArray(session?.state?.messages)
        ? session.state.messages
        : [];
    return raw as ChatMessageRaw[];
  }

export function convertSessionMessage(message: unknown, index: number): ChatMessage | null {
    return convertSessionMessagePure(message, index, MSG_ID_PREVIEW_LEN);
  }

export function buildUserHistory(loaded: ChatMessage[]): string[] {
    return loaded
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .reverse();
  }

  /** Phát lại danh sách tin nhắn cho view. */
export function emitMessages(deps: TranscriptDeps, ): void {
    deps.setTranscriptCache(null);
    deps.getOnMessageCallback()?.(deps.getMessages());
  }

  /** Thêm tin nhắn trợ lý rỗng, trả về id để stream cập nhật. */
export function addAssistantMessage(deps: TranscriptDeps, text: string): string {
    const id = `msg-${Date.now()}-${deps.nextMsgSeq()}`;
    deps.getMessages().push({ id, role: 'assistant', content: text, timestamp: Date.now() });
    emitMessages(deps, );
    return id;
  }

export function addUserMessage(deps: TranscriptDeps, text: string): void {
    const message: ChatMessage = {
      // msgSeq: cùng millisecond vẫn duy nhất id (trùng key = mất tin trên UI).
      id: `msg-${Date.now()}-${deps.nextMsgSeq()}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
    };
    deps.getMessages().push(message);
    emitMessages(deps, );
  }

  /** Ghi một dòng hệ thống vào transcript (lỗi/termination không biến mất như toast). */
export function addSystemMessage(deps: TranscriptDeps, text: string): void {
    deps.getMessages().push({
      id: `sys-${Date.now()}-${deps.getMessages().length}`,
      role: 'system',
      content: text,
      timestamp: Date.now(),
    });
    emitMessages(deps, );
  }

  /** Cập nhật nội dung một message theo id. */
export function updateMessage(deps: TranscriptDeps, id: string, text: string): void {
    const found = deps.getMessages().find((m) => m.id === id);
    if (!found) return;
    if (found.content === text) return;
    found.content = text;
    deps.dirtyMessageIds.add(found.id);
    emitMessages(deps, );
  }

  /** Id của message trợ lý cuối cùng (fallback khi streamingId đã mất). */
export function findLastAssistantId(messages: ChatMessage[]): string | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role === 'assistant') return m.id;
    }
    return undefined;
  }

  /** Gán thinking cho một message id. */
export function attachThinking(deps: TranscriptDeps, id: string, thinking: string): void {
    if (!thinking) return;
    // Giữ bộ nhớ bounded: khi thinking quá lớn, nén phần đầu, giữ phần cuối.
    if (thinking.length > MAX_THINKING_IN_MEMORY_CHARS) {
      thinking = thinking.slice(-MAX_THINKING_IN_MEMORY_CHARS);
    }
    // Không đổi thì khỏi báo view; nhưng MỖI lần reasoning đổi phải báo, nếu
    // không khối thinking sẽ không hiện lúc stream: với model lý luận, thinking
    // đến trước và text sau, `textOfMessage` lúc đó vẫn rỗng nên `updateMessage`
    // no-op → không có `emitMessages()` → App không refresh → chẳng thấy gì.
    if (deps.thinkingById.get(id) === thinking) return;
    deps.thinkingById.set(id, thinking);
    // Item assistant đọc thinking từ thinkingById → phải đánh dấu dirty
    // để buildTranscriptItem rebuild dòng này.
    deps.dirtyMessageIds.add(id);
    emitMessages(deps, );
  }

  /** Gộp text từ một message (chuỗi hoặc mảng block). */
export function textOfMessage(message: { role: string; content?: string | unknown[] }): string {
    const content = message?.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .filter((c): c is TextContent => typeof c === 'object' && c !== null && 'type' in c && c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n');
  }

  /** Gộp thinking từ một message (mảng block). */
export function thinkingOfMessage(message: { role: string; content?: string | unknown[] }): string {
    const content = message?.content;
    if (!Array.isArray(content)) return "";
    const parts: string[] = [];
    for (const block of content) {
      if (
        typeof block === 'object' &&
        block !== null &&
        'type' in block &&
        block.type === 'thinking' &&
        typeof (block as ThinkingContent).thinking === 'string' &&
        (block as ThinkingContent).thinking.trim()
      ) {
        parts.push((block as ThinkingContent).thinking.trim());
      }
    }
    return parts.join("\n\n");
  }

  /** Đảm bảo có một message mô tả tool call (một lần mỗi toolCallId). */
export function ensureToolMessage(deps: TranscriptDeps, toolCallId: string, toolName: string, args: unknown): string {
    const existing = deps.getMessages().find((m) => m.id === `tool-${toolCallId}`);
    if (existing) {
      // Tham số streaming có thể đến thêm: cập nhật nếu phong phú hơn.
      if (existing.tool && args && Object.keys(args).length > Object.keys(existing.tool.args ?? {}).length) {
        existing.tool.args = args as Record<string, unknown>;
        deps.dirtyMessageIds.add(existing.id);
        emitMessages(deps, );
      }
      return toolCallId;
    }
    deps.pendingToolIds.add(toolCallId);
    deps.getMessages().push({
      id: `tool-${toolCallId}`,
      role: 'tool',
      content: formatToolCall(toolName, args),
      timestamp: Date.now(),
      tool: { name: toolName, args: (args ?? {}) as Record<string, unknown>, partial: true },
    });
    emitMessages(deps, );
    return toolCallId;
  }

export function ensureToolCallMessages(deps: TranscriptDeps, message: { role: string; content?: unknown[] }): void {
    for (const rawContent of message?.content ?? []) {
      const content = rawContent as { type?: unknown; id?: string; name?: string; arguments?: unknown } | undefined;
      if (content?.type === 'toolCall') {
        if (content.id && typeof content.name === 'string') {
          ensureToolMessage(deps, content.id, content.name, content.arguments);
        }
      }
    }
  }

  /**
   * Đóng mọi tool row đang pending (không bao giờ nhận được tool_execution_end)
   * thành lỗi. Dùng khi dòng stream bị cắt (abort/error/truncation) — nếu không,
   * row ○ treo vĩnh viễn và người dùng tưởng agent vẫn đang chạy.
   */
export function closeOrphanToolRows(deps: TranscriptDeps, reason: string): void {
    if (deps.pendingToolIds.size === 0) return;
    for (const id of [...deps.pendingToolIds]) {
      updateToolMessage(deps, 
        id,
        { content: [{ type: 'text', text: `Tool call abandoned: ${reason}` }] },
        { isError: true },
      );
    }
    deps.pendingToolIds.clear();
  }

  /** Cập nhật kết quả tool call vào message tương ứng. */
export function updateToolMessage(deps: TranscriptDeps, 
    toolCallId: string,
    result: any,
    options?: { isError?: boolean; durationMs?: number },
  ): void {
    const found = deps.getMessages().find((m) => m.id === `tool-${toolCallId}`);
    if (!found) return;
    const isError = options?.isError ?? false;
    const text = textOfToolResult(result);
    const summary = buildToolSummary(found, text, isError);
    applyToolResult(deps, found, text, isError, options);
    if (found.content === summary) return;
    found.content = summary;
    emitMessages(deps, );
  }

  /** Dựng chuỗi tóm tắt hiển thị cho tool result (dùng cho view cũ). */
export function buildToolSummary(
    found: ChatMessage,
    text: string,
    isError: boolean,
  ): string {
    if (text) {
      return `${isError ? '✗' : '✓'} ${truncateMiddle(text, TOOL_PREVIEW_MAX_LEN)}`;
    }
    return formatToolCall(found.tool?.name ?? 'tool', found.tool?.args);
  }

  /** Áp dụng kết quả tool vào struct `found.tool`. */
export function applyToolResult(deps: TranscriptDeps, 
    found: ChatMessage,
    text: string,
    isError: boolean,
    options?: { isError?: boolean; durationMs?: number },
  ): void {
    deps.dirtyMessageIds.add(found.id);
    if (found.tool) {
      found.tool.output = text || found.tool.output || '';
      found.tool.isError = isError;
      found.tool.partial = options === undefined ? (found.tool.partial ?? true) : false;
      if (options?.durationMs !== undefined) found.tool.durationMs = options.durationMs;
    } else {
      found.tool = {
        name: 'tool',
        args: {},
        output: text,
        isError,
        durationMs: options?.durationMs,
        partial: options === undefined,
      };
    }
  }

  /** Xóa cache transcript khi mảng messages bị thay thế toàn bộ. */
export function resetTranscriptCaches(deps: TranscriptDeps, ): void {
    deps.setTranscriptCache(null);
    deps.transcriptItemCache.clear();
    deps.dirtyMessageIds.clear();
  }

/** Gộp text từ kết quả tool (chuỗi hoặc mảng block). */
function textOfToolResult(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  const content = (result as { content?: unknown }).content ?? result;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c): c is { type?: unknown; text?: unknown } => c?.type === 'text')
    .map((c: { text?: unknown }) => (typeof c?.text === 'string' ? c.text : ''))
    .join('\n');
}

/** Mô tả gọn một tool call cho transcript. */
function formatToolCall(name: string, args: unknown): string {
  const record = (args ?? {}) as Record<string, unknown>;
  const pick = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
  };
  const detail =
    pick(['command', 'cmd']) ??
    pick(['path', 'file_path', 'filePath']) ??
    pick(['pattern', 'query']) ??
    pick(['url']);
  return detail ? `⚙ ${name}: ${truncateMiddle(detail)}` : `⚙ ${name}`;
}

/** Cắt giữa chuỗi dài để vừa một dòng transcript. */
function truncateMiddle(text: string, max = TRUNCATE_MIDDLE_MAX): string {
  const flat = text.replace(/[\n\t]+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const half = Math.floor((max - 1) / 2);
  return `${flat.slice(0, half)}…${flat.slice(flat.length - half)}`;
}
