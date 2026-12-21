// TreeSelector - Helper functions
// Pure logic extracted from TreeSelector.tsx
/* eslint-disable typescript/strict-boolean-expressions */

import {
  findVisibleParent,
  extractText,
  type SessionTreeNode,
  type FlatNode,
  type ToolCallInfo,
} from "../../../ui-shared/select/flattenTree.js";
import { isMultiRoot } from "../../../ui-shared/select/isMultiRoot.js";
import {
  TREE_INDENT_MULTIPLIER,
  TREE_CONNECTOR_OFFSET,
  TREE_FOLD_ICON_CLOSED,
  TREE_FOLD_ICON_OPEN,
  TREE_SEARCH_CURSOR,
  TREE_PATH_MARKER,
  MAX_LINE_PREVIEW,
  TREE_LABEL_TIMESTAMP_THRESHOLD,
  TREE_MIN_VISIBLE_ROWS,
} from "../../../ui-shared/constants.js";

export type FilterMode = "default" | "no-tools" | "user-only" | "labeled-only" | "all";

/** Văn bản tìm kiếm được của một nút. */
export function searchableText(node: SessionTreeNode): string {
  const entry = node.entry;
  const parts: string[] = [];
  if (node.label) parts.push(node.label);
  if (entry.type === "message" && entry.message) {
    parts.push(entry.message.role ?? "");
    parts.push(extractText(entry.message.content));
    if (entry.message.role === "bashExecution" && entry.command) parts.push(entry.command);
  } else if (entry.type === "custom_message") {
    parts.push(entry.customType ?? "", extractText(entry.content));
  } else if (entry.type === "branch_summary") parts.push("tóm tắt nhánh", entry.summary ?? "");
  else if (entry.type === "compaction") parts.push("nén");
  else if (entry.type === "model_change") parts.push("mô hình", entry.modelId ?? "");
  else if (entry.type === "thinking_level_change") parts.push("suy nghĩ", entry.thinkingLevel ?? "");
  return parts.join(" ");
}

function toStringValue(value: unknown): string {
  return typeof value === "string" ? value : value === null || value === undefined ? "" : JSON.stringify(value);
}

function formatToolCall(name: string, args: Record<string, unknown>): string {
  const cmd = toStringValue(args.command).replace(/[\n\t]/g, " ").trim().slice(0, MAX_LINE_PREVIEW);
  if (name === "bash") return `[bash: ${cmd}${toStringValue(args.command).length > MAX_LINE_PREVIEW ? "..." : ""}]`;
  const path = toStringValue(args.path ?? args.file_path ?? ".");
  return `[${name}: ${path}]`;
}

/** Nhãn hiển thị của một entry. */
export function entryLabel(
  node: SessionTreeNode,
  toolCalls: Map<string, ToolCallInfo>,
  isSelected: boolean,
  theme: ReturnType<typeof import("../theme/index.js").getTheme>,
): string {
  const t = theme;
  const entry = node.entry;
  const normalize = (s: string) => s.replace(/[\n\t]/g, " ").trim();
  const bold = (s: string) => (isSelected ? t.bold(s) : s);
  let out = "";

  if (entry.type === "message" && entry.message) {
    const role = entry.message.role;
    if (role === "user") {
      out = bold(t.fg("accent", "user: ")) + normalize(extractText(entry.message.content));
    } else if (role === "assistant") {
      const text = normalize(extractText(entry.message.content));
      if (text) out = bold(t.fg("success", "assistant: ")) + text;
      else if (entry.message.stopReason === "aborted") out = bold(t.fg("success", "assistant: ")) + t.fg("muted", "(đã hủy)");
      else if (entry.message.errorMessage) out = bold(t.fg("success", "assistant: ")) + t.fg("error", normalize(entry.message.errorMessage).slice(0, MAX_LINE_PREVIEW));
      else out = bold(t.fg("success", "assistant: ")) + t.fg("muted", "(không nội dung)");
    } else if (role === "toolResult") {
      const call = entry.toolCallId ? toolCalls.get(entry.toolCallId) : undefined;
      out = call ? t.fg("muted", formatToolCall(call.name, call.arguments)) : t.fg("muted", `[${entry.toolName ?? "tool"}]`);
    } else if (role === "bashExecution") {
      out = t.fg("dim", `[bash]: ${normalize(entry.command ?? "")}`);
    } else {
      out = t.fg("dim", `[${role}]`);
    }
  } else if (entry.type === "custom_message") {
    out = t.fg("customMessageLabel", `[${entry.customType}]: `) + normalize(extractText(entry.content));
  } else if (entry.type === "compaction") {
    const tokens = Math.round((entry.tokensBefore ?? 0) / 1000);
    out = t.fg("borderAccent", `[nén: ${tokens}k token]`);
  } else if (entry.type === "branch_summary") {
    out = t.fg("warning", "[tóm tắt nhánh]: ") + normalize(entry.summary ?? "");
  } else if (entry.type === "model_change") {
    out = t.fg("dim", `[mô hình: ${entry.modelId}]`);
  } else if (entry.type === "thinking_level_change") {
    out = t.fg("dim", `[suy nghĩ: ${entry.thinkingLevel}]`);
  } else if (entry.type === "session_info") {
    out = entry.label
      ? [t.fg("dim", "[tiêu đề: "), t.fg("dim", entry.label), t.fg("dim", "]")].join("")
      : [t.fg("dim", "[tiêu đề: "), t.italic(t.fg("dim", "trống")), t.fg("dim", "]")].join("");
  } else if (entry.type === "label") {
    out = t.fg("dim", `[nhãn: ${entry.label ?? "(đã xóa)"}]`);
  } else if (entry.type === "context_edit") {
    out = t.fg("dim", `[ngữ cảnh ${entry.replacement === null ? "bỏ" : "thay"}: ${entry.targetId}]`);
  }
  return out;
}

/** Chỉ báo lọc. */
export function statusLabels(mode: FilterMode, showTime: boolean): string {
  const map: Record<FilterMode, string> = {
    default: "",
    "no-tools": " [no-tools]",
    "user-only": " [user]",
    "labeled-only": " [labeled]",
    all: " [all]",
  };
  return map[mode] + (showTime ? " [+thời gian]" : "");
}

export function computeFoldableIds(
  visible: FlatNode[],
  allFlat: FlatNode[],
): Set<string> {
  const childrenOf = new Map<string | null, string[]>([[null, []]]);
  const parentOf = new Map<string, string | null>();
  for (const flat of visible) {
    const id = flat.node.entry.id;
    const parent = findVisibleParent(allFlat, visible, id);
    parentOf.set(id, parent);
    const list = childrenOf.get(parent) ?? [];
    list.push(id);
    childrenOf.set(parent, list);
  }
  const can = new Set<string>();
  for (const [id, parent] of parentOf) {
    const children = childrenOf.get(id) ?? [];
    if (children.length === 0) continue;
    if (parent === null) {
      can.add(id);
      continue;
    }
    const siblings = childrenOf.get(parent) ?? [];
    if (siblings.length > 1) can.add(id);
  }
  return can;
}

export function filterVisibleNodes(
  allFlat: FlatNode[],
  currentLeafId: string | null,
  query: string,
  filterMode: FilterMode,
  folded: Set<string>,
): FlatNode[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const kept = allFlat.filter((flat) => {
    const entry = flat.node.entry;
    if (entry.type === "usage") return false;
    const isLeaf = entry.id === currentLeafId;
    if (entry.type === "message" && entry.message?.role === "assistant" && !isLeaf) {
      const hasText = Boolean(extractText(entry.message.content).trim());
      const err = entry.message.stopReason && entry.message.stopReason !== "stop" && entry.message.stopReason !== "toolUse";
      if (!hasText && !err) return false;
    }
    let passes: boolean;
    const isSettings =
      entry.type === "label" || entry.type === "context_edit" || entry.type === "custom" ||
      entry.type === "model_change" || entry.type === "thinking_level_change" || entry.type === "session_info";
    switch (filterMode) {
      case "user-only":
        passes = entry.type === "message" && entry.message?.role === "user";
        break;
      case "no-tools":
        passes = !isSettings && !(entry.type === "message" && entry.message?.role === "toolResult");
        break;
      case "labeled-only":
        passes = flat.node.label !== undefined;
        break;
      case "all":
        passes = true;
        break;
      default:
        passes = !isSettings;
    }
    if (!passes) return false;
    if (tokens.length > 0) {
      const text = searchableText(flat.node).toLowerCase();
      return tokens.every((token) => text.includes(token));
    }
    return true;
  });
  // Loại con cháu của nút đã gấp.
  if (folded.size === 0) return kept;
  const skip = new Set<string>();
  for (const flat of allFlat) {
    const { id, parentId } = flat.node.entry;
    if (parentId !== null && parentId !== undefined && (folded.has(parentId) || skip.has(parentId))) skip.add(id);
  }
  return kept.filter((flat) => !skip.has(flat.node.entry.id));
}

export function buildToolCallsMap(allFlat: FlatNode[]): Map<string, ToolCallInfo> {
  const map = new Map<string, ToolCallInfo>();
  for (const flat of allFlat) {
    const entry = flat.node.entry;
    if (entry.type === "message" && entry.message?.role === "assistant" && Array.isArray(entry.message.content)) {
      for (const block of entry.message.content as unknown[]) {
        if (block && typeof block === "object" && (block as { type?: string }).type === "toolCall") {
          const tc = block as { id?: string; name?: string; arguments?: Record<string, unknown> };
          if (tc.id) map.set(tc.id, { name: tc.name ?? "tool", arguments: tc.arguments ?? {} });
        }
      }
    }
  }
  return map;
}

export function getSelectedIndex(
  allFlat: FlatNode[],
  initialSelectedId: string | undefined,
  currentLeafId: string | null,
): number {
  const idx = allFlat.findIndex((f) => f.node.entry.id === (initialSelectedId ?? currentLeafId));
  return idx >= 0 ? idx : allFlat.length - 1;
}

export function computeVisibleRows(
  visible: FlatNode[],
  selected: number,
  terminalHeight: number,
) {
  const maxVisible = Math.max(TREE_MIN_VISIBLE_ROWS, Math.floor(terminalHeight / 2));
  const clamped = Math.max(0, Math.min(selected, visible.length - 1));
  const start = Math.max(0, Math.min(clamped - Math.floor(maxVisible / 2), visible.length - maxVisible));
  const rows = visible.slice(start, start + maxVisible);
  return { clamped, start, rows, maxVisible };
}

export function formatLabelTime(timestamp: string): string {
  const date = new Date(timestamp);
  const now = new Date();
  const hh = date.getHours().toString().padStart(2, "0");
  const mm = date.getMinutes().toString().padStart(2, "0");
  if (date.toDateString() === now.toDateString()) return `${hh}:${mm}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
  return `${date.getFullYear().toString().slice(TREE_LABEL_TIMESTAMP_THRESHOLD)}/${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
}

export function copyTextOf(node: SessionTreeNode | undefined): string | undefined {
  if (!node) return undefined;
  const entry = node.entry;
  let text: string | undefined;
  if (entry.type === "message") {
    if (entry.message?.role === "bashExecution") text = entry.command;
    else text = extractText(entry.message?.content);
  } else if (entry.type === "custom_message") text = extractText(entry.content);
  else if (entry.type === "compaction" || entry.type === "branch_summary") text = entry.summary;
  return text?.trim() ? text : undefined;
}

export function isActivePath(allFlat: FlatNode[], id: string, leafId: string | null): boolean {
  if (!leafId) return false;
  const byId = new Map(allFlat.map((f) => [f.node.entry.id, f]));
  const path = new Set<string>();
  let current: string | null = leafId;
  while (current) {
    path.add(current);
    current = byId.get(current)?.node.entry.parentId ?? null;
  }
  return path.has(id);
}

export function buildRowPrefix(
  flat: FlatNode,
  visible: FlatNode[],
  allFlat: FlatNode[],
  foldableIds: Set<string>,
  folded: Set<string>,
): string {
  const entry = flat.node.entry;
  const displayIndent = visible.length > 0 && isMultiRoot(visible, allFlat) ? Math.max(0, flat.indent - 1) : flat.indent;
  const connector = flat.showConnector && !flat.isVirtualRootChild ? (flat.isLast ? "└─ " : "├─ ") : "";
  const connectorPos = connector ? displayIndent - 1 : -1;
  const totalChars = displayIndent * TREE_INDENT_MULTIPLIER;
  const prefix: string[] = [];
  for (let c = 0; c < totalChars; c++) {
    const level = Math.floor(c / TREE_INDENT_MULTIPLIER);
    const posInLevel = c % TREE_INDENT_MULTIPLIER;
    const gutter = flat.gutters.find((g) => g.position === level);
    if (gutter) prefix.push(posInLevel === 0 ? (gutter.show ? "│" : " ") : " ");
    else if (connector && level === connectorPos) {
      if (posInLevel === 0) prefix.push(flat.isLast ? "└" : "├");
      else if (posInLevel === TREE_CONNECTOR_OFFSET) {
        prefix.push(foldableIds.has(entry.id) ? (folded.has(entry.id) ? TREE_FOLD_ICON_CLOSED : TREE_FOLD_ICON_OPEN) : "─");
      } else prefix.push(" ");
    } else prefix.push(" ");
  }
  return prefix.join("");
}

export function buildTreeRow(
  flat: FlatNode,
  visible: FlatNode[],
  allFlat: FlatNode[],
  foldableIds: Set<string>,
  folded: Set<string>,
  toolCalls: Map<string, ToolCallInfo>,
  isSelected: boolean,
  theme: ReturnType<typeof import("../theme/index.js").getTheme>,
  showTime: boolean,
  currentLeafId: string | null,
): { cursor: string; body: string } {
  const t = theme;
  const entry = flat.node.entry;
  const cursor = isSelected ? t.fg("accent", TREE_SEARCH_CURSOR) : "  ";
  const prefix = buildRowPrefix(flat, visible, allFlat, foldableIds, folded);
  const isOnPath = isActivePath(allFlat, entry.id, currentLeafId);
  const pathMark = isOnPath ? t.fg("accent", TREE_PATH_MARKER) : "";
  const labelMark = flat.node.label ? t.fg("warning", `[${flat.node.label}] `) : "";
  const timeMark =
    showTime && flat.node.label && flat.node.labelTimestamp
      ? t.fg("muted", `${formatLabelTime(flat.node.labelTimestamp)} `)
      : "";
  const body = t.fg("dim", prefix) + pathMark + labelMark + timeMark + entryLabel(flat.node, toolCalls, isSelected, t);
  return { cursor, body };
}