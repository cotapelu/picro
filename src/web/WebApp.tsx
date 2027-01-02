// WebApp — shell của Web UI. Song song với tui/ink/App.tsx: đọc contract
// (bridge), render DOM. KHÔNG chứa logic backend; mọi thao tác đi qua bridge.
import React, { useEffect, useRef, useState } from "react";
import type { HttpControllerBridge } from "./http-controller-bridge.js";
import type { IndicatorState, OverlayRequest, ToastLike } from "../modes/interactive/controller-bridge.js";
import { Transcript } from "./components/Transcript.js";
import { MessageInput } from "./components/MessageInput.js";
import { Toasts } from "./components/Toasts.js";
import { OverlayHost } from "./components/OverlayHost.js";

const MS_PER_SECOND = 1000;

export interface WebAppProps {
  bridge: HttpControllerBridge;
}

/**
 * Custom hook: kết nối các sự kiện từ bridge vào trạng thái local của WebApp.
 * Bao gồm: indicator, message/status revision, toast (có xử lý removed flag),
 * overlay request/close, và polling danh sách toast mỗi giây.
 */
function useBridgeSubscriptions(
  bridge: HttpControllerBridge,
  setIndicator: React.Dispatch<React.SetStateAction<IndicatorState>>,
  setToasts: React.Dispatch<React.SetStateAction<ToastLike[]>>,
  setOverlay: React.Dispatch<React.SetStateAction<OverlayRequest>>,
  bump: () => void,
): void {
  useEffect(() => {
    const unsubs: Array<() => void> = [];
    unsubs.push(bridge.onIndicator(setIndicator));
    unsubs.push(bridge.onMessage(bump));
    unsubs.push(bridge.onStatusChange(bump));
    // Honor the `removed` flag: the backend tells us exactly which toast went
    // away. Appending blindly made expired toasts re-appear and the list grow.
    const handleToast = (toast: ToastLike, removed?: boolean): void => {
      setToasts((prev) => (removed ? prev.filter((t) => t.id !== toast.id) : [...prev, toast]));
    };
    unsubs.push(bridge.onToast(handleToast));
    unsubs.push(bridge.onOverlayRequest(setOverlay));
    unsubs.push(bridge.onOverlayClose(() => setOverlay({ kind: "none" })));
    const timer = window.setInterval(() => {
      setToasts(bridge.getToasts());
    }, MS_PER_SECOND);
    return () => {
      unsubs.forEach((fn) => fn());
      window.clearInterval(timer);
    };
  }, [bridge, setIndicator, setToasts, setOverlay, bump]);
}

/**
 * Custom hook: đếm ngược giây cho indicator kiểu 'retry' trên web UI.
 * Khi indicator không phải 'retry' hoặc hết thời gian, reset về 0.
 */
function useRetryCountdown(
  indicator: IndicatorState,
  setRetrySecondsLeft: React.Dispatch<React.SetStateAction<number>>,
): void {
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (indicator.kind === "retry" && indicator.delayMs) {
      setRetrySecondsLeft(Math.ceil(indicator.delayMs / MS_PER_SECOND));
      retryTimerRef.current = window.setInterval(() => {
        setRetrySecondsLeft((s) => {
          if (s <= 1) {
            if (retryTimerRef.current) {
              window.clearInterval(retryTimerRef.current);
              retryTimerRef.current = null;
            }
            return 0;
          }
          return s - 1;
        });
      }, MS_PER_SECOND);
    } else {
      if (retryTimerRef.current) {
        window.clearInterval(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      setRetrySecondsLeft(0);
    }
    return () => {
      if (retryTimerRef.current) {
        window.clearInterval(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [indicator, setRetrySecondsLeft]);
}

function renderHeader(
  status: any,
  indicator: IndicatorState,
  retrySecondsLeft: number,
): React.ReactNode {
  return (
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
          {indicator.kind === "working"
            ? indicator.message
            : indicator.kind === "retry"
            ? retrySecondsLeft > 0
              ? `Thử lại ${indicator.attempt}/${indicator.maxAttempts} sau ${retrySecondsLeft}s...`
              : `Thử lại ${indicator.attempt}/${indicator.maxAttempts}...`
            : indicator.kind}
        </span>
      ) : null}
    </header>
  );
}

export const WebApp: React.FC<WebAppProps> = ({ bridge }) => {
  const [indicator, setIndicator] = useState<IndicatorState>({ kind: "none" });
  const [retrySecondsLeft, setRetrySecondsLeft] = useState(0);
  const [toasts, setToasts] = useState<ToastLike[]>(bridge.getToasts());
  const [overlay, setOverlay] = useState<OverlayRequest>({ kind: "none" });
  const [, setRevision] = useState(0);
  const bump = (): void => setRevision((v) => v + 1);

  useBridgeSubscriptions(bridge, setIndicator, setToasts, setOverlay, bump);
  useRetryCountdown(indicator, setRetrySecondsLeft);

  const status = bridge.getStatus();

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {renderHeader(status, indicator, retrySecondsLeft)}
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
