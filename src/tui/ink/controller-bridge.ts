// ControllerBridge (tầng Ink) — RE-EXPORT tương thích ngược.
// Bản thật nằm ở chỗ trung tính: src/modes/interactive/controller-bridge.ts
// (cả Ink lẫn Web đều impl interface này). File này giữ lại để các import
// cũ trong src/tui/ink không vỡ; code mới import trực tiếp từ
// ../../modes/interactive/controller-bridge.js.

export type {
  InteractiveControllerLike,
  ChatMessageLike,
  ControllerStatus,
  IndicatorState,
  OverlayRequest,
  ToastLike,
  TranscriptItem,
} from "../../modes/interactive/controller-bridge.js";