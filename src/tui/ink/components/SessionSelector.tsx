// SessionSelector - chọn phiên làm việc để mở lại

// Bắt chước nguyên tắc pi-mono components/session-selector.ts:
//   - Phạm vi: thư mục hiện tại hoặc toàn bộ
//   - Sắp xếp: threaded / recent / relevance
//   - Lọc theo tên: tất cả / chỉ có tên
//   - Cây phiên (parentSessionPath) cho threaded
//   - Tìm kiếm mờ, hiển thị thư mục, tên, số tin nhắn, độ tuổi
//   - Đổi tên phiên
//   - Toggle hiển thị đường dẫn
// Port sang Ink TSX, khong copy code truc iep.
//
// Iteration 101: tách buildDisplayNodes/buildSelectorTitles/buildTreePrefix/
// renderSessionRow (pure) + SessionQueryInput/SessionRowList/SessionRenameOverlay
// (components con) — max-lines-per-function. Hành vi giữ nguyên.
/* eslint-disable complexity */

import React, { useEffect, useMemo, useState } from "react";
import { Box, Text } from "ink";
import { theme, fg, bg } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.js";
import { selectWindow } from "../../../ui-shared/window/select-window.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import { shortenHomePath } from "../../../utils/paths.js";
import type { SessionInfo, SessionScope, SessionTreeResult, FlatSessionNode } from "../../../modes/interactive/types.js";
import {
  SESSION_SELECTOR_REFRESH_MS,
  SESSION_SELECTOR_DEFAULT_WIDTH,
  SESSION_SELECTOR_MAX_VISIBLE,
  SESSION_SELECTOR_MIN_TRUNCATE_WIDTH,
  SESSION_SELECTOR_AGE_MINUTES,
  SESSION_SELECTOR_AGE_HOURS,
  SESSION_SELECTOR_AGE_DAYS,
  SESSION_SELECTOR_AGE_WEEKS,
  SESSION_SELECTOR_AGE_YEARS,
} from "../../../ui-shared/constants.js";
import { stripAnsiCodes } from '../../../utils/ansi.js';

export type { SessionInfo, SessionScope };

export interface SessionSelectorProps {
  sessions: SessionInfo[];
  /** Cây phiên đã xử lý sẵn từ backend (roots + flatNodes). Nếu có, dùng dữ liệu này thay vì tự build. */
  sessionTree?: SessionTreeResult;
  /** Phạm vi hiện tại (current/all) — từ backend. */
  scope?: SessionScope;
  onSelect: (sessionId: string) => void;
  onCancel: () => void;
  /** Mở rộng phạm vi sang mọi phiên (không chỉ thư mục hiện tại). */
  onScopeToggle?: (allSessions: boolean) => void;
  scopeAll?: boolean;
  /** Callback khi đổi tên phiên. */
  onRename?: (sessionId: string, newName: string) => void;
  width?: number;
}

type SortMode = "threaded" | "recent" | "relevance";
type NameFilter = "all" | "named";
type RenameMode = { sessionId: string; currentName: string } | null;

const MAX_VISIBLE = SESSION_SELECTOR_MAX_VISIBLE;

/** Định dạng khoảng thời gian tương đối cho gọn. */
function formatAgo(ms?: number): string {
  if (ms === undefined) return "";
  const diff = Date.now() - ms;
  const mins = Math.floor(diff / SESSION_SELECTOR_REFRESH_MS);
  if (mins < 1) return "vừa xong";
  if (mins < SESSION_SELECTOR_AGE_MINUTES) return `${mins}p`;
  const hours = Math.floor(mins / SESSION_SELECTOR_AGE_MINUTES);
  if (hours < SESSION_SELECTOR_AGE_HOURS) return `${hours}g`;
  const days = Math.floor(hours / SESSION_SELECTOR_AGE_HOURS);
  if (days < SESSION_SELECTOR_AGE_DAYS) return `${days}ng`;
  if (days < SESSION_SELECTOR_AGE_WEEKS) return `${Math.floor(days / SESSION_SELECTOR_AGE_DAYS)}tu`;
  if (days < SESSION_SELECTOR_AGE_YEARS) return `${Math.floor(days / SESSION_SELECTOR_AGE_WEEKS)}th`;
  return `${Math.floor(days / SESSION_SELECTOR_AGE_YEARS)}nm`;
}

// ---------------------------------------------------------------------------
// Pure computations
// ---------------------------------------------------------------------------

/**
 * Sử dụng cây phiên từ backend (nếu có) — backend đã lo build tree, flatten,
 * filter, sort. Nếu không có sessionTree (fallback), dùng sessions prop và
 * logic cục bộ.
 */
function buildDisplayNodes(
  sessions: SessionInfo[],
  sessionTree: SessionTreeResult | undefined,
  sortMode: SortMode,
  nameFilter: NameFilter,
  query: string,
): FlatSessionNode[] {
  const hasBackendTree = sessionTree && sessionTree.flatNodes.length > 0;
  if (hasBackendTree && sortMode === "threaded" && !query.trim()) {
    // Threaded mode: dùng flatNodes từ backend
    return sessionTree.flatNodes;
  }
  // Fallback: chế độ phẳng hoặc có query - dùng sessions prop
  const sourceSessions = sessions;
  let filtered: SessionInfo[];
  if (query.trim()) {
    filtered = fuzzyFilter(sourceSessions, query.trim(), (session) => {
      const namePart = session.name ? `${session.name} ` : "";
      return `${namePart}${session.id} ${session.cwd ?? ""} ${session.firstMessage ?? ""}`;
    });
  } else {
    filtered = nameFilter === "all" ? sourceSessions : sourceSessions.filter((s) => s.name && s.name.trim().length > 0);
    if (sortMode !== "threaded") {
      filtered.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0));
    }
  }
  // Chế độ phẳng: bọc mỗi session vào FlatSessionNode
  return filtered.map((session) => ({
    session,
    depth: 0,
    isLast: true,
    ancestorContinues: [],
  }));
}

/** Tiêu đề phải + 2 dòng hint (đổi khi đang rename). */
function buildSelectorTitles(
  scope: SessionScope,
  sortMode: SortMode,
  nameFilter: NameFilter,
  renameMode: RenameMode,
  renameInput: string,
): { rightTitle: string; hintLine1: string; hintLine2: string } {
  const sortLabel = sortMode === "threaded" ? "Threaded" : sortMode === "recent" ? "Recent" : "Relevance";
  const nameLabel = nameFilter === "all" ? "Tất cả" : "Có tên";
  let scopeText: string;
  if (scope === "current") {
    scopeText = fg("accent", "◉ Thư mục này") + fg("muted", " | ○ Tất cả");
  } else {
    scopeText = fg("muted", "○ Thư mục này | ") + fg("accent", "◉ Tất cả");
  }
  const rightTitle = `${scopeText}  ${fg("muted", "Lọc: ") + fg("accent", nameLabel)}  ${fg("muted", "Sắp xếp: ") + fg("accent", sortLabel)}`;

  // Dòng hint - thay đổi dựa trên trạng thái
  if (renameMode) {
    return {
      rightTitle,
      hintLine1: fg("dim", `Nhập tên mới: ${renameInput}_ · Enter lưu · Esc hủy`),
      hintLine2: "",
    };
  }
  const sep = fg("muted", " · ");
  const hint1 = fg("muted", "Tab đổi phạm vi") + sep + fg("muted", 're:<pattern> regex · "phrase" exact');
  const hint2Parts = [
    fg("muted", "Ctrl+S sắp xếp"),
    fg("muted", "Ctrl+N lọc tên"),
    fg("muted", "Ctrl+R đổi tên"),
    fg("muted", "Ctrl+P đường dẫn"),
  ];
  return { rightTitle, hintLine1: hint1, hintLine2: hint2Parts.join(sep) };
}

/** Xây dựng tiền tố cây. */
function buildTreePrefix(node: FlatSessionNode): string {
  if (node.depth === 0) return "";
  const parts = node.ancestorContinues.map((continues) => (continues ? "│  " : "   "));
  const branch = node.isLast ? "└─ " : "├─ ";
  return parts.join("") + branch;
}

function renderSessionRow(
  node: FlatSessionNode,
  options: { index: number; clamped: number; width: number; showPath: boolean },
): React.ReactElement {
  const { index, clamped, width, showPath } = options;
  const isSelected = index === clamped;
  const session = node.session;

  const cursor = isSelected ? fg("accent", "› ") : "  ";
  const prefixStyled = fg("dim", buildTreePrefix(node));

  const hasName = !!session.name;
  const displayText = session.name ?? session.firstMessage ?? session.id;
  const normalizedMessage = displayText.replace(/[\x00-\x1f\x7f]/g, " ").trim();

  const age = formatAgo(session.modified);
  const msgCount = String(session.messageCount ?? 0);
  let rightPart = `${msgCount} ${age}`;
  if (showPath && session.cwd) {
    rightPart = `${shortenHomePath(session.cwd)} ${rightPart}`;
  }

  const prefixWidth = visibleWidth(prefixStyled);
  const rightWidth = visibleWidth(rightPart) + 2;
  const availableForMsg = width - 2 - prefixWidth - rightWidth;

  const truncatedMsg = truncateToWidth(normalizedMessage, Math.max(SESSION_SELECTOR_MIN_TRUNCATE_WIDTH, availableForMsg), "…");

  let messageColor: "error" | "warning" | "accent" | null = null;
  if (hasName) messageColor = "warning";
  let styledMsg = messageColor ? fg(messageColor, truncatedMsg) : truncatedMsg;
  if (isSelected) styledMsg = theme.bold(styledMsg);

  const leftPart = cursor + prefixStyled + styledMsg;
  const leftWidth = visibleWidth(leftPart);
  const spacing = Math.max(1, width - leftWidth - visibleWidth(rightPart));
  const styledRight = fg("dim", rightPart);

  let line = leftPart + " ".repeat(spacing) + styledRight;
  if (isSelected) line = bg("selectedBg", line);

  return <Text key={session.id}>{truncateToWidth(line, width)}</Text>;
}

function truncateToWidth(text: string, width: number, ellipsis = "…"): string {
  const plain = stripAnsiCodes(text);
  if (plain.length <= width) return text;
  return text.slice(0, Math.max(0, width - ellipsis.length)) + ellipsis;
}

function visibleWidth(text: string): number {
  return stripAnsiCodes(text).length;
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

interface SessionQueryCtrl {
  setSelected: React.Dispatch<React.SetStateAction<number>>;
  setScope: React.Dispatch<React.SetStateAction<SessionScope>>;
  onScopeToggle?: (allSessions: boolean) => void;
  onSelect: (sessionId: string) => void;
  onCancel: () => void;
  setShowPath: React.Dispatch<React.SetStateAction<boolean>>;
  setRenameMode: React.Dispatch<React.SetStateAction<RenameMode>>;
  setRenameInput: React.Dispatch<React.SetStateAction<string>>;
  setSortMode: React.Dispatch<React.SetStateAction<SortMode>>;
  setNameFilter: React.Dispatch<React.SetStateAction<NameFilter>>;
  onRename?: (sessionId: string, newName: string) => void;
}

interface SessionQueryInputProps {
  query: string;
  setQuery: (v: string) => void;
  renameMode: RenameMode;
  displayNodes: FlatSessionNode[];
  clamped: number;
  scope: SessionScope;
  ctrl: SessionQueryCtrl;
}

function SessionQueryInput(props: SessionQueryInputProps): React.ReactElement {
  const { query, setQuery, renameMode, displayNodes, clamped, scope, ctrl } = props;
  return (
    <TextInput
      value={query}
      placeholder="Tìm phiên…"
      onChange={setQuery}
      disabled={renameMode !== null}
      onSubmit={() => {
        const node = displayNodes[clamped];
        if (node) ctrl.onSelect(node.session.id);
      }}
      onEscape={ctrl.onCancel}
      interactive={true}
      onKey={(_input, isUp, isDown) => {
        if (isUp) ctrl.setSelected((i) => (i <= 0 ? Math.max(0, displayNodes.length - 1) : i - 1));
        if (isDown) ctrl.setSelected((i) => (i >= displayNodes.length - 1 ? 0 : i + 1));
      }}
      onTab={() => {
        const nextScope: SessionScope = scope === "current" ? "all" : "current";
        ctrl.setScope(nextScope);
        if (ctrl.onScopeToggle) ctrl.onScopeToggle(nextScope === "all");
      }}
      onCtrlP={() => ctrl.setShowPath((prev: boolean) => !prev)}
      onCtrlR={() => {
        const node = displayNodes[clamped];
        if (node && ctrl.onRename) {
          ctrl.setRenameMode({ sessionId: node.session.id, currentName: node.session.name ?? "" });
          ctrl.setRenameInput(node.session.name ?? "");
        }
      }}
      onCtrlS={() => {
        ctrl.setSortMode((prev: SortMode) =>
          prev === "threaded" ? "recent" : prev === "recent" ? "relevance" : "threaded",
        );
      }}
      onCtrlN={() => {
        ctrl.setNameFilter((prev: NameFilter) => (prev === "all" ? "named" : "all"));
      }}
    />
  );
}

function SessionSelectorHeader(props: { width: number; rightTitle: string }): React.ReactElement {
  const { width, rightTitle } = props;
  return (
    <Box flexDirection="row">
      <Text>{theme.bold("Mở lại phiên")}</Text>
      <Text>{" ".repeat(Math.max(1, width - visibleWidth(theme.bold("Mở lại phiên")) - visibleWidth(rightTitle)))}</Text>
      <Text>{rightTitle}</Text>
    </Box>
  );
}

interface SessionRowListProps {
  visible: FlatSessionNode[];
  start: number;
  end: number;
  clamped: number;
  displayCount: number;
  width: number;
  showPath: boolean;
}

function SessionRowList(props: SessionRowListProps): React.ReactElement {
  const { visible, start, end, clamped, displayCount, width, showPath } = props;
  return (
    <>
      {visible.map((node, offset) => renderSessionRow(node, { index: start + offset, clamped, width, showPath }))}
      {displayCount === 0 ? (
        <Text>{fg("muted", "  Không có phiên")}</Text>
      ) : null}
      {start > 0 || end < displayCount ? (
        <Text>{fg("dim", `  (${clamped + 1}/${displayCount})`)}</Text>
      ) : null}
    </>
  );
}

interface SessionRenameOverlayProps {
  width: number;
  renameInput: string;
  setRenameInput: (v: string) => void;
}

function SessionRenameOverlay(props: SessionRenameOverlayProps): React.ReactElement {
  const { width, renameInput, setRenameInput } = props;
  return (
    <Box flexDirection="column" width={width}>
      <Text>{theme.bold("Đổi tên phiên")}</Text>
      <Text> </Text>
      <TextInput value={renameInput} onChange={setRenameInput} />
      <Text> </Text>
      <Text>{fg("muted", "Enter để lưu · Esc để hủy")}</Text>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// State hook
// ---------------------------------------------------------------------------

function useSessionSelectorStates(initialScope: SessionScope | undefined, scopeAll: boolean) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [scope, setScope] = useState<SessionScope>(initialScope ?? (scopeAll ? "all" : "current"));
  const [sortMode, setSortMode] = useState<SortMode>("threaded");
  const [nameFilter, setNameFilter] = useState<NameFilter>("all");
  const [showPath, setShowPath] = useState(false);
  const [renameMode, setRenameMode] = useState<RenameMode>(null);
  const [renameInput, setRenameInput] = useState("");
  return { query, setQuery, selected, setSelected, scope, setScope, sortMode, setSortMode, nameFilter, setNameFilter, showPath, setShowPath, renameMode, setRenameMode, renameInput, setRenameInput };
}

// ---------------------------------------------------------------------------
// Container
// ---------------------------------------------------------------------------

export const SessionSelector: React.FC<SessionSelectorProps> = ({
  sessions, sessionTree, scope: initialScope, onSelect, onCancel,
  onScopeToggle, scopeAll = false, onRename, width = SESSION_SELECTOR_DEFAULT_WIDTH,
}) => {
  const { query, setQuery, selected, setSelected, scope, setScope, sortMode, setSortMode,
    nameFilter, setNameFilter, showPath, setShowPath, renameMode, setRenameMode,
    renameInput, setRenameInput } = useSessionSelectorStates(initialScope, scopeAll);

  const displayNodes = useMemo(
    () => buildDisplayNodes(sessions, sessionTree, sortMode, nameFilter, query),
    [sessionTree, sortMode, nameFilter, query, sessions],
  );

  const window = selectWindow(selected, displayNodes.length, MAX_VISIBLE);
  const clamped = window.clamped;

  useEffect(() => {
    if (clamped >= 0 && clamped !== selected) setSelected(clamped);
  }, [clamped, selected]);

  const { start, end } = window;
  const visible = displayNodes.slice(start, end);
  const titles = buildSelectorTitles(scope, sortMode, nameFilter, renameMode, renameInput);

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder color={(s) => fg("accent", s)} />
      <SessionSelectorHeader width={width} rightTitle={titles.rightTitle} />
      <Text> </Text>
      <SessionQueryInput
        query={query}
        setQuery={setQuery}
        renameMode={renameMode}
        displayNodes={displayNodes}
        clamped={clamped}
        scope={scope}
        ctrl={{ setSelected, setScope, onScopeToggle, onSelect, onCancel, setShowPath, setRenameMode, setRenameInput, setSortMode, setNameFilter, onRename }}
      />
      <Text> </Text>
      <SessionRowList visible={visible} start={start} end={end} clamped={clamped} displayCount={displayNodes.length} width={width} showPath={showPath} />
      <Text> </Text>
      <Text>{titles.hintLine1}</Text>
      {titles.hintLine2 && <Text>{titles.hintLine2}</Text>}
      <DynamicBorder color={(s) => fg("accent", s)} />
      {/* Overlay đổi tên */}
      {renameMode && <SessionRenameOverlay width={width} renameInput={renameInput} setRenameInput={setRenameInput} />}
    </Box>
  );
};

export default SessionSelector;