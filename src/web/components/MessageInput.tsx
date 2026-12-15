// MessageInput (Web) — ô nhập + gửi. Enter gửi, Alt+Enter xếp hàng follow-up.
// Mỗi lần gõ đồng bộ editor state lên backend (Rào cản 3) để backend hooks
// (Ctrl+D kiểm tra rỗng…) đọc đúng trạng thái.
import React, { useState } from "react";
import type { HttpControllerBridge } from "../http-controller-bridge.js";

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
    <div style={{ borderTop: "1px solid #30363d", padding: 12 }}>
      {queue.followUp.length + queue.steering.length > 0 ? (
        <div style={{ color: "#8b949e", fontSize: 12, marginBottom: 6 }} data-testid="web-queue">
          Hàng đợi: {queue.followUp.length + queue.steering.length}
        </div>
      ) : null}
      <div style={{ display: "flex", gap: 8 }}>
        <textarea
          data-testid="web-input"
          value={text}
          rows={2}
          placeholder="Nhập tin nhắn… (Enter gửi · Alt+Enter xếp hàng)"
          onChange={(e) => sync(e.target.value)}
          onKeyDown={(e) => {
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
          }}
          style={{
            flex: 1,
            background: "#0d1117",
            color: "#c9d1d9",
            border: "1px solid #30363d",
            borderRadius: 6,
            padding: 8,
            font: "inherit",
            resize: "vertical",
          }}
        />
        <button
          data-testid="web-send"
          onClick={send}
          style={{
            background: "#238636",
            color: "#fff",
            border: 0,
            borderRadius: 6,
            padding: "0 16px",
            cursor: "pointer",
          }}
        >
          Gửi
        </button>
      </div>
    </div>
  );
};

export default MessageInput;