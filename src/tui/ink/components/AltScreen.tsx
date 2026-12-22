// AltScreen - fullscreen alternate screen mode with mouse, selection, scrollbar, search
/* eslint-disable no-control-regex */
// Port of pi-mono packages/tui/src/tui-alt-screen.ts to Ink TSX
// Không copy code trực tiếp.

import React, { useCallback, useRef, useState, useEffect } from "react";
import { Box, useInput } from "ink";
import { ScrollView } from "./ScrollView.js";
import { inkKeyId } from "../core/InkKeys.js";
import { getKeybindings } from "../core/Keybindings.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

const ENTER_ALT_SCREEN = "\x1b[?1049h";
const EXIT_ALT_SCREEN = "\x1b[?1049l";
const DISABLE_AUTOWRAP = "\x1b[?7l";
const ENABLE_AUTOWRAP = "\x1b[?7h";
const ENABLE_MOUSE = "\x1b[?1000h\x1b[?1002h\x1b[?1004h\x1b[?1006h";
const DISABLE_MOUSE = "\x1b[?1006l\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
const PAGE_SCROLL_OVERLAP = 4;
const DEFAULT_ALT_SCREEN_HEIGHT = 24;
const MOUSE_WHEEL_BUTTON_MASK = 64;

// Các kiểu selection (SelectionGranularity/SelectionPoint/ClickTarget) đã bị
// xóa cùng với hook useState/scrollbar đã chết — nếu wire lại selection,
// lấy lại định nghĩa từ git history (trước đợt dọn rác codemod).

interface SearchHighlightRange {
  startCol: number;
  endCol: number;
  current: boolean;
}

type SearchSelectionMode = "query" | "retain" | "next" | "previous";

interface ActiveSearch {
  query: string;
  matches: SearchHighlightRange[];
  selectedIndex: number;
  anchorRow: number;
  selectionMode: SearchSelectionMode;
}

export interface AltScreenProps {
  children: React.ReactNode;
  options?: {
    wheelScrollLines?: number;
    mouse?: boolean;
    searchMatchStyle?: (text: string) => string;
    searchCurrentMatchStyle?: (text: string) => string;
    searchNavigationButtonStyle?: (text: string, hovered: boolean) => string;
    scrollToEndIndicator?: () => string;
    openUrl?: (url: string) => void;
    onRightClickPaste?: () => void;
    copyOnSelect?: boolean;
    copySelection?: (text: string) => Promise<boolean | string>;
  };
  width?: number;
  height?: number;
  onExit?: () => void;
}

export const AltScreen: React.FC<AltScreenProps> = ({
  children,
  width = DEFAULT_TERMINAL_WIDTH,
  height = DEFAULT_ALT_SCREEN_HEIGHT,
  onExit,
}) => {
  const [altScreenActive, setAltScreenActive] = useState(false);
  const [activeSearch, setActiveSearch] = useState<ActiveSearch | undefined>(undefined);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight] = useState(height);
  const [contentHeight] = useState(0);

  const selectionDragPointerRef = useRef<{ x: number; y: number } | undefined>(undefined);
  const selectionAutoScrollDirectionRef = useRef< -1 | 0 | 1>(0);
  const selectionAutoScrollTimerRef = useRef<NodeJS.Timeout | undefined>(undefined);
  const selectionPressActiveRef = useRef(false);

  const terminalWrite = useCallback((data: string) => process.stdout.write(data), []);

  const enterAltScreen = useCallback(() => {
    terminalWrite(`${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${ENABLE_MOUSE}\x1b[2J\x1b[H\x1b[?25l`);
    setAltScreenActive(true);
  }, [terminalWrite]);

  const exitAltScreen = useCallback(() => {
    if (!altScreenActive) return;
    terminalWrite(`${DISABLE_MOUSE}${ENABLE_AUTOWRAP}${EXIT_ALT_SCREEN}\x1b[?25h`);
    setAltScreenActive(false);
    onExit?.();
  }, [altScreenActive, terminalWrite, onExit]);

  useEffect(() => {
    enterAltScreen();
    return () => exitAltScreen();
  }, [enterAltScreen, exitAltScreen]);

  const handleMouseEvent = useCallback((data: string): boolean => {
    const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(data);
    if (!match) return false;
    // Xử lý chuột (selection/scroll/scrollbar) là stub từ bản port — giữ nguyên
    // hành vi hiện tại (nhận diện escape sequence rồi return true).
    // This is a simplified implementation
    return true;
  }, []);

  const handleWheelEvent = useCallback((data: string): boolean => {
    const match = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(data);
    if (!match) return false;
    const button = parseInt(match[1], 10);
    if ((button & MOUSE_WHEEL_BUTTON_MASK) === 0) return false;
    const direction = button & 3;
    if (direction !== 0 && direction !== 1) return false;
    // Handle wheel scrolling
    return true;
  }, []);

  const startSearch = useCallback(() => {
    setActiveSearch({
      query: "",
      matches: [],
      selectedIndex: -1,
      anchorRow: scrollTop,
      selectionMode: "query",
    });
  }, [scrollTop]);

  const closeSearch = useCallback(() => {
    setActiveSearch(undefined);
  }, []);

  const navigateSearch = useCallback((direction: -1 | 1) => {
    setActiveSearch(prev => {
      if (!prev?.query) return prev;
      return {
        ...prev,
        selectionMode: direction < 0 ? "previous" : "next",
      };
    });
  }, []);

  const handleSearch = useCallback((data: string, key?: any): boolean => {
    const keyId = key ? inkKeyId(data, key) : undefined;
    const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);
    if (hit("tui.altScreen.search") || keyId === "ctrl+shift+f") {
      startSearch();
      return true;
    }
    if (activeSearch) {
      if (keyId === "n" || keyId === "ctrl+n") {
        navigateSearch(1);
        return true;
      }
      if (keyId === "shift+n" || keyId === "ctrl+shift+n") {
        navigateSearch(-1);
        return true;
      }
      if (keyId === "escape" || key?.escape) {
        closeSearch();
        return true;
      }
    }
    return false;
  }, [activeSearch, startSearch, navigateSearch, closeSearch]);

  const scrollBy = useCallback((lines: number) => {
    setScrollTop(prev => Math.max(0, Math.min(contentHeight - viewportHeight, prev + lines)));
  }, [contentHeight, viewportHeight]);

  const scrollToTop = useCallback(() => {
    setScrollTop(0);
  }, []);

  const scrollToBottom = useCallback(() => {
    setScrollTop(_prev => Math.max(0, contentHeight - viewportHeight));
  }, [contentHeight, viewportHeight]);

  const stopSelectionAutoScroll = useCallback(() => {
    if (selectionAutoScrollTimerRef.current) {
      clearInterval(selectionAutoScrollTimerRef.current);
      selectionAutoScrollTimerRef.current = undefined;
    }
    selectionAutoScrollDirectionRef.current = 0;
    selectionDragPointerRef.current = undefined;
  }, []);

  const handleNavigationKeys = useCallback((hit: (action: string) => boolean, keyId: string | undefined): boolean => {
    if (hit("tui.altScreen.pageUp")) {
      scrollBy(-Math.max(1, viewportHeight - PAGE_SCROLL_OVERLAP));
      return true;
    }
    if (hit("tui.altScreen.pageDown")) {
      scrollBy(Math.max(1, viewportHeight - PAGE_SCROLL_OVERLAP));
      return true;
    }
    if (hit("tui.altScreen.halfPageUp") || keyId === "ctrl+u") {
      scrollBy(-Math.max(1, Math.floor(viewportHeight / 2)));
      return true;
    }
    if (hit("tui.altScreen.halfPageDown") || keyId === "ctrl+d") {
      scrollBy(Math.max(1, Math.floor(viewportHeight / 2)));
      return true;
    }
    if (hit("tui.altScreen.lineUp") || keyId === "up") {
      scrollBy(-1);
      return true;
    }
    if (hit("tui.altScreen.lineDown") || keyId === "down") {
      scrollBy(1);
      return true;
    }
    if (hit("tui.altScreen.top") || keyId === "home") {
      scrollToTop();
      return true;
    }
    if (hit("tui.altScreen.bottom") || keyId === "end") {
      scrollToBottom();
      return true;
    }
    return false;
  }, [scrollBy, scrollToTop, scrollToBottom, viewportHeight]);

  const handleViewportInput = useCallback((data: string, key?: any): boolean => {
    // Ink giao phím không-in-được (pageup/down, home/end, mũi tên) với data RỖNG:
    // matchesKey(data, ...) không bao giờ khớp => cuộn bàn phím chết. Dùng danh
    // tính phím + keybinding ĐÃ ĐỊNH NGHĨA (tui.altScreen.*).
    const keyId = key ? inkKeyId(data, key) : undefined;
    const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);
    if (data === "\x1b[O") { // FOCUS_OUT
      stopSelectionAutoScroll();
      selectionPressActiveRef.current = false;
      return true;
    }
    if (data === "\x1b[I") return true; // FOCUS_IN

    // Handle wheel
    if (handleWheelEvent(data)) return true;

    // Handle mouse
    if (handleMouseEvent(data)) return true;

    // Handle search keys
    if (handleSearch(data, key)) return true;

    // Handle navigation keys
    return handleNavigationKeys(hit, keyId);
  }, [handleNavigationKeys, stopSelectionAutoScroll, selectionPressActiveRef, handleWheelEvent, handleMouseEvent, handleSearch]);

  // Handle keyboard input for alt-screen
  useInput((data, key) => {
    if (!altScreenActive) return;
    if (handleViewportInput(data, key)) return;
  });

  if (!altScreenActive) {
    return <Box>{children}</Box>;
  }

  return (
    <Box flexDirection="column" width={width} height={height}>
      <ScrollView
        options={{ follow: "end", primary: true, overscroll: "chain", scrollbar: "auto" }}
        width={width}
      >
        {children}
      </ScrollView>
    </Box>
  );
};

export default AltScreen;