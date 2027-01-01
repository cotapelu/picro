// ScrollView - virtual scrolling với follow mode
// Bắt chước nguyên tắc pi-tui scroll-view.ts:
//   - Virtual rendering: chỉ render visible lines
//   - follow: "end" | "start" | "none"
//   - overscroll: "chain" | "hidden" | "clamp"
//   - Scrollbar: auto/always/hidden
// Port sang TSX riêng, không copy code trực tiếp.

const SCROLL_PAGE_UP = -5;
const SCROLL_PAGE_DOWN = 5;
const WHEEL_SCROLL_UP = -3;
const WHEEL_SCROLL_DOWN = 3;

type ScrollInputAction =
  | { kind: "scrollBy"; delta: number }
  | { kind: "scrollTo"; offset: number }
  | { kind: "scrollToEnd" }
  | { kind: "scrollUp" }
  | { kind: "scrollDown" };

const SCROLL_INPUT_RULES: ReadonlyArray<{ keys: readonly string[]; action: ScrollInputAction }> = [
  { keys: ["\x1b[5~"], action: { kind: "scrollUp" } },
  { keys: ["\x1b[6~"], action: { kind: "scrollDown" } },
  { keys: ["\x1b[1;5A"], action: { kind: "scrollBy", delta: SCROLL_PAGE_UP } },
  { keys: ["\x1b[1;5B"], action: { kind: "scrollBy", delta: SCROLL_PAGE_DOWN } },
  { keys: ["\x1b[1;2A"], action: { kind: "scrollBy", delta: -1 } },
  { keys: ["\x1b[1;2B"], action: { kind: "scrollBy", delta: 1 } },
  { keys: ["\x1b[H", "\x1b[1~"], action: { kind: "scrollTo", offset: 0 } },
  { keys: ["\x1b[F", "\x1b[4~"], action: { kind: "scrollToEnd" } },
];

function resolveScrollInput(data: string): ScrollInputAction | undefined {
  for (const rule of SCROLL_INPUT_RULES) {
    if (rule.keys.includes(data)) return rule.action;
  }
  return undefined;
}

import { Component, ScrollViewOptions, TuiMouseEvent, TuiMouseEventResult } from "./TuiTypes.js";
import { visibleWidth } from "../../../ui-shared/text/TerminalText.js";

interface LineInfo {
  content: string;
  component: Component;
  componentIndex: number;
  lineIndex: number;
}

export class ScrollView implements Component {
  private content: Component;
  private options: Required<ScrollViewOptions>;
  private scrollOffset = 0;
  private lastWidth = 0;
  private lastHeight = 0;
  private lineCache: LineInfo[] = [];
  private lastRenderedLines: string[] = [];
  private viewportHeight = 0;
  private contentHeight = 0;
  private scrollbarDragging = false;
  private dragStartY = 0;
  private dragStartOffset = 0;
  private onScrollCallback?: (offset: number) => void;
  private overscrollOffset = 0;
  private followPending = false;

  constructor(content: Component, options: ScrollViewOptions = {}) {
    this.content = content;
    this.options = {
      follow: options.follow ?? "end",
      primary: options.primary ?? true,
      overscroll: options.overscroll ?? "chain",
      scrollbar: options.scrollbar ?? "auto",
      scrollbarTrackStyle: options.scrollbarTrackStyle ?? ((t) => t),
      scrollbarThumbStyle: options.scrollbarThumbStyle ?? ((t) => t),
    };
    void this.lastHeight;
    void this.lastRenderedLines;
    void this.followPending;
  }

  setContent(content: Component): void {
    this.content = content;
    this.invalidate();
  }

  setOnScroll(callback: (offset: number) => void): void {
    this.onScrollCallback = callback;
  }

  invalidate(): void {
    this.lastWidth = 0;
    this.lastHeight = 0;
    this.lineCache = [];
    this.lastRenderedLines = [];
    this.content.invalidate();
  }

  render(width: number, height?: number): string[] {
    const viewportHeight = height ?? this.viewportHeight;
    if (viewportHeight <= 0) return [];

    // Build line cache if needed
    if (this.lineCache.length === 0 || width !== this.lastWidth) {
      this.rebuildLineCache(width);
    }

    this.lastWidth = width;
    this.viewportHeight = viewportHeight;
    this.contentHeight = this.lineCache.length;

    this.updateScrollPosition(viewportHeight);

    // Get visible lines
    const start = Math.floor(this.scrollOffset);
    const end = Math.min(start + viewportHeight, this.contentHeight);
    const visibleLines = this.lineCache.slice(start, end).map((l) => l.content);

    const lines = this.shouldShowScrollbar(viewportHeight)
      ? this.renderWithScrollbar(visibleLines, viewportHeight, width)
      : visibleLines.map((line) => this.padToWidth(line, width));

    this.lastRenderedLines = lines;
    return lines;
  }

  private updateScrollPosition(viewportHeight: number): void {
    // Auto-follow to end
    if (this.options.follow === "end" && !this.scrollbarDragging) {
      this.scrollOffset = Math.max(0, this.contentHeight - viewportHeight);
    }

    // Clamp scroll offset
    const maxOffset = Math.max(0, this.contentHeight - viewportHeight);
    this.scrollOffset = Math.max(0, Math.min(this.scrollOffset + this.overscrollOffset, maxOffset));
    this.overscrollOffset = 0;
  }

  private renderWithScrollbar(visibleLines: string[], viewportHeight: number, width: number): string[] {
    const trackStyle = this.options.scrollbarTrackStyle;
    const thumbStyle = this.options.scrollbarThumbStyle;
    const contentWidth = width - 1;
    const lines: string[] = [];

    for (let i = 0; i < viewportHeight; i++) {
      const contentLine = i < visibleLines.length ? visibleLines[i] : "";
      const padded = this.padToWidth(contentLine, contentWidth);
      lines.push(padded + this.scrollbarCharAt(i, viewportHeight, trackStyle, thumbStyle));
    }
    return lines;
  }

  private scrollbarCharAt(
    row: number,
    viewportHeight: number,
    trackStyle: (t: string) => string,
    thumbStyle: (t: string) => string,
  ): string {
    if (this.contentHeight <= viewportHeight) return " ";
    const thumbHeight = Math.max(1, Math.floor((viewportHeight * viewportHeight) / this.contentHeight));
    const thumbTop = Math.floor((this.scrollOffset / (this.contentHeight - viewportHeight)) * (viewportHeight - thumbHeight));
    return row >= thumbTop && row < thumbTop + thumbHeight ? thumbStyle("█") : trackStyle("│");
  }

  private rebuildLineCache(width: number): void {
    this.lineCache = [];
    const contentLines = this.content.render(width);
    for (let i = 0; i < contentLines.length; i++) {
      this.lineCache.push({
        content: contentLines[i],
        component: this.content,
        componentIndex: 0,
        lineIndex: i,
      });
    }
  }

  private shouldShowScrollbar(viewportHeight: number): boolean {
    if (this.options.scrollbar === "always") return true;
    if (this.options.scrollbar === "hidden") return false;
    return this.contentHeight > viewportHeight; // auto
  }

  private padToWidth(text: string, width: number): string {
    const plainWidth = visibleWidth(text);
    if (plainWidth >= width) return text;
    return text + " ".repeat(width - plainWidth);
  }

  handleInput(data: string): void {
    // Handle scroll keys
    data.split("")
    const action = resolveScrollInput(data);
    if (action === undefined) {
      // Forward to content
      this.content.handleInput?.(data);
      return;
    }
    switch (action.kind) {
      case "scrollBy":
        this.scrollBy(action.delta);
        break;
      case "scrollTo":
        this.scrollTo(action.offset);
        break;
      case "scrollToEnd":
        this.scrollTo(this.contentHeight);
        break;
      case "scrollUp":
        this.scrollBy(-this.viewportHeight);
        break;
      case "scrollDown":
        this.scrollBy(this.viewportHeight);
        break;
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const showScrollbar = this.shouldShowScrollbar(this.viewportHeight);
    const scrollbarWidth = showScrollbar ? 1 : 0;
    const contentWidth = event.width - scrollbarWidth;

    // Check if clicking/dragging scrollbar
    const scrollbarResult = this.handleScrollbarMouse(event, contentWidth);
    if (scrollbarResult !== undefined) return scrollbarResult;

    // Wheel scroll
    if (event.type === "wheel") {
      const delta = event.button === "wheel-up" ? WHEEL_SCROLL_UP : WHEEL_SCROLL_DOWN;
      this.scrollBy(delta);
      return { handled: true };
    }

    // Forward to content
    const adjustedEvent: TuiMouseEvent = {
      ...event,
      x: Math.min(event.x, contentWidth - 1),
      width: contentWidth,
    };
    return this.content.handleMouse?.(adjustedEvent);
  }

  private handleScrollbarMouse(event: TuiMouseEvent, contentWidth: number): TuiMouseEventResult | undefined {
    const showScrollbar = this.shouldShowScrollbar(this.viewportHeight);
    if (!showScrollbar || event.x < contentWidth) return undefined;
    if (event.type === "press" && event.button === "left") {
      this.scrollbarDragging = true;
      this.dragStartY = event.y;
      this.dragStartOffset = this.scrollOffset;
      return { handled: true, focus: true };
    }
    if (event.type === "drag" && this.scrollbarDragging) {
      const trackHeight = this.viewportHeight;
      const thumbHeight = Math.max(1, Math.floor((trackHeight * trackHeight) / this.contentHeight));
      const maxThumbTop = trackHeight - thumbHeight;
      const dragDelta = event.y - this.dragStartY;
      const scrollDelta = (dragDelta / Math.max(1, maxThumbTop)) * (this.contentHeight - this.viewportHeight);
      this.scrollOffset = Math.max(0, Math.min(this.dragStartOffset + scrollDelta, this.contentHeight - this.viewportHeight));
      this.onScrollCallback?.(this.scrollOffset);
      return { handled: true };
    }
    if (event.type === "release" && this.scrollbarDragging) {
      this.scrollbarDragging = false;
      return { handled: true };
    }
    return undefined;
  }

  scrollBy(delta: number): void {
    const maxOffset = Math.max(0, this.contentHeight - this.viewportHeight);
    const newOffset = this.scrollOffset + delta;
    if (newOffset <= 0) {
      if (this.options.overscroll === "chain" && delta < 0) {
        this.overscrollOffset = newOffset; // Negative overscroll for chaining
      }
      this.scrollOffset = 0;
    } else if (newOffset >= maxOffset) {
      if (this.options.overscroll === "chain" && delta > 0) {
        this.overscrollOffset = newOffset - maxOffset; // Positive overscroll for chaining
      }
      this.scrollOffset = maxOffset;
    } else {
      this.scrollOffset = newOffset;
    }
    this.onScrollCallback?.(this.scrollOffset);
  }

  scrollTo(offset: number): void {
    const maxOffset = Math.max(0, this.contentHeight - this.viewportHeight);
    this.scrollOffset = Math.max(0, Math.min(offset, maxOffset));
    this.onScrollCallback?.(this.scrollOffset);
  }

  getScrollOffset(): number {
    return this.scrollOffset;
  }

  getMaxScrollOffset(): number {
    return Math.max(0, this.contentHeight - this.viewportHeight);
  }

  getViewportHeight(): number {
    return this.viewportHeight;
  }

  destroy(): void {
    this.content.destroy?.();
  }
}