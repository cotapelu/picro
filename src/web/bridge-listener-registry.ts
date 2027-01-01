// BridgeListenerRegistry — nơi tập trung quản lý listener cho HttpControllerBridge
// (tách từ http-controller-bridge.ts theo phương án collaborator, Iteration 115).
//
// Thuần quản lý订阅/hủy订阅 + phát sự kiện; không giữ state cache, không I/O.
// Hành vi giống hệt trước: mỗi `on*` trả về hàm hủy đăng ký; `dispose` của bridge
// gọi `clearAll()` để gỡ toàn bộ.

import type {
  ChatMessageLike,
  ControllerStatus,
  FooterData,
  IndicatorState,
  OverlayRequest,
  ToastLike,
} from "../modes/interactive/controller-bridge.js";

type MessageListener = (messages: ChatMessageLike[]) => void;
type EventListener = (event: unknown) => void;
type StatusListener = (status: ControllerStatus) => void;
type ToastListener = (toast: ToastLike, removed?: boolean) => void;
type IndicatorListener = (state: IndicatorState) => void;
type OverlayRequestListener = (request: OverlayRequest) => void;
type OverlayCloseListener = () => void;
type FooterListener = (data: FooterData) => void;
type ShutdownHook = () => void;

export class BridgeListenerRegistry {
  private eventListeners = new Set<EventListener>();
  private messageListeners = new Set<MessageListener>();
  private statusListeners = new Set<StatusListener>();
  private toastListeners = new Set<ToastListener>();
  private indicatorListeners = new Set<IndicatorListener>();
  private overlayRequestListeners = new Set<OverlayRequestListener>();
  private overlayCloseListeners = new Set<OverlayCloseListener>();
  private footerListeners = new Set<FooterListener>();
  private shutdownHooks = new Set<ShutdownHook>();

  // ---- Subscriptions (trả về hàm hủy) ------------------------------------

  onMessage(cb: (messages: ChatMessageLike[]) => void): () => void {
    this.messageListeners.add(cb);
    return () => { this.messageListeners.delete(cb); };
  }

  subscribeEvents(listener: (event: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  onStatusChange(cb: (status: ControllerStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => { this.statusListeners.delete(cb); };
  }

  onToast(cb: (toast: ToastLike, removed?: boolean) => void): () => void {
    this.toastListeners.add(cb);
    return () => { this.toastListeners.delete(cb); };
  }

  onOverlayRequest(cb: (request: OverlayRequest) => void): () => void {
    this.overlayRequestListeners.add(cb);
    return () => { this.overlayRequestListeners.delete(cb); };
  }

  onOverlayClose(cb: () => void): () => void {
    this.overlayCloseListeners.add(cb);
    return () => { this.overlayCloseListeners.delete(cb); };
  }

  onIndicator(cb: (state: IndicatorState) => void): () => void {
    this.indicatorListeners.add(cb);
    return () => { this.indicatorListeners.delete(cb); };
  }

  onFooterDataChange(cb: (data: FooterData) => void): () => void {
    this.footerListeners.add(cb);
    return () => { this.footerListeners.delete(cb); };
  }

  onShutdown(cb: () => void): void {
    this.shutdownHooks.add(cb);
  }

  // ---- Notify (gọi listener đã đăng ký) ----------------------------------

  notifyMessages(messages: ChatMessageLike[]): void {
    this.messageListeners.forEach((fn) => fn(messages));
  }

  notifyStatus(status: ControllerStatus): void {
    this.statusListeners.forEach((fn) => fn(status));
  }

  notifyToast(toast: ToastLike, removed: boolean | undefined): void {
    this.toastListeners.forEach((fn) => fn(toast, removed));
  }

  notifyIndicator(indicator: IndicatorState): void {
    this.indicatorListeners.forEach((fn) => fn(indicator));
  }

  notifyOverlayRequest(request: OverlayRequest): void {
    this.overlayRequestListeners.forEach((fn) => fn(request));
  }

  notifyOverlayClose(): void {
    this.overlayCloseListeners.forEach((fn) => fn());
  }

  notifyFooter(footer: FooterData): void {
    this.footerListeners.forEach((fn) => fn(footer));
  }

  notifyEvent(event: unknown): void {
    this.eventListeners.forEach((fn) => fn(event));
  }

  runShutdownHooks(): void {
    this.shutdownHooks.forEach((fn) => fn());
  }

  // ---- Lifecycle ----------------------------------------------------------

  /** Gỡ toàn bộ listener (bridge.dispose()). */
  clearAll(): void {
    this.eventListeners.clear();
    this.messageListeners.clear();
    this.statusListeners.clear();
    this.toastListeners.clear();
    this.indicatorListeners.clear();
    this.overlayRequestListeners.clear();
    this.overlayCloseListeners.clear();
    this.footerListeners.clear();
    this.shutdownHooks.clear();
  }
}