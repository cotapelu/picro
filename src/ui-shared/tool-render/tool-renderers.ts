// Renderers cho từng tool (pi-mono: ToolDefinition.renderCall / renderResult).
//
// Bản cũ chỉ có một fallback "tên + JSON" nên MỌI tool hiện như nhau: `read`
// không thấy đường dẫn, `bash` không thấy lệnh, `edit` không thấy diff. Ở đây mỗi
// tool có cách hiện riêng, sát với pi-mono nhưng viết bằng TSX riêng.

import { formatToolCallWithArgs } from "./tool-call-format.js";

export interface ToolRenderContext {
  args: unknown;
  toolCallId: string;
  executionStarted: boolean;
  argsComplete: boolean;
  isPartial: boolean;
  expanded: boolean;
  showImages: boolean;
  isError: boolean;
  durationMs?: number;
  outputPad: number;
}

export interface ToolRenderers {
  renderCall?: (args: unknown, theme: unknown, context: ToolRenderContext, toolName?: string) => string;
  renderResult?: (
    result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; details?: unknown },
    options: { expanded: boolean; isPartial: boolean },
    theme: unknown,
    context: ToolRenderContext,
  ) => string;
}

/**
 * Lấy chuỗi an toàn từ args. Key THIẾU (null/undefined) phải trả null — không
 * trả "" — để các fallback alias `str(a) ?? str(b) ?? ""` bên dưới hoạt động.
 * (Bug cũ: trả "" ⇒ `??` không bao giờ rơi sang alias `file_path`/`old_string`…)
 */
function str(value: unknown): string | null {
  if (typeof value === "string") return value;
  return null;
}

/** Thay tab bằng 3 space để khỏi phá bố cục cột. */

/** Số hữu hạn từ unknown (chuỗi số hoặc number), không thì undefined. */
function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

/** Key đầu tiên trong record có giá trị string. */
function firstStr(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = str(record[key]);
    if (value !== null) return value;
  }
  return null;
}

/** Khoảng dòng `:start-end` cho read/read_file. */
function lineRange(offset: unknown, limit: unknown): string {
  const offsetMissing = offset === null || offset === undefined;
  const limitMissing = limit === null || limit === undefined;
  if (offsetMissing && limitMissing) return "";
  const start = offsetMissing ? 1 : finiteNumber(offset);
  if (start === undefined) return "";
  if (limitMissing) return `:${start}`;
  const count = finiteNumber(limit);
  if (count === undefined) return `:${start}`;
  return `:${start}-${start + count - 1}`;
}

/** Ghép text từ kết quả tool. */
function textOf(result: ToolRenderers extends never ? never : { content: Array<{ type: string; text?: string }> }): string {
  return (result.content ?? [])
    .filter((c) => c?.type === "text" && c.text)
    .map((c) => c.text ?? "")
    .join("\n");
}

/** read: hiện đường dẫn + dải dòng. */
const read: ToolRenderers = {
  renderCall: (args) => {
    const filePath = str((args as Record<string, unknown>)?.["path"]) ?? str((args as Record<string, unknown>)?.["file_path"]) ?? "";
    const range = lineRange((args as Record<string, unknown>)?.["offset"], (args as Record<string, unknown>)?.["limit"]);
    return formatToolCallWithArgs(`read ${filePath || ""}${range}`, undefined, undefined, false);
  },
};

/** write: đường dẫn + số dòng nội dung. */
const write: ToolRenderers = {
  renderCall: (args) => {
    const filePath = str((args as Record<string, unknown>)?.["path"]) ?? str((args as Record<string, unknown>)?.["file_path"]) ?? "";
    const content = str((args as Record<string, unknown>)?.["content"]) ?? "";
    const lines = content ? content.split("\n").length : 0;
    return formatToolCallWithArgs(`write ${filePath || ""}${lines ? ` (${lines} lines)` : ""}`, undefined, undefined, false);
  },
};

/** edit: file + old→new (dạng gọn). */
const edit: ToolRenderers = {
  renderCall: (args) => {
    const record = (args ?? {}) as Record<string, unknown>;
    const filePath = firstStr(record, ["path", "file_path"]) ?? "";
    const oldText = firstStr(record, ["old_text", "oldText", "old_string"]) ?? "";
    const newText = firstStr(record, ["new_text", "newText", "new_string"]) ?? "";
    return formatToolCallWithArgs(`edit ${filePath || ""}`, { old_text: oldText, new_text: newText }, undefined, false);
  },
  renderResult: (result, _options) => {
    const diff = (result as { details?: { diff?: string } })?.details?.diff;
    if (typeof diff === "string" && diff.trim()) return diff;
    return textOf(result);
  },
};

/** bash: hiện lệnh với prompt shell `$: ` cho dễ nhận diện. */
const bash: ToolRenderers = {
  renderCall: (args) => {
    const record = (args ?? {}) as Record<string, unknown>;
    const command = str(record["command"]) ?? str(record["cmd"]) ?? "";
    return `$: ${command}`;
  },
};

/** Cờ hiển thị cho tool tìm kiếm (`-r`, `-a`). */
function searchFlags(record: Record<string, unknown>): string {
  const flags: string[] = [];
  if (record["recursive"] === true) flags.push("-r");
  if (record["includeHidden"] === true) flags.push("-a");
  return flags.length > 0 ? ` ${flags.join(" ")}` : "";
}

/** grep/glob/find/ls: hiện pattern/thư mục. */
const search: ToolRenderers = {
  renderCall: (args, _theme, _context, toolName) => {
    const record = (args ?? {}) as Record<string, unknown>;
    const pattern = firstStr(record, ["pattern", "query", "glob"]) ?? "";
    const path = firstStr(record, ["path", "directory", "dir"]) ?? ".";
    const name = toolName ?? "";
    const flagStr = searchFlags(record);
    const header = pattern ? `${name}${flagStr} ${pattern} ${path}` : `${name}${flagStr} ${path}`;
    return formatToolCallWithArgs(header, undefined, undefined, false);
  },
};

/** Bảng tra: tool name → renderers. */
const RENDERERS: Record<string, ToolRenderers> = {
  read,
  "read-file": read,
  read_file: read,
  view: read,
  write,
  "write-file": write,
  write_file: write,
  edit,
  "edit-file": edit,
  edit_file: edit,
  multiedit: edit,
  bash,
  shell: bash,
  execute_bash: bash,
  grep: search,
  glob: search,
  find: search,
  ls: search,
  list: search,
};

/** Lấy renderers cho một tool (undefined → fallback chung). */
export function getToolRenderers(toolName: string): ToolRenderers | undefined {
  return RENDERERS[toolName];
}

/** Xuất để test/extension có thể mở rộng. */
export const toolRenderers: Record<string, ToolRenderers> = RENDERERS;
