// HelpOverlay (Web) — nội dung trợ giúp dùng chung (ui-shared/help/help-content.ts).
// Ink HelpBody import cùng nguồn — không nhân bản nội dung.
import React from "react";
import { HELP_COMMANDS, HELP_KEYS } from "../../../ui-shared/help/help-content.js";

const row: React.CSSProperties = { display: "flex", gap: 12, padding: "1px 0" };

export const HelpOverlay: React.FC = () => (
  <div data-testid="web-overlay-help">
    <div style={{ fontWeight: 600, margin: "4px 0" }}>Trợ giúp</div>
    {HELP_COMMANDS.map((e) => (
      <div key={e.command} style={row}>
        <code style={{ color: "#8b949e", minWidth: 170 }}>{e.command}</code>
        <span>{e.description}</span>
      </div>
    ))}
    <div style={{ fontWeight: 600, margin: "10px 0 4px" }}>Phím tắt</div>
    {HELP_KEYS.map((e) => (
      <div key={e.command} style={row}>
        <code style={{ color: "#8b949e", minWidth: 170 }}>{e.command}</code>
        <span>{e.description}</span>
      </div>
    ))}
  </div>
);

export default HelpOverlay;