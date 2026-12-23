// LoginOverlay (Web) — quản lý API key theo provider. Dùng CHUNG nguồn dữ
// liệu với Ink (contract getAuthProviders). Không nút giả: mỗi hành động gọi
// backend thật (setApiKey/removeApiKey).
import React, { useState } from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";

const ProviderRow = ({ p, selected, hasKey, onSelect, onRemove }: {
  p: { id: string; name: string; hasKey: boolean };
  selected: string | undefined;
  hasKey: boolean;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
}) => {
  return (
    <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0" }}>
      <span
        role="button"
        tabIndex={0}
        data-testid="web-login-provider"
        onClick={() => onSelect(p.id)}
        style={{ flex: 1, cursor: "pointer", color: selected === p.id ? "#58a6ff" : "#c9d1d9" }}
      >
        {p.name} <span style={{ color: hasKey ? "#3fb950" : "#8b949e" }}>({p.id})</span>
        {hasKey ? " ✓ đã có key" : ""}
      </span>
      {hasKey ? (
        <button
          data-testid="web-login-remove"
          onClick={() => onRemove(p.id)}
          style={{ background: "transparent", color: "#f85149", border: "1px solid #f85149", borderRadius: 4, padding: "1px 8px", cursor: "pointer" }}
        >
          Xoá
        </button>
      ) : null}
    </div>
  );
};

const KeyInput = ({ selected, apiKey, busy, onChange, onKeyDown, onSave }: {
  selected: string | undefined;
  apiKey: string;
  busy: boolean;
  onChange: (v: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onSave: () => void;
}) => {
  return (
    <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
      <input
        autoFocus
        type="password"
        value={apiKey}
        placeholder={`API key cho ${selected}…`}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        style={{ flex: 1, background: "#0d1117", color: "#c9d1d9", border: "1px solid #30363d", borderRadius: 6, padding: 6 }}
      />
      <button
        data-testid="web-login-save"
        disabled={busy || apiKey.trim().length === 0}
        onClick={onSave}
        style={{ background: "#238636", color: "#fff", border: 0, borderRadius: 6, padding: "0 14px", cursor: "pointer" }}
      >
        Lưu
      </button>
    </div>
  );
};

async function handleSave(
  provider: string,
  key: string,
  bridge: HttpControllerBridge,
  setBusy: React.Dispatch<React.SetStateAction<boolean>>,
  setKey: React.Dispatch<React.SetStateAction<string>>,
  setSelected: React.Dispatch<React.SetStateAction<string | undefined>>,
): Promise<void> {
  setBusy(true);
  try {
    await bridge.setApiKey(provider, key);
    setKey("");
    setSelected(undefined);
  } finally {
    setBusy(false);
  }
}

export const LoginOverlay: React.FC<{
  bridge: HttpControllerBridge;
  mode?: string;
}> = ({ bridge, mode }) => {
  const providers = bridge.getAuthProviders();
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <div data-testid="web-overlay-login">
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
        <b>{mode === "logout" ? "Đăng xuất (xoá API key)" : "Đăng nhập (API key)"}</b>
        <button onClick={() => bridge.handleEscape()} style={{ background: "transparent", color: "#8b949e", border: 0, cursor: "pointer" }}>
          ✕
        </button>
      </div>

      {providers.map((p) => (
        <ProviderRow
          p={p}
          selected={selected}
          hasKey={p.hasKey}
          onSelect={setSelected}
          onRemove={(id) => void bridge.removeApiKey(id)}
        />
      ))}

      {selected ? (
        <KeyInput
          selected={selected}
          apiKey={key}
          busy={busy}
          onChange={setKey}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleSave(selected, key, bridge, setBusy, setKey, setSelected);
            if (e.key === "Escape") setSelected(undefined);
          }}
          onSave={() => void handleSave(selected, key, bridge, setBusy, setKey, setSelected)}
        />
      ) : null}
    </div>
  );
};

export default LoginOverlay;