// ForkSelector (Web) — fork phiên tại tin nhắn. Chọn → bridge.fork (contract).
import React, { useState } from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";
import { MAX_LINE_PREVIEW } from "../../../ui-shared/constants.js";

export const ForkSelector: React.FC<{
  bridge: HttpControllerBridge;
  messages: Array<{ entryId: string; text: string }>;
  initialSelectedId?: string;
}> = ({ bridge, messages, initialSelectedId }) => {
  const [selected, setSelected] = useState<string | undefined>(initialSelectedId);
  return (
    <div data-testid="web-overlay-fork">
      <div style={{ color: "#8b949e", fontSize: 12, marginBottom: 8 }}>Fork từ tin nhắn:</div>
      {messages.map((m) => (
        <div
          key={m.entryId}
          role="button"
          tabIndex={0}
          data-testid="web-fork-item"
          onClick={() => setSelected(m.entryId)}
          onDoubleClick={() => void bridge.fork?.(m.entryId)}
          onKeyDown={(e) => {
            if (e.key === "Escape") bridge.handleEscape();
            if (e.key === "Enter" && selected !== undefined && selected !== "") void bridge.fork?.(selected);
          }}
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            cursor: "pointer",
            color: m.entryId === selected ? "#58a6ff" : "#c9d1d9",
          }}
        >
          {m.text.slice(0, MAX_LINE_PREVIEW) || m.entryId}
        </div>
      ))}
      <button
        onClick={() => { if (selected !== undefined && selected !== "") void bridge.fork?.(selected); }}
        style={{ marginTop: 8, background: "#238636", color: "#fff", border: 0, borderRadius: 6, padding: "6px 14px", cursor: "pointer" }}
      >
        Fork
      </button>
    </div>
  );
};

export default ForkSelector;