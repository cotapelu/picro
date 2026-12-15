// ModelSelector (Web) — chọn mô hình. Chỉ vẽ; chọn → bridge.runCommand("model", "provider/id").
import React, { useMemo, useState } from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";

export interface WebModelItem {
  id: string;
  provider: string;
  name?: string;
}

export const ModelSelector: React.FC<{
  bridge: HttpControllerBridge;
  models: WebModelItem[];
  current?: string;
}> = ({ bridge, models, current }) => {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => `${m.provider}/${m.id} ${m.name ?? ""}`.toLowerCase().includes(q));
  }, [models, query]);

  return (
    <div data-testid="web-overlay-model">
      <input
        autoFocus
        value={query}
        placeholder="Lọc mô hình…"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") bridge.handleEscape();
        }}
        style={{ width: "100%", marginBottom: 8, background: "#0d1117", color: "#c9d1d9", border: "1px solid #30363d", borderRadius: 6, padding: 6 }}
      />
      {filtered.map((m) => (
        <div
          key={`${m.provider}/${m.id}`}
          role="button"
          tabIndex={0}
          data-testid="web-model-item"
          onClick={() => void bridge.runCommand("model", `${m.provider}/${m.id}`)}
          style={{
            padding: "4px 8px",
            borderRadius: 4,
            cursor: "pointer",
            color: m.id === current ? "#58a6ff" : "#c9d1d9",
          }}
        >
          {m.provider}/{m.id}
          {m.name ? <span style={{ color: "#8b949e" }}> — {m.name}</span> : null}
        </div>
      ))}
    </div>
  );
};

export default ModelSelector;