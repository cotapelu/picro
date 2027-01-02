// SettingsSelector (Web) — bảng cài đặt. Chỉ vẽ; đổi giá trị → bridge.updateSetting.
import React from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";
import type { SettingRow } from "../../../modes/interactive/types.js";

export const SettingsSelector: React.FC<{
  bridge: HttpControllerBridge;
  settings: SettingRow[];
}> = ({ bridge, settings }) => {
  const cycle = (row: SettingRow): void => {
    if (!row.values || row.values.length === 0) return;
    const idx = row.values.indexOf(row.value);
    const next = row.values[(idx + 1) % row.values.length];
    if (next !== undefined) bridge.updateSetting?.(row.id, next);
  };

  return (
    <div data-testid="web-overlay-settings">
      {settings.map((row) => (
        <div
          key={row.id}
          role="button"
          tabIndex={0}
          data-testid="web-setting-row"
          onClick={() => cycle(row)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              cycle(row);
            }
            if (e.key === "Escape") bridge.handleEscape();
          }}
          style={{ display: "flex", justifyContent: "space-between", padding: "4px 8px", borderRadius: 4, cursor: row.values ? "pointer" : "default" }}
        >
          <span>{row.label}</span>
          <span style={{ color: row.values ? "#58a6ff" : "#8b949e" }}>{row.value}</span>
        </div>
      ))}
    </div>
  );
};

export default SettingsSelector;