// markdown-html — render markdown → React elements (THUẦN, an toàn XSS).
//
// Dùng chung cho Web UI. Ink giữ renderer ANSI riêng (TerminalText).
// An toàn: mọi text đi qua React text node (tự escape) — KHÔNG dùng
// dangerouslySetInnerHTML; URL chỉ nhận http/https (chặn javascript:).
//
// Hỗ trợ: heading #-####, code block ```lang, inline `code`, **bold**, *italic*,
// link [text](url), list (- / 1.), blockquote (>), hr (---), paragraph.

import React from "react";

const URL_SCHEME = /^(https?:\/\/|\/|#|mailto:)/i;

// Inline markdown slice offsets
const BOLD_START_OFFSET = 2;
const BOLD_END_OFFSET = 2;
const ITALIC_START_OFFSET = 1;
const ITALIC_END_OFFSET = 1;
const _CODE_START_OFFSET = 1;
const _CODE_END_OFFSET = 1;

// Heading font size constants
const HEADING_BASE_SIZE = 1.4;
const HEADING_SIZE_STEP = 0.12;

/** Chia dòng inline thành React nodes (bold/italic/code/link), escape text. */
function inline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // token: `code` | **bold** | *italic* | [text](url)
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const tok = match[0];
    const key = `${keyPrefix}-i${i++}`;
    if (tok.startsWith("`")) {
      nodes.push(
        <code key={key} style={{ background: "#161b22", padding: "1px 4px", borderRadius: 4, fontSize: "0.92em" }}>
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) {
      nodes.push(<strong key={key}>{tok.slice(BOLD_START_OFFSET, -BOLD_END_OFFSET)}</strong>);
    } else if (tok.startsWith("*")) {
      nodes.push(<em key={key}>{tok.slice(ITALIC_START_OFFSET, -ITALIC_END_OFFSET)}</em>);
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      if (linkMatch && URL_SCHEME.test(linkMatch[2])) {
        nodes.push(
          <a key={key} href={linkMatch[2]} target="_blank" rel="noreferrer noopener" style={{ color: "#58a6ff" }}>
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(tok);
      }
    }
    last = match.index + tok.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const codeBlock: React.CSSProperties = {
  background: "#161b22",
  border: "1px solid #30363d",
  borderRadius: 6,
  padding: "8px 10px",
  overflowX: "auto",
  fontSize: "0.9em",
};

function renderCodeBlock(lines: string[], i: number, key: number): { node: React.ReactNode; next: number } {
  const line = lines[i];
  const lang = line.trimStart().slice(3).trim();
  const buf: string[] = [];
  let j = i + 1;
  while (j < lines.length && !lines[j].trimStart().startsWith("```")) {
    buf.push(lines[j]);
    j++;
  }
  j++; // closing fence
  return {
    node: (
      <pre key={`b${key}`} style={codeBlock} data-lang={lang || undefined}>
        <code>{buf.join("\n")}</code>
      </pre>
    ),
    next: j,
  };
}

function renderHeading(lines: string[], i: number, key: number): { node: React.ReactNode; next: number } {
  const line = lines[i];
  const heading = /^(#{1,4})\s+(.*)$/.exec(line);
  if (!heading) return { node: null as any, next: i };
  const level = heading[1].length;
  const size = HEADING_BASE_SIZE - level * HEADING_SIZE_STEP;
  return {
    node: (
      <div key={`h${key}`} style={{ fontSize: `${size}em`, fontWeight: 600, margin: "10px 0 4px" }}>
        {inline(heading[2], `h${key}`)}
      </div>
    ),
    next: i + 1,
  };
}

function renderHR(lines: string[], i: number, key: number): { node: React.ReactNode | null; next: number } {
  const line = lines[i];
  if (!/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return { node: null, next: i };
  return {
    node: <hr key={`r${key}`} style={{ border: "none", borderTop: "1px solid #30363d", margin: "10px 0" }} />,
    next: i + 1,
  };
}

function renderBlockquote(lines: string[], i: number, key: number): { node: React.ReactNode; next: number } {
  const buf: string[] = [];
  let j = i;
  while (j < lines.length && /^\s*>\s?/.test(lines[j])) {
    buf.push(lines[j].replace(/^\s*>\s?/, ""));
    j++;
  }
  return {
    node: (
      <blockquote key={`q${key}`} style={{ borderLeft: "3px solid #30363d", margin: "6px 0", padding: "2px 10px", color: "#8b949e" }}>
        {inline(buf.join(" "), `q${key}`)}
      </blockquote>
    ),
    next: j,
  };
}

function renderList(lines: string[], i: number, key: number): { node: React.ReactNode; next: number } {
  const line = lines[i];
  const ordered = /^\s*\d+\.\s/.test(line);
  const items: string[] = [];
  let j = i;
  while (j < lines.length && /^\s*([-*+]\s|\d+\.\s)/.test(lines[j])) {
    items.push(lines[j].replace(/^\s*([-*+]\s|\d+\.\s)/, ""));
    j++;
  }
  return {
    node: (
      <div key={`l${key}`} style={{ margin: "4px 0", paddingLeft: 18 }}>
        {items.map((item, idx) => (
          <div key={idx}>
            {ordered ? `${idx + 1}. ` : "• "}
            {inline(item, `l${key}-${idx}`)}
          </div>
        ))}
      </div>
    ),
    next: j,
  };
}

function renderParagraph(lines: string[], i: number, key: number): { node: React.ReactNode | null; next: number } {
  const line = lines[i];
  if (line.trim() === "") return { node: null, next: i + 1 };
  const buf: string[] = [];
  let j = i;
  while (j < lines.length && lines[j].trim() !== "" && !/^(#{1,4}\s|```|\s*>\s?|\s*([-*+]\s|\d+\.\s))/.test(lines[j])) {
    buf.push(lines[j]);
    j++;
  }
  return {
    node: (
      <p key={`p${key}`} style={{ margin: "6px 0" }}>
        {inline(buf.join("\n"), `p${key}`)}
      </p>
    ),
    next: j,
  };
}

function renderBlock(
  lines: string[],
  i: number,
  key: number,
): { nodes: React.ReactNode[]; next: number } {
  const line = lines[i];

  if (line.trimStart().startsWith("```")) {
    const { node, next } = renderCodeBlock(lines, i, key);
    return { nodes: [node], next };
  }
  if (/^(#{1,4})\s/.test(line)) {
    const { node, next } = renderHeading(lines, i, key);
    return { nodes: [node], next };
  }
  if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
    const { node, next } = renderHR(lines, i, key);
    return { nodes: node ? [node] : [], next };
  }
  if (/^\s*>\s?/.test(line)) {
    const { node, next } = renderBlockquote(lines, i, key);
    return { nodes: [node], next };
  }
  if (/^\s*([-*+]\s|\d+\.\s)/.test(line)) {
    const { node, next } = renderList(lines, i, key);
    return { nodes: [node], next };
  }
  const { node, next } = renderParagraph(lines, i, key);
  return { nodes: node ? [node] : [], next };
}

/** Render toàn bộ markdown thành React nodes. */
export function markdownToReact(markdown: string): React.ReactNode[] {
  const lines = markdown.split("\n");
  const out: React.ReactNode[] = [];
  let i = 0, key = 0;

  while (i < lines.length) {
    const block = renderBlock(lines, i, key);
    out.push(...block.nodes);
    key++;
    i = block.next;
  }
  return out;
}

export default markdownToReact;