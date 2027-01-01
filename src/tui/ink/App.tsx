// App - giao diện gốc của chế độ tương tác (tầng view)

// Bắt chước nguyên tắc pi-mono InteractiveMode + ChatViewport:
//   - Header cố định đầu màn hình
//   - Transcript chiếm toàn bộ không gian còn lại (grow 1, shrink 1, minSize 1)
//   - Dock nhập liệu cố định đáy (shrink 1, minSize 3 cho editor)
//   - Overlay (selector/dialog) thay cho ô nhập — editor bị thay bằng selector
//     đang mở, đúng như showSelector() của pi-mono
//   - Trạng thái (working/compaction/retry) nằm trong dock, ngay trên editor
//   - Cuộn transcript theo DÒNG HIỂN THỊ (không theo số tin nhắn), có follow-end
//   - Tool output mở rộng/thu gọn bằng Ctrl+T (như pi-mono setToolsExpanded)
// Port sang Ink TSX, khong copy code truc iep.
//
// Iteration 104: tách sang AppOverlays.tsx (renderOverlay), AppSections.tsx
// (AppView + các vùng), AppBindings.ts (controller bindings + dispatch action),
// AppHooks.ts (state/handlers). App giữ orchestration mỏng. Public API (App,
// AppProps, OverlayKind) giữ nguyên.
/* eslint-disable complexity, @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any */

import React, { useMemo, useState } from "react";
import { useWindowSize } from "ink";
import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { InteractiveControllerLike } from "./controller-bridge.js";
import { AppView } from "./AppSections.js";
import { renderOverlay } from "./AppOverlays.js";
import { useAppState } from "./AppHooks.js";

// Re-export: public API cũ của App.tsx.
export type { OverlayKind } from "./AppOverlays.js";

export interface AppProps {
  runtime: AgentSessionRuntimeInterface;
  /** Cầu nối duy nhất tới logic app (xem controller-bridge.ts). */
  controller: InteractiveControllerLike;
  /** Tin nhắn ban đầu (từ CLI @file / prompt / messages). Gửi sau khi TUI mount. */
  initialMessages?: string[];
  /** Chế độ giao diện: "compact" hoặc "full". */
  layout?: "compact" | "full";
}

const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

/** Số dòng chrome ước tính (header + dock nhập + status + footer + keybindings). */
// Tăng margin an toàn: status indicator (1) + pending messages (có thể nhiều) + footer (1) + header (1) + keybindings (1) + margin (3) = ~8-12.
// Dùng 12 thay vì 10 để tránh frame > terminal khi có pending messages/status khi streaming.
const CHROME_LINES = 12;
/** Số dòng cơ bản của ô nhập khi rỗng (dock trừ đi phần vượt mức này). */
const EDITOR_BASE_LINES = 1;
/** Chiều cao tối thiểu của vùng transcript. */
const MIN_TRANSCRIPT_LINES = 5;
/** Bước cuộn khi nhấn PageUp/PageDown. */
const PAGE_OVERLAP = 2;

void EDITOR_BASE_LINES;
void PAGE_OVERLAP;

export const App: React.FC<AppProps> = ({
  runtime,
  controller,
  initialMessages,
  layout = "compact",
}) => {
  const { columns, rows } = useWindowSize();
  const width = columns || DEFAULT_COLUMNS;
  /** Số dòng terminal dành cho transcript (trừ chrome header/dock/footer). */
  const viewportHeight = useMemo(
    () => Math.max(MIN_TRANSCRIPT_LINES, (rows || DEFAULT_ROWS) - CHROME_LINES),
    [rows],
  );
  const app = useAppState(controller, runtime, initialMessages);
  const [scrollLines, setScrollLines] = useState(0);

  const overlayNode = useMemo(
    () =>
      renderOverlay({
        kind: app.overlay,
        props: app.overlayProps,
        controller,
        runtime,
        width,
        onClose: app.closeOverlay,
      }),
    [app.overlay, app.overlayProps, width, app.closeOverlay, app.refresh],
  );

  return (
    <AppView
      app={app}
      width={width}
      viewportHeight={viewportHeight}
      layout={layout}
      overlayNode={overlayNode}
    />
  );
};

export default React.memo(App);