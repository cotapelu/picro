// Web UI entry — mount React DOM + khởi tạo HttpControllerBridge.
//
// Trang được HttpServer serve từ cùng origin (127.0.0.1:<port>). URL mà
// `picro --web` mở trong Chrome --app chứa TICKET MỘT LẦN (F-11 — AUDIT.md):
// trang đổi ticket lấy token auth qua POST /api/auth/exchange, nên token dài
// hạn không bao giờ xuất hiện trong URL/browser history/ps. URL cũ `?token=`
// vẫn được chấp nhận (tương thích ngược). Bridge nạp snapshot (GET /api/state)
// trước khi mount lần đầu.
import React from "react";
import { createRoot } from "react-dom/client";
import { HttpControllerBridge } from "./http-controller-bridge.js";

/**
 * Resolve token auth: đổi ticket one-time trong URL lấy token, hoặc chấp nhận
 * URL cũ `?token=`. Trả về "" khi không có credential nào trong URL.
 */
async function resolveToken(): Promise<string> {
  const params = new URLSearchParams(window.location.search);
  const legacyToken = params.get("token");
  if (legacyToken) return legacyToken;
  const ticket = params.get("ticket");
  if (!ticket) return "";
  const res = await fetch("/api/auth/exchange", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticket }),
  });
  if (!res.ok) throw new Error(`ticket exchange failed: HTTP ${res.status}`);
  const data: unknown = await res.json();
  if (typeof data !== "object" || data === null || !("token" in data)) {
    throw new Error("exchange response has no token");
  }
  const token = (data as { token: unknown }).token;
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("exchange response has no token");
  }
  return token;
}

async function bootstrap(): Promise<void> {
  const token = await resolveToken();
  if (!token) {
    document.title = "picro — thiếu token";
    return;
  }
  const bridge = new HttpControllerBridge({
    baseUrl: window.location.origin,
    token,
  });
  await bridge.ready();

  const { WebApp } = await import("./WebApp.js");
  const rootElement = document.getElementById("root");
  if (rootElement === null) return;
  const root = createRoot(rootElement);
  root.render(React.createElement(WebApp, { bridge }));
}

void bootstrap().catch((err: unknown) => {
  document.title = "picro — lỗi khởi động";
  const el = document.getElementById("root");
  if (el) {
    el.textContent = `Không kết nối được backend: ${err instanceof Error ? err.message : String(err)}`;
  }
});