// TrustOverlay (Web) — thông tin tin cậy thư mục. Chỉ hiển thị (quyết định
// tin cậy đi qua luồng controller; Ink cũng chỉ hiển thị). Esc → handleEscape.
import React from "react";
import type { HttpControllerBridge } from "../../http-controller-bridge.js";

export const TrustOverlay: React.FC<{
  bridge: HttpControllerBridge;
  cwd?: string;
  projectTrusted?: boolean;
}> = ({ bridge, cwd, projectTrusted }) => (
  <div data-testid="web-overlay-trust" onKeyDown={(e) => e.key === "Escape" && bridge.handleEscape()}>
    <div style={{ fontWeight: 600, marginBottom: 8 }}>Tin cậy thư mục</div>
    <div style={{ color: "#8b949e" }}>{cwd ?? "."}</div>
    <div style={{ marginTop: 8 }}>
      Trạng thái: {projectTrusted ? "đã tin cậy (project)" : "chưa tin cậy — thao tác ghi file sẽ hỏi xác nhận"}
    </div>
    <div style={{ marginTop: 8, color: "#8b949e", fontSize: 12 }}>Nhấn Esc để đóng.</div>
  </div>
);

export default TrustOverlay;