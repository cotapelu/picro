// ThemeSelector (Web) — chọn chủ đề. Chỉ vẽ; chọn → bridge.runCommand("theme", name).
import React from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";

export const ThemeSelector: React.FC<{
  bridge: HttpControllerBridge;
  themes: string[];
  current?: string;
}> = ({ bridge, themes, current }) => (
  <div data-testid="web-overlay-theme">
    {themes.map((name) => (
      <div
        key={name}
        role="button"
        tabIndex={0}
        data-testid="web-theme-item"
        onClick={() => void bridge.runCommand("theme", name)}
        onKeyDown={(e) => {
          if (e.key === "Escape") bridge.handleEscape();
        }}
        style={{ padding: "4px 8px", borderRadius: 4, cursor: "pointer", color: name === current ? "#58a6ff" : "#c9d1d9" }}
      >
        {name}
      </div>
    ))}
  </div>
);

export default ThemeSelector;