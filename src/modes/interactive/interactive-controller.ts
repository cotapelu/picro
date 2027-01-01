// InteractiveController - Thuần TypeScript, không dùng React/Ink
// Nắm giữ AgentSessionRuntime, xử lý slash commands, cung cấp API đơn giản cho UI.
// Thin subclass over InteractiveControllerBase (interactive-controller-base.ts).
// Kept as separate class for backward-compatible `export { InteractiveController }`.
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { InteractiveControllerBase } from "./interactive-controller-base.js";

// Re-export for backward compatibility (index.ts imports from './interactive-controller.js')
export { InteractiveControllerBase };

// Re-export types that were originally defined in this file
export type {
  ChatMessage,
  RuntimeStatus,
  ToastItem,
  ModalState,
  InteractiveControllerOptions,
} from "./interactive-controller-base.js";

/**
 * Controller orchestrator với ~30 public API method cho UI contract.
 */
export class InteractiveController extends InteractiveControllerBase {}
