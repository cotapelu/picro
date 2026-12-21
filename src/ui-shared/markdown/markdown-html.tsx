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
const CODE_START_OFFSET = 1;
const CODE_END_OFFSET = 1;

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

/** Render toàn bộ markdown thành React nodes. */
export function markdownToReact(markdown: string): React.ReactNode[] {
  const lines = markdown.split("\n");
  const out: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Code block
    if (line.trimStart().startsWith("```")) {
      const lang = line.trimStart().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
        buf.push(lines[i]);
        i++;
      }
      i++; // closing fence
      out.push(
        <pre key={`b${key++}`} style={codeBlock} data-lang={lang || undefined}>
          <code>{buf.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Heading
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const size = HEADING_BASE_SIZE - level * HEADING_SIZE_STEP;
      out.push(
        <div key={`h${key++}`} style={{ fontSize: `${size}em`, fontWeight: 600, margin: "10px 0 4px" }}>
          {inline(heading[2], `h${key}`)}
        </div>,
      );
      i++;
      continue;
    }

    // HR
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push(<hr key={`r${key++}`} style={{ border: "none", borderTop: "1px solid #30363d", margin: "10px 0" }} />);
      i++;
      continue;
    }

    // Blockquote (gộp dòng liên tiếp)
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(
        <blockquote key={`q${key++}`} style={{ borderLeft: "3px solid #30363d", margin: "6px 0", padding: "2px 10px", color: "#8b949e" }}>
          {inline(buf.join(" "), `q${key}`)}
        </blockquote>,
      );
      continue;
    }

    // List (- hoặc 1.)
    if (/^\s*([-*+]\s|\d+\.\s)/.test(line)) {
      const ordered = /^\s*\d+\.\s/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]\s|\d+\.\s)/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]\s|\d+\.\s)/, ""));
        i++;
      }
      out.push(
        <div key={`l${key++}`} style={{ margin: "4px 0", paddingLeft: 18 }}>
          {items.map((item, idx) => (
            <div key={idx}>
              {ordered ? `${idx + 1}. ` : "• "}
              {inline(item, `l${key}-${idx}`)}
            </div>
          ))}
        </div>,
      );
      continue;
    }

    // Paragraph (gộp đến dòng trống)
    if (line.trim() !== "") {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() !== "" && !/^(#{1,4}\s|```|\s*>\s?|\s*([-*+]\s|\d+\.\s))/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      out.push(
        <p key={`p${key++}`} style={{ margin: "6px 0" }}>
          {inline(buf.join("\n"), `p${key}`)}
        </p>,
      );
      continue;
    }

    i++;
  }
  return out;
}

export default markdownToReact;