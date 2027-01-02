// TreeSelector - Helper functions
// Pure logic extracted from TreeSelector.tsx

import {
  findVisibleParent,
  extractText,
  type SessionTreeNode,
  type SessionEntry,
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

const TOKENS_PER_K = 1000;

export type FilterMode = "default" | "no-tools" | "user-only" | "labeled-only" | "all";

/** Văn bản tìm kiếm được của một nút. */
export function searchableText(node: SessionTreeNode): string {
  const entry = node.entry;
  const parts: string[] = [];
  if (node.label) parts.push(node.label);

  if (entry.type === "message" && entry.message) {
    parts.push(entry.message.role ?? "", extractText(entry.message.content));
    if (entry.message.role === "inappExecution" && entry.command) parts.push(entry.command);
  } else {
    parts.push(...searchableTextForEntryType(entry));
  }

  return parts.join(" ");
}

function searchableTextForEntryType(entry: SessionEntry): string[] {
  const builders: Record<string, () => string[]> = {
    custom_message: () => [entry.customType ?? "", extractText(entry.content)],
    branch_summary: () => ["tóm tắt nhánh", entry.summary ?? ""],
    compaction: () => ["nén"],
    model_change: () => ["mô hình", entry.modelId ?? ""],
    thinking_level_change: () => ["suy nghĩ", entry.thinkingLevel ?? ""],
  };
  const build = builders[entry.type];
  return build ? build() : [];
}

function toStringValue(value: unknown): string {
  return typeof value === "string" ? value : value === null || value === undefined ? "" : JSON.stringify(value);
}

function formatToolCall(name: string, args: Record<string, unknown>): string {
  const cmd = toStringValue(args['command']).replace(/[\n\t]/g, " ").trim().slice(0, MAX_LINE_PREVIEW);
  if (name === "bash") return `[bash: ${cmd}${toStringValue(args['command']).length > MAX_LINE_PREVIEW ? "..." : ""}]`;
  const path = toStringValue(args['path'] ?? args['file_path'] ?? ".");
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

  if (entry.type === "message" && entry.message) {
    return formatMessageLabel(entry.message, bold, t, normalize, toolCalls, entry);
  }

  const handlers: Record<string, () => string> = {
    custom_message: () => t.fg("customMessageLabel", `[${entry.customType}]: `) + normalize(extractText(entry.content)),
    compaction: () => {
      const tokens = Math.round((entry.tokensBefore ?? 0) / TOKENS_PER_K);
      return t.fg("borderAccent", `[nén: ${tokens}k token]`);
    },
    branch_summary: () => t.fg("warning", "[tóm tắt nhánh]: ") + normalize(entry.summary ?? ""),
    model_change: () => t.fg("dim", `[mô hình: ${entry.modelId}]`),
    thinking_level_change: () => t.fg("dim", `[suy nghĩ: ${entry.thinkingLevel}]`),
    session_info: () =>
      entry.label
        ? [t.fg("dim", "[tiêu đề: "), t.fg("dim", entry.label), t.fg("dim", "]")].join("")
        : [t.fg("dim", "[tiêu đề: "), t.italic(t.fg("dim", "trống")), t.fg("dim", "]")].join(""),
    label: () => t.fg("dim", `[nhãn: ${entry.label ?? "(đã xóa)"}]`),
    context_edit: () =>
      t.fg("dim", `[ngữ cảnh ${entry.replacement === null ? "bỏ" : "thay"}: ${entry.targetId}]`),
  };

  const handler = handlers[entry.type];
  return handler ? handler() : "";
}

function formatMessageLabel(
  message: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string },
  bold: (s: string) => string,
  t: ReturnType<typeof import("../theme/index.js").getTheme>,
  normalize: (s: string) => string,
  toolCalls: Map<string, ToolCallInfo>,
  entry: SessionEntry,
): string {
  const role = message.role;
  if (role === "user") return userMessageLabel(message, bold, t, normalize);
  if (role === "assistant") return assistantMessageLabel(message, bold, t, normalize);
  if (role === "toolResult") return toolResultMessageLabel(entry, toolCalls, t);
  if (role === "inappExecution") return inappExecutionLabel(entry, normalize, t);
  return t.fg("dim", `[${role}]`);
}

/** Label for a user message. */
function userMessageLabel(
  message: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string },
  bold: (s: string) => string,
  t: ReturnType<typeof import("../theme/index.js").getTheme>,
  normalize: (s: string) => string,
): string {
  return bold(t.fg("accent", "user: ")) + normalize(extractText(message.content));
}

/** Label for an assistant message, covering text, abort, and error cases. */
function assistantMessageLabel(
  message: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string },
  bold: (s: string) => string,
  t: ReturnType<typeof import("../theme/index.js").getTheme>,
  normalize: (s: string) => string,
): string {
  const text = normalize(extractText(message.content));
  if (text) return bold(t.fg("success", "assistant: ")) + text;
  if (message.stopReason === "aborted") {
    return bold(t.fg("success", "assistant: ")) + t.fg("muted", "(đã hủy)");
  }
  if (message.errorMessage) {
    return bold(t.fg("success", "assistant: ")) + t.fg("error", normalize(message.errorMessage).slice(0, MAX_LINE_PREVIEW));
  }
  return bold(t.fg("success", "assistant: ")) + t.fg("muted", "(không nội dung)");
}

/** Label for a tool result message. */
function toolResultMessageLabel(
  entry: SessionEntry,
  toolCalls: Map<string, ToolCallInfo>,
  t: ReturnType<typeof import("../theme/index.js").getTheme>,
): string {
  const call = entry.toolCallId ? toolCalls.get(entry.toolCallId) : undefined;
  return call
    ? t.fg("muted", formatToolCall(call.name, call.arguments))
    : t.fg("muted", `[${entry.toolName ?? "tool"}]`);
}

/** Label for an inapp execution message. */
function inappExecutionLabel(
  entry: SessionEntry,
  normalize: (s: string) => string,
  t: ReturnType<typeof import("../theme/index.js").getTheme>,
): string {
  return t.fg("dim", `[inapp cmd]: ${normalize(entry.command ?? "")}`);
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

function isUsageEntry(entry: SessionEntry): boolean {
  return entry.type === "usage";
}

function isAssistantNonLeafMessage(entry: SessionEntry, currentLeafId: string | null): boolean {
  return (
    entry.type === "message" &&
    entry.message?.role === "assistant" &&
    entry.id !== currentLeafId
  );
}

function hasMeaningfulContentOrError(entry: SessionEntry): boolean {
  if (!entry.message) return false;
  const hasText = Boolean(extractText(entry.message.content).trim());
  const err = Boolean(
    entry.message.stopReason && entry.message.stopReason !== "stop" && entry.message.stopReason !== "toolUse",
  );
  return hasText || err;
}

function isSettingsEntry(entry: SessionEntry): boolean {
  return [
    "label", "context_edit", "custom", "model_change",
    "thinking_level_change", "session_info",
  ].includes(entry.type);
}

function passesFilterMode(entry: SessionEntry, flat: FlatNode, filterMode: FilterMode): boolean {
  switch (filterMode) {
    case "user-only":
      return entry.type === "message" && entry.message?.role === "user";
    case "no-tools":
      return !isSettingsEntry(entry) && !(entry.type === "message" && entry.message?.role === "toolResult");
    case "labeled-only":
      return flat.node.label !== undefined;
    case "all":
      return true;
    default:
      return !isSettingsEntry(entry);
  }
}

function matchesQuery(flat: FlatNode, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const text = searchableText(flat.node).toLowerCase();
  return tokens.every((token) => text.includes(token));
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
    if (isUsageEntry(entry)) return false;
    if (isAssistantNonLeafMessage(entry, currentLeafId) && !hasMeaningfulContentOrError(entry))
      return false;
    if (!passesFilterMode(entry, flat, filterMode)) return false;
    return matchesQuery(flat, tokens);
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
    if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
    if (!Array.isArray(entry.message.content)) continue;
    const messageToolCalls = toolCallsFromMessageContent(entry.message.content as unknown[]);
    messageToolCalls.forEach((tc, id) => map.set(id, tc));
  }
  return map;
}

/** Collect toolCall blocks from an assistant message's content. */
function toolCallsFromMessageContent(content: unknown[]): Map<string, ToolCallInfo> {
  const map = new Map<string, ToolCallInfo>();
  for (const block of content) {
    if (!isToolCallBlock(block)) continue;
    if (block.id) map.set(block.id, { name: block.name ?? "tool", arguments: block.arguments ?? {} });
  }
  return map;
}

/** Whether the block is a toolCall block with an id. */
function isToolCallBlock(
  block: unknown,
): block is { id?: string; name?: string; arguments?: Record<string, unknown> } {
  return Boolean(block) && typeof block === "object" && (block as { type?: string }).type === "toolCall";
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
  const text = entryText(node.entry);
  return text?.trim() ? text : undefined;
}

/** Extract the display text for a session tree entry. */
function entryText(entry: SessionTreeNode["entry"]): string | undefined {
  if (entry.type === "message") {
    if (entry.message?.role === "inappExecution") return entry.command;
    return extractText(entry.message?.content);
  }
  if (entry.type === "custom_message") return extractText(entry.content);
  if (entry.type === "compaction" || entry.type === "branch_summary") return entry.summary;
  return undefined;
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

function prefixChar(
  c: number,
  flat: FlatNode,
  connector: string,
  connectorPos: number,
  foldableIds: Set<string>,
  folded: Set<string>,
): string {
  const level = Math.floor(c / TREE_INDENT_MULTIPLIER);
  const posInLevel = c % TREE_INDENT_MULTIPLIER;
  const gutter = flat.gutters.find((g) => g.position === level);
  if (gutter) return gutterChar(gutter, posInLevel);
  if (connector && level === connectorPos) return connectorChar(flat, posInLevel, foldableIds, folded);
  return " ";
}

/** Gutter cell for a level: "│" when shown at column 0, space otherwise. */
function gutterChar(gutter: { show: boolean }, posInLevel: number): string {
  if (posInLevel !== 0) return " ";
  return gutter.show ? "│" : " ";
}

/** Connector cell at the connector's level. */
function connectorChar(
  flat: FlatNode,
  posInLevel: number,
  foldableIds: Set<string>,
  folded: Set<string>,
): string {
  if (posInLevel === 0) return flat.isLast ? "└" : "├";
  if (posInLevel === TREE_CONNECTOR_OFFSET) {
    return foldableIds.has(flat.node.entry.id)
      ? (folded.has(flat.node.entry.id) ? TREE_FOLD_ICON_CLOSED : TREE_FOLD_ICON_OPEN)
      : "─";
  }
  return " ";
}

export function buildRowPrefix(
  flat: FlatNode,
  visible: FlatNode[],
  allFlat: FlatNode[],
  foldableIds: Set<string>,
  folded: Set<string>,
): string {
  const displayIndent = visible.length > 0 && isMultiRoot(visible, allFlat) ? Math.max(0, flat.indent - 1) : flat.indent;
  const connector = flat.showConnector && !flat.isVirtualRootChild ? (flat.isLast ? "└─ " : "├─ ") : "";
  const connectorPos = connector ? displayIndent - 1 : -1;
  const totalChars = displayIndent * TREE_INDENT_MULTIPLIER;
  const prefix: string[] = [];
  for (let c = 0; c < totalChars; c++) {
    prefix.push(prefixChar(c, flat, connector, connectorPos, foldableIds, folded));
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