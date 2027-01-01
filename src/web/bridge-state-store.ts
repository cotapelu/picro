// BridgeStateStore — cache state (Rào cản 1) + xử lý server message cho
// HttpControllerBridge (tách từ http-controller-bridge.ts theo phương án
// collaborator, Iteration 115).
//
// Sở hữu 15 field cache + getters + applySnapshot + applyServerMessage + các
// apply* handler. Phát listener qua `notifier`; chạm editor (localEditor /
// editor.clear|setText|insert) qua `editor` (facade sở hữu). Không I/O, không WS.
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import type {
  ChatMessageLike,
  ControllerStatus,
  FooterData,
  TranscriptItem,
  ToastLike,
} from "../modes/interactive/controller-bridge.js";
import { BridgeListenerRegistry } from "./bridge-listener-registry.js";

const EMPTY_FOOTER: FooterData = { extensions: [], custom: {} };

/** Facade sở hữu 3 slot callback (gán từ ngoài khi cần). */
export interface BridgeSlotHost {
  onQueueChange?: (queue: { steering: string[]; followUp: string[] }) => void;
  onToolsExpandedChange?: (expanded: boolean) => void;
  onThinkingBlockChange?: (hidden: boolean) => void;
}

/** Facade sở hữu editor state; store gọi lại khi server đẩy editorState/cmd. */
export interface BridgeEditorBridge {
  setLocalEditor(editorState: { text: string; cursor: number }): void;
  applyCmd(msg: any): void;
}

export class BridgeStateStore {
  private messages: ChatMessageLike[] = [];
  private status: ControllerStatus = { model: "unknown", tokens: "0/0", cwd: ".", isProcessing: false };
  private toasts: ToastLike[] = [];
  private transcript: TranscriptItem[] = [];
  private queue: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
  private history: readonly string[] = [];
  private footer: FooterData = EMPTY_FOOTER;
  private toolsExpanded = false;
  private thinkingHidden = false;
  private promptTemplates: Array<{ name: string; description?: string; argumentHint?: string }> = [];
  private extensionCommands: Array<{ name: string; description?: string; argumentHint?: string }> = [];
  private skillCommands: Array<{ name: string; description?: string }> = [];
  private transformerMetadata: Array<{ type: string }> = [];
  private authProviders: Array<{ id: string; name: string; hasKey: boolean }> = [];

  constructor(
    private readonly notifier: BridgeListenerRegistry,
    private readonly slotHost: BridgeSlotHost,
    private readonly editor: BridgeEditorBridge,
  ) {}

  // ---- Getters (cache — Rào cản 1) ---------------------------------------

  getMessages(): ChatMessageLike[] {
    return this.messages;
  }

  getStatus(): ControllerStatus {
    return this.status;
  }

  getToasts(): ToastLike[] {
    return this.toasts;
  }

  getTranscript(): TranscriptItem[] {
    return this.transcript;
  }

  getQueue(): { steering: string[]; followUp: string[] } {
    return this.queue;
  }

  getHistory(): readonly string[] {
    return this.history;
  }

  getToolsExpanded(): boolean {
    return this.toolsExpanded;
  }

  getThinkingBlockHidden(): boolean {
    return this.thinkingHidden;
  }

  getFooterData(): FooterData {
    return this.footer;
  }

  getPromptTemplates(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return this.promptTemplates;
  }

  getExtensionCommands(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return this.extensionCommands;
  }

  getSkillCommands(): Array<{ name: string; description?: string }> {
    return this.skillCommands;
  }

  getAuthProviders(): Array<{ id: string; name: string; hasKey: boolean }> {
    return this.authProviders;
  }

  getTransformerMetadata(): Array<{ type: string }> {
    return this.transformerMetadata;
  }

  hasQueuedMessages(): boolean {
    return this.queue.steering.length + this.queue.followUp.length > 0;
  }

  // ---- Snapshot + server message ------------------------------------------

  applySnapshot(state: Record<string, any>): void {
    this.messages = state["messages"] ?? [];
    this.status = state["status"] ?? this.status;
    this.toasts = state["toasts"] ?? [];
    this.transcript = state["transcript"] ?? [];
    this.queue = state["queue"] ?? this.queue;
    this.history = state["history"] ?? [];
    this.footer = state["footer"] ?? EMPTY_FOOTER;
    this.toolsExpanded = state["toolsExpanded"] ?? false;
    this.thinkingHidden = state["thinkingHidden"] ?? false;
    this.promptTemplates = state["promptTemplates"] ?? [];
    this.extensionCommands = state["extensionCommands"] ?? [];
    this.skillCommands = state["skillCommands"] ?? [];
    this.transformerMetadata = state["transformers"] ?? [];
    this.authProviders = state["authProviders"] ?? [];
    if (state["editorState"]) this.editor.setLocalEditor(state["editorState"]);
  }

  handleServerMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    this.applyServerMessage(msg);
  }

  private applyServerMessage(msg: any): void {
    switch (msg.type) {
      case "state":
        this.applySnapshot(msg.state ?? {});
        break;
      case "messages":
        this.applyMessages(msg);
        break;
      case "status":
        this.applyStatus(msg);
        break;
      case "toast":
        this.applyToast(msg);
        break;
      case "indicator":
        this.applyIndicator(msg);
        break;
      case "overlay":
        this.applyOverlay(msg);
        break;
      case "queue":
        this.applyQueue(msg);
        break;
      case "toolsExpanded":
        this.applyToolsExpanded(msg);
        break;
      case "thinkingHidden":
        this.applyThinkingHidden(msg);
        break;
      case "footer":
        this.applyFooter(msg);
        break;
      case "cmd":
        this.editor.applyCmd(msg);
        break;
      case "event":
        this.applyEvent(msg);
        break;
      default:
        break;
    }
  }

  // ---- apply* handlers (mutate cache + phát listener/slot) -----------------

  private applyMessages(msg: any): void {
    this.messages = msg.messages ?? [];
    // Server gửi kèm transcript — cập nhật cache để getTranscript() không
    // bị stale (trước đây chỉ snapshot 'state' mới refresh transcript).
    if (Array.isArray(msg.transcript)) this.transcript = msg.transcript;
    this.notifier.notifyMessages(this.messages);
  }

  private applyStatus(msg: any): void {
    this.status = msg.status ?? this.status;
    this.notifier.notifyStatus(this.status);
  }

  private applyToast(msg: any): void {
    // Keep the getToasts() cache in sync with add/remove events, otherwise
    // WebApp's periodic resync overwrites a correctly-appended list with a
    // stale snapshot (toasts flicker/duplicate/never disappear).
    if (msg.removed) {
      this.toasts = this.toasts.filter((t) => t.id !== msg.toast?.id);
    } else if (msg.toast && !this.toasts.some((t) => t.id === msg.toast.id)) {
      this.toasts = [...this.toasts, msg.toast];
    }
    this.notifier.notifyToast(msg.toast, msg.removed);
  }

  private applyIndicator(msg: any): void {
    this.notifier.notifyIndicator(msg.indicator);
  }

  private applyOverlay(msg: any): void {
    if (msg.overlay?.kind === "none") {
      this.notifier.notifyOverlayClose();
    } else {
      this.notifier.notifyOverlayRequest(msg.overlay);
    }
  }

  private applyQueue(msg: any): void {
    this.queue = msg.queue ?? this.queue;
    this.slotHost.onQueueChange?.(this.queue);
  }

  private applyToolsExpanded(msg: any): void {
    this.toolsExpanded = !!msg.expanded;
    this.slotHost.onToolsExpandedChange?.(this.toolsExpanded);
  }

  private applyThinkingHidden(msg: any): void {
    this.thinkingHidden = !!msg.hidden;
    this.slotHost.onThinkingBlockChange?.(this.thinkingHidden);
  }

  private applyFooter(msg: any): void {
    this.footer = msg.footer ?? EMPTY_FOOTER;
    this.notifier.notifyFooter(this.footer);
  }

  private applyEvent(msg: any): void {
    this.notifier.notifyEvent(msg.event);
  }
}