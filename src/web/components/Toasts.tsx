// Toasts (Web) — thông báo tạm. Chỉ vẽ.
import React from "react";
import type { ToastLike } from "../../modes/interactive/controller-bridge.js";

const COLORS: Record<ToastLike["type"], string> = {
  info: "#58a6ff",
  success: "#3fb950",
  error: "#f85149",
  warning: "#d29922",
};

export const Toasts: React.FC<{ toasts: ToastLike[] }> = ({ toasts }) => {
  if (toasts.length === 0) return null;
  return (
    <div
      data-testid="web-toasts"
      style={{ position: "fixed", right: 12, bottom: 92, display: "flex", flexDirection: "column", gap: 6 }}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          style={{
            background: "#161b22",
            border: `1px solid ${COLORS[t.type] ?? "#30363d"}`,
            color: COLORS[t.type] ?? "#c9d1d9",
            borderRadius: 6,
            padding: "6px 10px",
            fontSize: 12,
          }}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
};

export default Toasts;