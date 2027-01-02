// AltScreen - fullscreen alternate screen mode with mouse, selection, scrollbar, search

// Port of pi-mono packages/tui/src/tui-alt-screen.ts to Ink TSX
// Không copy code trực tiếp.

import React, { useCallback, useRef, useState, useEffect } from "react";
import { Box, useInput, type Key } from "ink";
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

function handleAltScreenMouseEvent(data: string): boolean {
  const match = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(data);
  if (!match) return false;
  return true;
}

function handleAltScreenWheelEvent(data: string): boolean {
  const match = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/.exec(data);
  if (!match) return false;
  const buttonRaw = match[1];
  if (buttonRaw === undefined) return false;
  const button = parseInt(buttonRaw, 10);
  if ((button & MOUSE_WHEEL_BUTTON_MASK) === 0) return false;
  const direction = button & 3;
  if (direction !== 0 && direction !== 1) return false;
  return true;
}

type NavJump = "top" | "bottom";

interface ScrollNavBinding {
  matches: (hit: (action: string) => boolean, keyId: string | undefined) => boolean;
  delta: (viewportHeight: number, PAGE_SCROLL_OVERLAP: number) => number;
}

const SCROLL_NAV_BINDINGS: ReadonlyArray<ScrollNavBinding> = [
  {
    matches: (hit) => hit("tui.altScreen.pageUp"),
    delta: (viewportHeight, PAGE_SCROLL_OVERLAP) => -Math.max(1, viewportHeight - PAGE_SCROLL_OVERLAP),
  },
  {
    matches: (hit) => hit("tui.altScreen.pageDown"),
    delta: (viewportHeight, PAGE_SCROLL_OVERLAP) => Math.max(1, viewportHeight - PAGE_SCROLL_OVERLAP),
  },
  {
    matches: (hit, keyId) => hit("tui.altScreen.halfPageUp") || keyId === "ctrl+u",
    delta: (viewportHeight) => -Math.max(1, Math.floor(viewportHeight / 2)),
  },
  {
    matches: (hit, keyId) => hit("tui.altScreen.halfPageDown") || keyId === "ctrl+d",
    delta: (viewportHeight) => Math.max(1, Math.floor(viewportHeight / 2)),
  },
  {
    matches: (hit, keyId) => hit("tui.altScreen.lineUp") || keyId === "up",
    delta: () => -1,
  },
  {
    matches: (hit, keyId) => hit("tui.altScreen.lineDown") || keyId === "down",
    delta: () => 1,
  },
];

interface JumpNavBinding {
  matches: (hit: (action: string) => boolean, keyId: string | undefined) => boolean;
  jump: NavJump;
}

const JUMP_NAV_BINDINGS: ReadonlyArray<JumpNavBinding> = [
  { matches: (hit, keyId) => hit("tui.altScreen.top") || keyId === "home", jump: "top" },
  { matches: (hit, keyId) => hit("tui.altScreen.bottom") || keyId === "end", jump: "bottom" },
];

function scrollNavDelta(
  hit: (action: string) => boolean,
  keyId: string | undefined,
  viewportHeight: number,
  PAGE_SCROLL_OVERLAP: number,
): number | null {
  for (const binding of SCROLL_NAV_BINDINGS) {
    if (binding.matches(hit, keyId)) return binding.delta(viewportHeight, PAGE_SCROLL_OVERLAP);
  }
  return null;
}

function jumpNav(hit: (action: string) => boolean, keyId: string | undefined): NavJump | null {
  for (const binding of JUMP_NAV_BINDINGS) {
    if (binding.matches(hit, keyId)) return binding.jump;
  }
  return null;
}

function handleAltScreenNavigationKeys(
  hit: (action: string) => boolean,
  keyId: string | undefined,
  scrollBy: (lines: number) => void,
  scrollToTop: () => void,
  scrollToBottom: () => void,
  viewportHeight: number,
  PAGE_SCROLL_OVERLAP: number,
): boolean {
  const delta = scrollNavDelta(hit, keyId, viewportHeight, PAGE_SCROLL_OVERLAP);
  if (delta !== null) {
    scrollBy(delta);
    return true;
  }
  const jump = jumpNav(hit, keyId);
  if (jump === "top") {
    scrollToTop();
    return true;
  }
  if (jump === "bottom") {
    scrollToBottom();
    return true;
  }
  return false;
}

function handleSearchKeyNavigation(
  keyId: string | undefined,
  key: Key | undefined,
  activeSearch: ActiveSearch | undefined,
  navigateSearch: (direction: -1 | 1) => void,
  closeSearch: () => void,
): boolean {
  if (!activeSearch) return false;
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
  return false;
}

function handleAltScreenSearch(
  data: string,
  activeSearch: ActiveSearch | undefined,
  startSearch: () => void,
  navigateSearch: (direction: -1 | 1) => void,
  closeSearch: () => void,
  key?: Key,
): boolean {
  const keyId = key ? inkKeyId(data, key) : undefined;
  const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);
  if (hit("tui.altScreen.search") || keyId === "ctrl+shift+f") {
    startSearch();
    return true;
  }
  return handleSearchKeyNavigation(keyId, key, activeSearch, navigateSearch, closeSearch);
}

function renderAltScreenContent(
  altScreenActive: boolean,
  children: React.ReactNode,
  width: number,
  height: number,
): React.ReactNode {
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
}

function createAltScreenLifecycle(
  terminalWrite: (data: string) => void,
  setAltScreenActive: React.Dispatch<React.SetStateAction<boolean>>,
  onExit: (() => void) | undefined,
  altScreenActive: boolean,
): { enterAltScreen: () => void; exitAltScreen: () => void } {
  const enterAltScreen = useCallback(() => {
    terminalWrite(`${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${ENABLE_MOUSE}\x1b[2J\x1b[H\x1b[?25l`);
    setAltScreenActive(true);
  }, [terminalWrite, setAltScreenActive]);

  const exitAltScreen = useCallback(() => {
    if (!altScreenActive) return;
    terminalWrite(`${DISABLE_MOUSE}${ENABLE_AUTOWRAP}${EXIT_ALT_SCREEN}\x1b[?25h`);
    setAltScreenActive(false);
    onExit?.();
  }, [altScreenActive, terminalWrite, setAltScreenActive, onExit]);

  return { enterAltScreen, exitAltScreen };
}

function createAltScreenSearchHandlers(
  setActiveSearch: React.Dispatch<React.SetStateAction<ActiveSearch | undefined>>,
  scrollTop: number,
): { startSearch: () => void; closeSearch: () => void } {
  const startSearch = useCallback(() => {
    setActiveSearch({
      query: "",
      matches: [],
      selectedIndex: -1,
      anchorRow: scrollTop,
      selectionMode: "query",
    });
  }, [setActiveSearch, scrollTop]);

  const closeSearch = useCallback(() => {
    setActiveSearch(undefined);
  }, [setActiveSearch]);

  return { startSearch, closeSearch };
}

function createAltScreenScrollHandlers(
  setScrollTop: React.Dispatch<React.SetStateAction<number>>,
  contentHeight: number,
  viewportHeight: number,
): { scrollBy: (lines: number) => void; scrollToTop: () => void; scrollToBottom: () => void } {
  const scrollBy = useCallback((lines: number) => {
    setScrollTop(prev => Math.max(0, Math.min(contentHeight - viewportHeight, prev + lines)));
  }, [setScrollTop, contentHeight, viewportHeight]);

  const scrollToTop = useCallback(() => {
    setScrollTop(0);
  }, [setScrollTop]);

  const scrollToBottom = useCallback(() => {
    setScrollTop(_prev => Math.max(0, contentHeight - viewportHeight));
  }, [setScrollTop, contentHeight, viewportHeight]);

  return { scrollBy, scrollToTop, scrollToBottom };
}

function createAltScreenKeyboardHandler(
  activeSearch: ActiveSearch | undefined,
  stopSelectionAutoScroll: () => void,
  selectionPressActiveRef: React.MutableRefObject<boolean>,
  handleAltScreenWheelEvent: (data: string) => boolean,
  handleAltScreenMouseEvent: (data: string) => boolean,
  handleAltScreenSearch: (data: string, activeSearch: ActiveSearch | undefined, startSearch: () => void, navigateSearch: (direction: -1 | 1) => void, closeSearch: () => void, key?: Key) => boolean,
  handleAltScreenNavigationKeys: (hit: (action: string) => boolean, keyId: string | undefined) => boolean,
  startSearch: () => void,
  navigateSearch: (direction: -1 | 1) => void,
  closeSearch: () => void,
): (data: string, key?: Key) => boolean {
  return (data, key) => {
    const keyId = key ? inkKeyId(data, key) : undefined;
    const hit = (action: string): boolean => keyId !== undefined && getKeybindings().matchesKeyId(keyId, action);
    if (data === "\x1b[O") { // FOCUS_OUT
      stopSelectionAutoScroll();
      selectionPressActiveRef.current = false;
      return true;
    }
    if (data === "\x1b[I") return true; // FOCUS_IN

    // Handle wheel
    if (handleAltScreenWheelEvent(data)) return true;

    // Handle mouse
    if (handleAltScreenMouseEvent(data)) return true;

    // Handle search keys
    if (handleAltScreenSearch(data, activeSearch, startSearch, navigateSearch, closeSearch, key)) return true;

    // Handle navigation keys
    return handleAltScreenNavigationKeys(hit, keyId);
  };
}

function createAltScreenStopScroll(
  selectionAutoScrollTimerRef: React.MutableRefObject<NodeJS.Timeout | undefined>,
  selectionAutoScrollDirectionRef: React.MutableRefObject< -1 | 0 | 1>,
  selectionDragPointerRef: React.MutableRefObject<{ x: number; y: number } | undefined>,
): () => void {
  return useCallback(() => {
    if (selectionAutoScrollTimerRef.current) {
      clearInterval(selectionAutoScrollTimerRef.current);
      selectionAutoScrollTimerRef.current = undefined;
    }
    selectionAutoScrollDirectionRef.current = 0;
    selectionDragPointerRef.current = undefined;
  }, []);
}

function createAltScreenNavigateSearch(
  setActiveSearch: React.Dispatch<React.SetStateAction<ActiveSearch | undefined>>,
): (direction: -1 | 1) => void {
  return useCallback((direction: -1 | 1) => {
    setActiveSearch(prev => {
      if (!prev?.query) return prev;
      return {
        ...prev,
        selectionMode: direction < 0 ? "previous" : "next",
      };
    });
  }, [setActiveSearch]);
}

function createAltScreenInteractionHandlers(
  setActiveSearch: React.Dispatch<React.SetStateAction<ActiveSearch | undefined>>,
  scrollTop: number,
  setScrollTop: React.Dispatch<React.SetStateAction<number>>,
  viewportHeight: number,
  contentHeight: number,
  selectionDragPointerRef: React.MutableRefObject<{ x: number; y: number } | undefined>,
  selectionAutoScrollDirectionRef: React.MutableRefObject< -1 | 0 | 1>,
  selectionAutoScrollTimerRef: React.MutableRefObject<NodeJS.Timeout | undefined>,
): {
  startSearch: () => void;
  closeSearch: () => void;
  scrollBy: (lines: number) => void;
  scrollToTop: () => void;
  scrollToBottom: () => void;
  handleNavigationKeys: (hit: (action: string) => boolean, keyId: string | undefined) => boolean;
  navigateSearch: (direction: -1 | 1) => void;
  stopSelectionAutoScroll: () => void;
} {
  const { startSearch, closeSearch } = createAltScreenSearchHandlers(setActiveSearch, scrollTop);
  const { scrollBy, scrollToTop, scrollToBottom } = createAltScreenScrollHandlers(setScrollTop, contentHeight, viewportHeight);
  const handleNavigationKeys = (hit: (action: string) => boolean, keyId: string | undefined): boolean => handleAltScreenNavigationKeys(hit, keyId, scrollBy, scrollToTop, scrollToBottom, viewportHeight, PAGE_SCROLL_OVERLAP);
  const navigateSearch = createAltScreenNavigateSearch(setActiveSearch);
  const stopSelectionAutoScroll = createAltScreenStopScroll(selectionAutoScrollTimerRef, selectionAutoScrollDirectionRef, selectionDragPointerRef);
  return { startSearch, closeSearch, scrollBy, scrollToTop, scrollToBottom, handleNavigationKeys, navigateSearch, stopSelectionAutoScroll };
}

function createAltScreenWireup(
  params: {
    children: React.ReactNode;
    width: number;
    height: number;
    onExit: (() => void) | undefined;
    altScreenActive: boolean;
    setAltScreenActive: React.Dispatch<React.SetStateAction<boolean>>;
    terminalWrite: (data: string) => void;
    setActiveSearch: React.Dispatch<React.SetStateAction<ActiveSearch | undefined>>;
    activeSearch: ActiveSearch | undefined;
    scrollTop: number;
    setScrollTop: React.Dispatch<React.SetStateAction<number>>;
    viewportHeight: number;
    contentHeight: number;
    selectionDragPointerRef: React.MutableRefObject<{ x: number; y: number } | undefined>;
    selectionAutoScrollDirectionRef: React.MutableRefObject< -1 | 0 | 1>;
    selectionAutoScrollTimerRef: React.MutableRefObject<NodeJS.Timeout | undefined>;
    selectionPressActiveRef: React.MutableRefObject<boolean>;
  },
): { enterAltScreen: () => void; exitAltScreen: () => void; handleViewportInput: (data: string, key?: Key) => boolean } {
  const { terminalWrite, setAltScreenActive, onExit, altScreenActive, setActiveSearch, scrollTop, setScrollTop, viewportHeight, contentHeight, selectionDragPointerRef, selectionAutoScrollDirectionRef, selectionAutoScrollTimerRef, selectionPressActiveRef, activeSearch } = params;
  const { enterAltScreen, exitAltScreen } = createAltScreenLifecycle(terminalWrite, setAltScreenActive, onExit, altScreenActive);
  const handlers = createAltScreenInteractionHandlers(setActiveSearch, scrollTop, setScrollTop, viewportHeight, contentHeight, selectionDragPointerRef, selectionAutoScrollDirectionRef, selectionAutoScrollTimerRef);
  const handleViewportInput = createAltScreenKeyboardHandler(activeSearch, handlers.stopSelectionAutoScroll, selectionPressActiveRef, handleAltScreenWheelEvent, handleAltScreenMouseEvent, handleAltScreenSearch, handlers.handleNavigationKeys, handlers.startSearch, handlers.navigateSearch, handlers.closeSearch);
  return { enterAltScreen, exitAltScreen, handleViewportInput };
}

function useAltScreenComponent(
  params: {
    children: React.ReactNode;
    width: number;
    height: number;
    onExit: (() => void) | undefined;
    altScreenActive: boolean;
    setAltScreenActive: React.Dispatch<React.SetStateAction<boolean>>;
    terminalWrite: (data: string) => void;
    setActiveSearch: React.Dispatch<React.SetStateAction<ActiveSearch | undefined>>;
    activeSearch: ActiveSearch | undefined;
    scrollTop: number;
    setScrollTop: React.Dispatch<React.SetStateAction<number>>;
    viewportHeight: number;
    contentHeight: number;
    selectionDragPointerRef: React.MutableRefObject<{ x: number; y: number } | undefined>;
    selectionAutoScrollDirectionRef: React.MutableRefObject< -1 | 0 | 1>;
    selectionAutoScrollTimerRef: React.MutableRefObject<NodeJS.Timeout | undefined>;
    selectionPressActiveRef: React.MutableRefObject<boolean>;
  },
): React.ReactNode {
  const { altScreenActive } = params;
  const { enterAltScreen, exitAltScreen, handleViewportInput } = createAltScreenWireup(params);

  useEffect(() => {
    enterAltScreen();
    return () => exitAltScreen();
  }, [enterAltScreen, exitAltScreen]);

  // Handle keyboard input for alt-screen
  useInput((data, key) => {
    if (!altScreenActive) return;
    if (handleViewportInput(data, key)) return;
  });

  return renderAltScreenContent(altScreenActive, params.children, params.width, params.height);
}

export const AltScreen: React.FC<AltScreenProps> = ({
  children: _children,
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

  return useAltScreenComponent({
    children: _children,
    width,
    height,
    onExit,
    altScreenActive,
    setAltScreenActive,
    terminalWrite,
    setActiveSearch,
    activeSearch,
    scrollTop,
    setScrollTop,
    viewportHeight,
    contentHeight,
    selectionDragPointerRef,
    selectionAutoScrollDirectionRef,
    selectionAutoScrollTimerRef,
    selectionPressActiveRef,
  });
};

export default AltScreen;