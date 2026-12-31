// Transcript (Web) — render DOM từ bridge.getTranscript(). Chỉ vẽ.
// Markdown (user/assistant) render qua ui-shared/markdown/markdown-html (React
// nodes, escape text — không dùng innerHTML).
import React from "react";
import type { HttpControllerBridge } from "../http-controller-bridge.js";
import type { TranscriptItem } from "../../modes/interactive/controller-bridge.js";
import { markdownToReact } from "../../ui-shared/markdown/markdown-html.js";

const MAX_TRANSCRIPT_LENGTH = 4000;

const box: React.CSSProperties = {
  border: "1px solid #30363d",
  borderRadius: 6,
  padding: "6px 10px",
  margin: "6px 0",
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
};

function toolText(item: TranscriptItem): string {
  const result = item.toolResult;
  const parts: string[] = [];
  if (item.toolArgs) parts.push(typeof item.toolArgs === "string" ? item.toolArgs : JSON.stringify(item.toolArgs));
  if (result) {
    for (const block of result.content ?? []) {
      if (block.text) parts.push(block.text);
    }
  }
  return parts.join("\n").slice(0, MAX_TRANSCRIPT_LENGTH);
}

function renderAssistantItem(item: TranscriptItem): React.ReactNode {
  return (
    <div key={item.id} style={box}>
      {item.thinking ? <div style={{ color: "#8b949e", fontStyle: "italic" }}>{item.thinking}</div> : null}
      <div>{item.text ? markdownToReact(item.text) : null}</div>
      {item.errorMessage ? <div style={{ color: "#f85149" }}>{item.errorMessage}</div> : null}
    </div>
  );
}

function renderToolItem(item: TranscriptItem): React.ReactNode {
  return (
    <div key={item.id} style={{ ...box, borderColor: item.toolResult?.isError ? "#f85149" : "#30363d" }}>
      <div style={{ color: "#d2a8ff", fontSize: 12 }}>{item.toolName}</div>
      <pre style={{ margin: "4px 0 0", fontSize: 12, color: "#c9d1d9" }}>{toolText(item)}</pre>
    </div>
  );
}

function renderItem(item: TranscriptItem): React.ReactNode {
  switch (item.kind) {
    case "user":
      return renderUserItem(item);
    case "assistant":
      return renderAssistantItem(item);
    case "tool":
      return renderToolItem(item);
    case "bash":
      return renderBashItem(item);
    case "compaction":
      return renderCompactionItem(item);
    default:
      return renderFallbackItem(item);
  }
}

/** Render a user message item. */
function renderUserItem(item: TranscriptItem): React.ReactNode {
  return (
    <div key={item.id} style={{ ...box, background: "#161b22" }}>
      {item.text ? markdownToReact(item.text) : null}
    </div>
  );
}

/** Render a bash command item. */
function renderBashItem(item: TranscriptItem): React.ReactNode {
  return (
    <div key={item.id} style={box}>
      <div style={{ color: "#79c0ff" }}>$ {item.command}</div>
      <pre style={{ margin: "4px 0 0", fontSize: 12 }}>{item.output}</pre>
    </div>
  );
}

/** Render a compaction summary item. */
function renderCompactionItem(item: TranscriptItem): React.ReactNode {
  return (
    <div key={item.id} style={{ ...box, borderStyle: "dashed", color: "#8b949e" }}>
      [nén ngữ cảnh] {item.summary ?? ""}
    </div>
  );
}

/** Render an item without a dedicated renderer. */
function renderFallbackItem(item: TranscriptItem): React.ReactNode {
  return (
    <div key={item.id} style={{ ...box, color: "#8b949e" }}>
      {item.text ?? item.label ?? item.summary ?? item.kind}
    </div>
  );
}

export const Transcript: React.FC<{ bridge: HttpControllerBridge }> = ({ bridge }) => {
  const items = bridge.getTranscript();
  return <div data-testid="web-transcript">{items.map(renderItem)}</div>;
};

export default Transcript;