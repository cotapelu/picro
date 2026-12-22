// MessageInput (Web) — ô nhập + gửi. Enter gửi, Alt+Enter xếp hàng follow-up.
// Mỗi lần gõ đồng bộ editor state lên backend (Rào cản 3) để backend hooks
// (Ctrl+D kiểm tra rỗng…) đọc đúng trạng thái.
import React, { useState } from "react";
import type { HttpControllerBridge } from "../http-controller-bridge.js";

const TEXTAREA_STYLE: React.CSSProperties = {
  flex: 1,
  background: "#0d1117",
  color: "#c9d1d9",
  border: "1px solid #30363d",
  borderRadius: 6,
  padding: 8,
  font: "inherit",
  resize: "vertical" as React.CSSProperties["resize"],
};

const SEND_BUTTON_STYLE = {
  background: "#238636",
  color: "#fff",
  border: 0,
  borderRadius: 6,
  padding: "0 16px",
  cursor: "pointer",
};

const QUEUE_WRAPPER_STYLE = {
  borderTop: "1px solid #30363d",
  padding: 12,
};

const QUEUE_TEXT_STYLE = {
  color: "#8b949e",
  fontSize: 12,
  marginBottom: 6,
};

const CONTAINER_STYLE = {
  display: "flex",
  gap: 8,
};

function handleKeyDown(
  e: React.KeyboardEvent<HTMLTextAreaElement>,
  text: string,
  send: () => void,
  sync: (value: string) => void,
  bridge: HttpControllerBridge,
): void {
  if (e.key === "Enter" && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    send();
  } else if (e.key === "Enter" && e.altKey) {
    e.preventDefault();
    const trimmed = text.trim();
    if (trimmed) {
      sync("");
      void bridge.queueFollowUp(trimmed);
    }
  }
}

export const MessageInput: React.FC<{ bridge: HttpControllerBridge }> = ({ bridge }) => {
  const [text, setText] = useState("");
  const queue = bridge.getQueue();

  const sync = (value: string): void => {
    setText(value);
    bridge.pushEditorState(value, value.length);
  };

  const send = (): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    sync("");
    void bridge.sendMessage(trimmed);
  };

  return (
    <div style={QUEUE_WRAPPER_STYLE}>
      {queue.followUp.length + queue.steering.length > 0 ? (
        <div style={QUEUE_TEXT_STYLE} data-testid="web-queue">
          Hàng đợi: {queue.followUp.length + queue.steering.length}
        </div>
      ) : null}
      <div style={CONTAINER_STYLE}>
        <textarea
          data-testid="web-input"
          value={text}
          rows={2}
          placeholder="Nhập tin nhắn… (Enter gửi · Alt+Enter xếp hàng)"
          onChange={(e) => sync(e.target.value)}
          onKeyDown={(e) => handleKeyDown(e, text, send, sync, bridge)}
          style={TEXTAREA_STYLE}
        />
        <button
          data-testid="web-send"
          onClick={send}
          style={SEND_BUTTON_STYLE}
        >
          Gửi
        </button>
      </div>
    </div>
  );
};

export default MessageInput;