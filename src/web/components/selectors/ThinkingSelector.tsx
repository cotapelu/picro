// ThinkingSelector (Web) — chọn cấp độ suy nghĩ. Chỉ vẽ; chọn → bridge.runCommand("thinking", level).
import React from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";

export const ThinkingSelector: React.FC<{
  bridge: HttpControllerBridge;
  levels: string[];
  current?: string;
}> = ({ bridge, levels, current }) => (
  <div data-testid="web-overlay-thinking">
    {levels.map((level) => (
      <div
        key={level}
        role="button"
        tabIndex={0}
        data-testid="web-thinking-item"
        onClick={() => void bridge.runCommand("thinking", level)}
        onKeyDown={(e) => {
          if (e.key === "Escape") bridge.handleEscape();
        }}
        style={{ padding: "4px 8px", borderRadius: 4, cursor: "pointer", color: level === current ? "#58a6ff" : "#c9d1d9" }}
      >
        {level}
      </div>
    ))}
  </div>
);

export default ThinkingSelector;