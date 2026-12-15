// Web UI entry — mount React DOM + khởi tạo HttpControllerBridge.
//
// Trang được HttpServer serve từ cùng origin (127.0.0.1:<port>); token auth
// nằm trong query string của URL mà `picro --web` mở trong Chrome --app
// (TODO §2.5). Bridge nạp snapshot (GET /api/state) trước khi mount lần đầu.
import React from "react";
import { createRoot } from "react-dom/client";
import { HttpControllerBridge } from "./http-controller-bridge.js";

function readToken(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get("token") ?? "";
}

async function bootstrap(): Promise<void> {
  const token = readToken();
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
  const root = createRoot(document.getElementById("root")!);
  root.render(React.createElement(WebApp, { bridge }));
}

void bootstrap().catch((err: unknown) => {
  document.title = "picro — lỗi khởi động";
  const el = document.getElementById("root");
  if (el) {
    el.textContent = `Không kết nối được backend: ${err instanceof Error ? err.message : String(err)}`;
  }
});