// Interactive pure helpers — side-effect free, không phụ thuộc instance state.
import type { OverlayRequest } from './types.js';
import type { ChatMessage } from './interactive-controller.js';

const TRUNCATE_MIDDLE_MAX = 60;

/** Cắt giữa chuỗi dài để vừa một dòng transcript. */
export function truncateMiddle(text: string, max = TRUNCATE_MIDDLE_MAX): string {
  const flat = text.replace(/[\n\t]+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const half = Math.floor((max - 1) / 2);
  return `${flat.slice(0, half)}…${flat.slice(flat.length - half)}`;
}

/** Gộp text từ kết quả tool (chuỗi hoặc mảng block). */
export function textOfToolResult(result: any): string {
  if (!result) return '';
  const content = result.content ?? result;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c: any) => c?.type === 'text')
    .map((c: any) => c?.text ?? '')
    .join('\n');
}

/** Mô tả gọn một tool call cho transcript. */
export function formatToolCall(name: string, args: unknown): string {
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

/** Ánh xạ loại overlay sang loại modal cũ (giữ tương thích getModal()). */
export function modalTypeForOverlay(kind: OverlayRequest['kind']): string {
  switch (kind) {
    case 'model':
      return 'model-selector';
    case 'session':
      return 'session-selector';
    case 'settings':
      return 'settings';
    case 'theme':
      return 'theme-selector';
    case 'thinking':
      return 'thinking';
    case 'help':
      return 'help';
    case 'login':
      return 'login';
    default:
      return 'none';
  }
}

/** Gộp text từ một message (chuỗi hoặc mảng block). */
export function textOfMessage(message: any): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c: any) => c?.type === 'text')
    .map((c: any) => c?.text ?? '')
    .join('\n');
}

/** Whether the message role is one of the known session roles. */
function isKnownRole(role: unknown): role is 'user' | 'assistant' | 'system' | 'tool' {
  return role === 'user' || role === 'assistant' || role === 'system' || role === 'tool';
}

/** Extract the joined text of message content (blocks or scalar). */
function messageContentText(content: unknown): string {
  if (!Array.isArray(content)) return String(content ?? '');
  return content
    .filter((c) => (c as { type?: unknown } | null | undefined)?.type === 'text')
    .map((c) => String((c as { text?: unknown })?.text ?? ''))
    .join('\n');
}

/** Chuyển session message (dạng thô) thành ChatMessage cho controller. Pure. */
export function convertSessionMessagePure(
  message: unknown,
  index: number,
  idPreviewLen: number,
): ChatMessage | null {
  const m = message as { role?: unknown; content?: unknown; timestamp?: unknown; stopReason?: unknown } | null;
  if (!m) return null;
  const role = m.role;
  if (!isKnownRole(role)) return null;
  const text = messageContentText(m.content);
  if (!text.trim()) return null;
  return {
    id: `msg-${index}-${text.length}-${text.slice(0, idPreviewLen)}`,
    role,
    content: text,
    timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
    ...(role === 'assistant' ? { stopReason: String(m.stopReason ?? 'stop') } : {}),
  };
}
