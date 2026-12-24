// VirtualScrollView - cắt lát dữ liệu theo khung nhìn để hiển thị lớn trên terminal
// Ink không có scrollable <Box> tích hợp → component này tự tính toán đoạn hiển
// thị dựa trên useWindowSize và trạng thái cuộn.

/* eslint-disable max-lines-per-function, max-lines, no-magic-numbers */

import React, { useCallback, useRef, useState, useEffect } from "react";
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

  const [state, setState] = useState<ScrollState>({
    scrollTop: 0,
    followingEnd: initialFollow || follow === "end",
    viewportHeight: height,
    contentHeight: items.length * effectiveItemHeight,
  });

  const updateScrollState = useCallback(() => {
    setState((prev) => {
      const contentHeight = items.length * effectiveItemHeight;
      const maxScroll = computeMaxScroll(items.length, prev.viewportHeight, itemHeight, gap);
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
    });
  }, [items.length, itemHeight, gap, height]);

  useEffect(() => {
    updateScrollState();
  }, [items.length, updateScrollState]);

  const prevScrollTopRef = useRef(state.scrollTop);
  const prevFollowingEndRef = useRef(state.followingEnd);

  useEffect(() => {
    if (
      onScrollChange &&
      (prevScrollTopRef.current !== state.scrollTop ||
        prevFollowingEndRef.current !== state.followingEnd)
    ) {
      prevScrollTopRef.current = state.scrollTop;
      prevFollowingEndRef.current = state.followingEnd;
      onScrollChange(state.scrollTop, state.followingEnd);
    }
  }, [state.scrollTop, state.followingEnd, onScrollChange]);

  const maxScroll = computeMaxScroll(items.length, state.viewportHeight, itemHeight, gap);
  const visibleStart = state.followingEnd ? maxScroll : Math.min(state.scrollTop, maxScroll);
  const visibleEnd = Math.min(visibleStart + visibleCount, items.length);
  const visibleItems = items.slice(visibleStart * itemHeight, visibleEnd * itemHeight);

  const scrollbarTrack = scrollbarTrackStyle ?? ((t: string) => `\x1b[90m${t}\x1b[39m`);
  const scrollbarThumb = scrollbarThumbStyle ?? ((t: string) => `\x1b[37m${t}\x1b[39m`);

  const showScrollbar =
    scrollbar === "always" || (scrollbar === "auto" && state.contentHeight > state.viewportHeight);

  return (
    <Box flexDirection="column" width={DEFAULT_TERMINAL_WIDTH}>
      <Box flexDirection="column" width={showScrollbar ? DEFAULT_TERMINAL_WIDTH - 1 : DEFAULT_TERMINAL_WIDTH}>
        {visibleItems.map((item, i) => (
          <React.Fragment key={`vsv-${i}`}>{item}</React.Fragment>
        ))}
      </Box>
      {showScrollbar && state.contentHeight > state.viewportHeight && state.viewportHeight > 0 ? (
        <Box flexDirection="column" width={1}>
          {renderScrollbarLines(state, scrollbarTrack, scrollbarThumb)}
        </Box>
      ) : null}
    </Box>
  );
};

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
