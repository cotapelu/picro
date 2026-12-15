// SessionSelector (Web) — chọn phiên. Chỉ vẽ; chọn → bridge.runCommand("sessions", id).
import React, { useMemo, useState } from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";
import type { SessionInfo } from "../../../modes/interactive/controller-bridge.js";

const fmt = (ms?: number): string => (ms ? new Date(ms).toLocaleString("vi-VN") : "");

export const SessionSelector: React.FC<{
  bridge: HttpControllerBridge;
  sessions: SessionInfo[];
}> = ({ bridge, sessions }) => {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) =>
      `${s.name ?? ""} ${s.id} ${s.firstMessage ?? ""}`.toLowerCase().includes(q),
    );
  }, [sessions, query]);

  return (
    <div data-testid="web-overlay-session">
      <input
        autoFocus
        value={query}
        placeholder="Lọc phiên…"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") bridge.handleEscape();
        }}
        style={{ width: "100%", marginBottom: 8, background: "#0d1117", color: "#c9d1d9", border: "1px solid #30363d", borderRadius: 6, padding: 6 }}
      />
      {filtered.map((s) => (
        <div
          key={s.id}
          role="button"
          tabIndex={0}
          data-testid="web-session-item"
          onClick={() => void bridge.runCommand("sessions", s.id)}
          style={{ padding: "4px 8px", borderRadius: 4, cursor: "pointer" }}
        >
          <div>{s.name ?? s.firstMessage ?? s.id}</div>
          <div style={{ color: "#8b949e", fontSize: 12 }}>
            {s.messageCount ?? 0} tin nhắn · {fmt(s.modified)}
          </div>
        </div>
      ))}
    </div>
  );
};

export default SessionSelector;