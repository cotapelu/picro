// VirtualScrollView - cắt lát dữ liệu theo khung nhìn để hiển thị lớn trên terminal
// Ink không có scrollable <Box> tích hợp → component này tự tính toán đoạn hiển
// thị dựa trên useWindowSize và trạng thái cuộn.

import React, { useRef, useState, useEffect } from "react";
import { Box, Text, useWindowSize } from "ink";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

export type ScrollDirection = "up" | "down";

export interface VirtualScrollViewProps {
  items: React.ReactNode[];
  itemHeight?: number;
  viewportHeight?: number;
  follow?: "none" | "end";
  initialFollow?: boolean;
  onScrollChange?: (scrollTop: number, followingEnd: boolean) => void;
  scrollbarTrackStyle?: (text: string) => string;
  scrollbarThumbStyle?: (text: string) => string;
  scrollbar?: "auto" | "always" | "hidden";
  gap?: number;
}

interface ScrollState {
  scrollTop: number;
  followingEnd: boolean;
  viewportHeight: number;
  contentHeight: number;
}

const DEFAULT_ITEM_HEIGHT = 1;
const DEFAULT_GAP = 0;
const MIN_VIEWPORT_HEIGHT = 5;

function computeMaxScroll(
  itemCount: number,
  viewportHeight: number,
  itemHeight: number,
  gap: number,
): number {
  const effectiveItemHeight = Math.max(1, itemHeight + gap);
  const visibleCount = Math.max(1, Math.floor(viewportHeight / effectiveItemHeight));
  return Math.max(0, itemCount - visibleCount);
}

function nextScrollState(
  prev: ScrollState,
  itemCount: number,
  effectiveItemHeight: number,
  itemHeight: number,
  gap: number,
): ScrollState {
  const contentHeight = itemCount * effectiveItemHeight;
  const maxScroll = computeMaxScroll(itemCount, prev.viewportHeight, itemHeight, gap);
  let scrollTop = prev.scrollTop;
  let followingEnd = prev.followingEnd;

  if (followingEnd) {
    scrollTop = maxScroll;
  } else {
    scrollTop = Math.min(scrollTop, maxScroll);
    followingEnd = scrollTop >= maxScroll && maxScroll > 0;
  }

  return {
    ...prev,
    contentHeight,
    scrollTop,
    followingEnd,
  };
}

function useScrollState(
  itemCount: number,
  effectiveItemHeight: number,
  itemHeight: number,
  gap: number,
  height: number,
  initialFollow: boolean,
  follow: "none" | "end",
): ScrollState {
  const [state, setState] = useState<ScrollState>(() => ({
    scrollTop: 0,
    followingEnd: initialFollow || follow === "end",
    viewportHeight: height,
    contentHeight: itemCount * effectiveItemHeight,
  }));

  useEffect(() => {
    setState((prev) => nextScrollState(prev, itemCount, effectiveItemHeight, itemHeight, gap));
  }, [itemCount, effectiveItemHeight, itemHeight, gap]);

  return state;
}

function useScrollChangeNotifier(
  scrollTop: number,
  followingEnd: boolean,
  onScrollChange: ((scrollTop: number, followingEnd: boolean) => void) | undefined,
): void {
  const prevScrollTopRef = useRef(scrollTop);
  const prevFollowingEndRef = useRef(followingEnd);

  useEffect(() => {
    if (!onScrollChange) return;
    if (prevScrollTopRef.current === scrollTop && prevFollowingEndRef.current === followingEnd) return;
    prevScrollTopRef.current = scrollTop;
    prevFollowingEndRef.current = followingEnd;
    onScrollChange(scrollTop, followingEnd);
  }, [scrollTop, followingEnd, onScrollChange]);
}

function computeVisibleItems(
  items: React.ReactNode[],
  state: ScrollState,
  visibleCount: number,
  itemHeight: number,
  maxScroll: number,
): React.ReactNode[] {
  const visibleStart = state.followingEnd ? maxScroll : Math.min(state.scrollTop, maxScroll);
  const visibleEnd = Math.min(visibleStart + visibleCount, items.length);
  return items.slice(visibleStart * itemHeight, visibleEnd * itemHeight);
}

function shouldShowScrollbar(scrollbar: "auto" | "always" | "hidden", state: ScrollState): boolean {
  if (scrollbar === "always") return true;
  if (scrollbar === "hidden") return false;
  return state.contentHeight > state.viewportHeight;
}

function shouldRenderScrollbarBox(state: ScrollState, showScrollbar: boolean): boolean {
  return showScrollbar && state.contentHeight > state.viewportHeight && state.viewportHeight > 0;
}

function renderVisibleItems(visibleItems: React.ReactNode[]): React.ReactNode[] {
  return visibleItems.map((item, i) => (
    <React.Fragment key={`vsv-${i}`}>{item}</React.Fragment>
  ));
}

export const VirtualScrollView: React.FC<VirtualScrollViewProps> = ({
  items,
  itemHeight = DEFAULT_ITEM_HEIGHT,
  viewportHeight: propViewportHeight,
  follow = "none",
  initialFollow = false,
  onScrollChange,
  scrollbarTrackStyle,
  scrollbarThumbStyle,
  scrollbar = "auto",
  gap = DEFAULT_GAP,
}) => {
  const { rows } = useWindowSize();
  const height = propViewportHeight ?? Math.max(MIN_VIEWPORT_HEIGHT, rows - 4);
  const effectiveItemHeight = Math.max(1, itemHeight + gap);
  const visibleCount = Math.max(1, Math.floor(height / effectiveItemHeight));

  const state = useScrollState(items.length, effectiveItemHeight, itemHeight, gap, height, initialFollow, follow);
  useScrollChangeNotifier(state.scrollTop, state.followingEnd, onScrollChange);

  const maxScroll = computeMaxScroll(items.length, state.viewportHeight, itemHeight, gap);
  const visibleItems = computeVisibleItems(items, state, visibleCount, itemHeight, maxScroll);

  const scrollbarTrack = scrollbarTrackStyle ?? ((t: string) => `\x1b[90m${t}\x1b[39m`);
  const scrollbarThumb = scrollbarThumbStyle ?? ((t: string) => `\x1b[37m${t}\x1b[39m`);

  const showScrollbar = shouldShowScrollbar(scrollbar, state);
  const showScrollbarBox = shouldRenderScrollbarBox(state, showScrollbar);

  return renderVirtualScroll(visibleItems, showScrollbar, showScrollbarBox, state, scrollbarTrack, scrollbarThumb);
};

function renderVirtualScroll(
  visibleItems: React.ReactNode[],
  showScrollbar: boolean,
  showScrollbarBox: boolean,
  state: ScrollState,
  scrollbarTrack: (t: string) => string,
  scrollbarThumb: (t: string) => string,
): React.ReactNode {
  return (
    <Box flexDirection="column" width={DEFAULT_TERMINAL_WIDTH}>
      <Box flexDirection="column" width={showScrollbar ? DEFAULT_TERMINAL_WIDTH - 1 : DEFAULT_TERMINAL_WIDTH}>
        {renderVisibleItems(visibleItems)}
      </Box>
      {showScrollbarBox ? (
        <Box flexDirection="column" width={1}>
          {renderScrollbarLines(state, scrollbarTrack, scrollbarThumb)}
        </Box>
      ) : null}
    </Box>
  );
}

function renderScrollbarLines(
  state: ScrollState,
  scrollbarTrack: (t: string) => string,
  scrollbarThumb: (t: string) => string,
): React.ReactNode[] {
  const maxScrollTop = state.contentHeight - state.viewportHeight;
  const thumbHeight = Math.max(
    1,
    Math.floor((state.viewportHeight / state.contentHeight) * state.viewportHeight),
  );
  const thumbTop =
    maxScrollTop > 0
      ? Math.floor((state.scrollTop / maxScrollTop) * (state.viewportHeight - thumbHeight))
      : 0;

  return Array.from({ length: state.viewportHeight }).map((_, i) => (
    <Text key={`sb-${i}`}>
      {i >= thumbTop && i < thumbTop + thumbHeight ? scrollbarThumb("█") : scrollbarTrack("│")}
    </Text>
  ));
}

export default VirtualScrollView;
