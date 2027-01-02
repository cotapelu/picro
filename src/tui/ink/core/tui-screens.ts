// tui-screens - TuiMainScreen + TuiAltScreen (tách từ TUI.ts — Iteration 113,
// file-level max-lines). LƯU Ý: module TUI chưa có consumer bên ngoài (framework
// TUI cũ đã được thay bằng render Ink Box/Text) — tách để qua gate lint, không
// đổi hành vi. BaseTUI/RenderState nằm ở TUI.ts.

import { Component, TUI as TUIInterface, hasAddChild, hasGetCursor } from "./TuiTypes.js";
import { Terminal, ProcessTerminal } from "./Terminal.js";
import { BaseTUI, type RenderState } from "./TUI.js";

export class TuiMainScreen extends BaseTUI {
  private capturedRenderState: RenderState | null = null;

  constructor(
    terminal: Terminal = new ProcessTerminal(),
    showHardwareCursor: boolean = false,
    logDirectory: string = ""
  ) {
    super(terminal, showHardwareCursor, logDirectory);
    void this.capturedRenderState;
  }

  get mode(): "regular" {
    return "regular";
  }

  captureRenderState(): RenderState {
    return {
      cursor: { ...this.renderState.cursor },
      selection: this.renderState.selection ? { ...this.renderState.selection } : null,
      scrollPositions: new Map(this.renderState.scrollPositions),
    };
  }

  restoreRenderState(state: RenderState): void {
    this.renderState = state;
  }

  handleInput(data: string): void {
    this.dispatchInput(data);
  }

  handleResize(): void {
    this.invalidate();
  }
}

/**
 * TuiAltScreen - fullscreen mode (alternate screen buffer)
 */
export class TuiAltScreen extends BaseTUI {
  private layoutRoot: Component | null = null;
  private overlayStack: Component[] = [];
  private searchMatchStyle: (text: string) => string;
  private searchCurrentMatchStyle: (text: string) => string;
  private searchNavigationButtonStyle: (text: string, hovered: boolean) => string;
  private scrollToEndIndicator: () => string;
  private openUrl: (url: string) => void;
  private onRightClickPaste?: () => void;
  private copyOnSelect: boolean;
  private wheelScrollLines: number | "auto";
  private copySelection: (text: string) => Promise<string | true>;
  private selection: { start: { x: number; y: number }; end: { x: number; y: number } } | null = null;

  constructor(
    terminal: Terminal,
    showHardwareCursor: boolean,
    logDirectory: string,
    options: {
      searchMatchStyle: (text: string) => string;
      searchCurrentMatchStyle: (text: string) => string;
      searchNavigationButtonStyle: (text: string, hovered: boolean) => string;
      scrollToEndIndicator: () => string;
      openUrl: (url: string) => void;
      onRightClickPaste?: () => void;
      copyOnSelect: boolean;
      wheelScrollLines: number | "auto";
      copySelection: (text: string) => Promise<string | true>;
    }
  ) {
    super(terminal, showHardwareCursor, logDirectory);

    // Enter alternate screen
    this.terminal.write("\x1b[?1049h");
    this.terminal.hideCursor();

    this.searchMatchStyle = options.searchMatchStyle;
    this.searchCurrentMatchStyle = options.searchCurrentMatchStyle;
    this.searchNavigationButtonStyle = options.searchNavigationButtonStyle;
    this.scrollToEndIndicator = options.scrollToEndIndicator;
    this.openUrl = options.openUrl;
    this.onRightClickPaste = options.onRightClickPaste;
    this.copyOnSelect = options.copyOnSelect;
    this.wheelScrollLines = options.wheelScrollLines;
    this.copySelection = options.copySelection;

    void this.searchMatchStyle;
    void this.searchCurrentMatchStyle;
    void this.searchNavigationButtonStyle;
    void this.scrollToEndIndicator;
    void this.openUrl;
    void this.onRightClickPaste;
    void this.copyOnSelect;
    void this.wheelScrollLines;
    void this.copySelection;
    void this.selection;
  }

  get mode(): "fullscreen" {
    return "fullscreen";
  }

  get hasOverlayEntries(): boolean {
    return this.overlayStack.length > 0;
  }

  setLayoutRoot(root: Component | undefined): void {
    this.layoutRoot = root ?? null;
  }

  override setFocus(component: Component | null): void {
    super.setFocus(component);
  }

  override addChild(child: Component): void {
    // In fullscreen mode, children go to layoutRoot or overlay
    if (this.layoutRoot && hasAddChild(this.layoutRoot)) {
      this.layoutRoot.addChild(child);
    } else {
      super.addChild(child);
    }
    this.invalidate();
  }

  hideOverlay(): void {
    if (this.overlayStack.length > 0) {
      const overlay = this.overlayStack.pop();
      // eslint-disable-next-line no-undefined
      if (overlay !== undefined) {
        overlay.destroy?.();
      }
      this.invalidate();
    }
  }

  handleInput(data: string): void {
    // Overlay gets first dibs
    const topOverlay = this.overlayStack.length > 0 ? this.overlayStack[this.overlayStack.length - 1] : undefined;
    if (topOverlay !== undefined && topOverlay.handleInput) {
      topOverlay.handleInput(data);
      return;
    }

    // Then layout root
    if (this.layoutRoot?.handleInput) {
      this.layoutRoot.handleInput(data);
      return;
    }

    // Then fallback to base dispatch
    this.dispatchInput(data);
  }

  handleResize(): void {
    this.invalidate();
  }

  override renderNow(): void {
    const width = this.terminal.columns;
    const height = this.terminal.rows;

    if (width !== this.lastWidth || height !== this.lastHeight) {
      this.terminal.clearScreen();
      this.lastWidth = width;
      this.lastHeight = height;
    }

    let output = "";

    // Render layout root
    if (this.layoutRoot) {
      const lines = this.layoutRoot.render(width);
      let y = 0;
      for (const line of lines) {
        output += `\x1b[${y + 1};1H${line}`;
        y++;
      }
    }

    // Render overlays on top
    for (const overlay of this.overlayStack) {
      const lines = overlay.render(width);
      let y = 0;
      for (const line of lines) {
        output += `\x1b[${y + 1};1H${line}`;
        y++;
      }
    }

    // Position cursor
    if (this.focusedComponent && hasGetCursor(this.focusedComponent)) {
      const cursor = this.focusedComponent.getCursor();
      if (cursor) {
        output += `\x1b[${cursor.y + 1};${cursor.x + 1}H`;
      }
    }

    this.terminal.write(output);
    this.lastRender = output;
  }

  override stop(options?: { preserveScreen?: boolean }): void {
    // Exit alternate screen
    this.terminal.write("\x1b[?1049l");
    this.terminal.showCursor();
    super.stop(options);
  }
}

/**
 * Factory function for creating TUI instances.
 */
export function createTuiMainScreen(
  terminal: Terminal = new ProcessTerminal(),
  showHardwareCursor: boolean = false,
  logDirectory: string = ""
): TuiMainScreen {
  return new TuiMainScreen(terminal, showHardwareCursor, logDirectory);
}

export function createTuiAltScreen(
  terminal: Terminal,
  showHardwareCursor: boolean,
  logDirectory: string,
  options: {
    searchMatchStyle: (text: string) => string;
    searchCurrentMatchStyle: (text: string) => string;
    searchNavigationButtonStyle: (text: string, hovered: boolean) => string;
    scrollToEndIndicator: () => string;
    openUrl: (url: string) => void;
    onRightClickPaste?: () => void;
    copyOnSelect: boolean;
    wheelScrollLines: number | "auto";
    copySelection: (text: string) => Promise<string | true>;
  }
): TuiAltScreen {
  return new TuiAltScreen(terminal, showHardwareCursor, logDirectory, options);
}

/**
 * Proxy reference for stable TUI reference across renderer swaps.
 */
export function createTuiReference(getTui: () => TUIInterface): TUIInterface {
  return new Proxy({} as TUIInterface, {
    get(_target, property) {
      const tui = getTui();
      const value = Reflect.get(tui, property, tui);
      if (typeof value !== "function") return value;
      let methodTui = tui;
      let method = value;
      return (...args: unknown[]) => {
        const currentTui = getTui();
        if (currentTui !== methodTui) {
          const currentMethod = Reflect.get(currentTui, property, currentTui);
          if (typeof currentMethod !== "function") {
            throw new TypeError(`TUI property ${String(property)} is not callable`);
          }
          methodTui = currentTui;
          method = currentMethod;
        }
        return Reflect.apply(method, methodTui, args);
      };
    },
    set(_target, property, value) {
      const tui = getTui();
      return Reflect.set(tui, property, value, tui);
    },
    has(_target, property) {
      return Reflect.has(getTui(), property);
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(getTui());
    },
  });
}