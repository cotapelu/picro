// WebApp — shell của Web UI. Song song với tui/ink/App.tsx: đọc contract
// (bridge), render DOM. KHÔNG chứa logic backend; mọi thao tác đi qua bridge.
import React, { useEffect, useState } from "react";
import type { HttpControllerBridge } from "./http-controller-bridge.js";
import type { IndicatorState, OverlayRequest, ToastLike } from "../modes/interactive/controller-bridge.js";
import { Transcript } from "./components/Transcript.js";
import { MessageInput } from "./components/MessageInput.js";
import { Toasts } from "./components/Toasts.js";
import { OverlayHost } from "./components/OverlayHost.js";

export interface WebAppProps {
  bridge: HttpControllerBridge;
}

export const WebApp: React.FC<WebAppProps> = ({ bridge }) => {
  const [indicator, setIndicator] = useState<IndicatorState>({ kind: "none" });
  const [toasts, setToasts] = useState<ToastLike[]>(bridge.getToasts());
  const [overlay, setOverlay] = useState<OverlayRequest>({ kind: "none" });
  // State cho messages/status: bridge cập nhật cache NGOÀI React (WS events) nên
  // phải có listener trigger re-render — trước đây WebApp KHÔNG subscribe
  // onMessage/onStatusChange ⇒ transcript/status treo mãi snapshot ban đầu.
  const [, setRevision] = useState(0);
  const bump = (): void => setRevision((v) => v + 1);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    // Đăng ký TRỰC TIẾP (bridge onX trả unsubscribe). Pattern cũ bọc trong thunk
    // `() => bridge.onX(cb)` chỉ chạy lúc CLEANUP ⇒ listener không bao giờ được
    // đăng ký trong khi mount ⇒ WebApp không nhận được event realtime nào.
    unsubs.push(bridge.onIndicator(setIndicator));
    unsubs.push(bridge.onMessage(bump));
    unsubs.push(bridge.onStatusChange(bump));
    unsubs.push(bridge.onToast((toast) => setToasts((prev) => [...prev, toast])));
    unsubs.push(bridge.onOverlayRequest(setOverlay));
    unsubs.push(bridge.onOverlayClose(() => setOverlay({ kind: "none" })));
    const timer = window.setInterval(() => {
      // Toast hết hạn: backend là chủ thời hạn; Web chỉ lọc theo createdAt+duration.
      setToasts(bridge.getToasts());
    }, 1000);
    return () => {
      unsubs.forEach((fn) => fn());
      window.clearInterval(timer);
    };
  }, [bridge]);

  const status = bridge.getStatus();

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <header
        style={{
          padding: "6px 12px",
          borderBottom: "1px solid #30363d",
          display: "flex",
          gap: 16,
          fontSize: 12,
          color: "#8b949e",
        }}
      >
        <span data-testid="web-model">{status.model}</span>
        <span data-testid="web-tokens">{status.tokens}</span>
        <span>{status.cwd}</span>
        {status.sessionName ? <span>{status.sessionName}</span> : null}
        {indicator.kind !== "none" ? (
          <span style={{ color: "#58a6ff" }} data-testid="web-indicator">
            {indicator.kind === "working" ? indicator.message : indicator.kind}
          </span>
        ) : null}
      </header>

      <main style={{ flex: 1, overflow: "auto", padding: "8px 12px" }}>
        <Transcript bridge={bridge} />
      </main>

      <Toasts toasts={toasts} />
      <MessageInput bridge={bridge} />
      {overlay.kind !== "none" ? <OverlayHost bridge={bridge} overlay={overlay} /> : null}
    </div>
  );
};

export default WebApp;