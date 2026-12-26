// SearchOverlay (Web) — hộp tìm kiếm alt-screen.
// Dùng highlightSearch() (pure, từ ui-shared/search/) để highlight các đoạn khớp
// trong transcript. Giống Ink TUI AltScreenSearch nhưng render DOM.
import React, { useMemo, useState } from "react";
import type { HttpControllerBridge } from "../http-controller-bridge.js";
import type { TranscriptItem } from "../../modes/interactive/controller-bridge.js";
import { highlightSearch } from "../../ui-shared/search/highlightSearch.js";

const hasText = (item: TranscriptItem): item is TranscriptItem & { text: string } =>
  item.text !== undefined;

const WRAPPER_STYLE: React.CSSProperties = {
  position: "fixed",
  top: 8,
  left: 8,
  right: 8,
  zIndex: 50,
  background: "#0d1117",
  border: "1px solid #30363d",
  borderRadius: 8,
  padding: 12,
  color: "#c9d1d9",
  fontSize: 13,
  boxShadow: "0 4px 12px rgba(0,0,0,0.5)",
};

const INPUT_STYLE: React.CSSProperties = {
  width: "100%",
  background: "#010409",
  color: "#c9d1d9",
  border: "1px solid #30363d",
  borderRadius: 6,
  padding: 8,
  fontSize: 13,
  marginBottom: 8,
  boxSizing: "border-box",
};

const COUNT_STYLE: React.CSSProperties = {
  color: "#8b949e",
  fontSize: 11,
  marginBottom: 6,
};

const RESULT_STYLE: React.CSSProperties = {
  maxHeight: 200,
  overflowY: "auto",
  fontSize: 12,
  lineHeight: 1.4,
};

const LINE_STYLE: React.CSSProperties = {
  padding: "2px 4px",
  borderRadius: 4,
  cursor: "pointer",
  userSelect: "none",
};

interface SearchResultLine {
  text: string;
  matches: { startCol: number; endCol: number }[];
}

function computeResults(
  lines: readonly string[],
  query: string,
): SearchResultLine[] {
  if (!query) {
    return lines.map((text) => ({ text, matches: [] }));
  }
  const matchList = highlightSearch(lines, query);
  const byRow = new Map<number, { startCol: number; endCol: number }[]>();
  for (const m of matchList) {
    const arr = byRow.get(m.row) ?? [];
    arr.push({ startCol: m.startCol, endCol: m.endCol });
    byRow.set(m.row, arr);
  }
  const out: SearchResultLine[] = [];
  for (const [row, matches] of byRow) {
    const text = lines[row] ?? "";
    out.push({ text, matches });
  }
  return out;
}

function renderSearchLine(
  { text, matches }: SearchResultLine,
  index: number,
): React.ReactElement {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const m of matches) {
    if (m.startCol > cursor) {
      parts.push(text.slice(cursor, m.startCol));
    }
    parts.push(
      <mark key={m.startCol} style={{ background: "#ffd33d", color: "#000" }}>
        {text.slice(m.startCol, m.endCol)}
      </mark>,
    );
    cursor = m.endCol;
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return (
    <div key={index} style={LINE_STYLE} onMouseEnter={() => {}} onMouseLeave={() => {}}>
      {parts}
    </div>
  );
}

export const SearchOverlay: React.FC<{
  bridge: HttpControllerBridge;
  isOpen: boolean;
  onClose: () => void;
}> = ({ bridge, isOpen, onClose }) => {
  const [query, setQuery] = useState("");
  const transcript = bridge.getTranscript();

  const lines = useMemo(
    () => transcript.filter(hasText).map((item) => item.text),
    [transcript],
  );

  const results = useMemo(() => computeResults(lines, query), [lines, query]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Escape") {
      onClose();
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setQuery(e.target.value);
  };

  if (!isOpen) return null;

  return (
    <div style={WRAPPER_STYLE} onKeyDown={handleKeyDown}>
      <input
        style={INPUT_STYLE}
        placeholder="Tìm kiếm (nhấn Esc để đóng)…"
        value={query}
        onChange={handleChange}
        autoFocus
      />
      <div style={COUNT_STYLE}>
        {results.length} kết quả{" "}
        {query ? `cho “${query}”` : ""}
      </div>
      <div style={RESULT_STYLE}>
        {results.map((result, i) => renderSearchLine(result, i))}
      </div>
    </div>
  );
};

export default SearchOverlay;
