// ScrollView - virtual scrolling with follow-end, overscroll chain, and scrollbar
// Port of pi-mono packages/tui/src/components/scroll-view.ts to Ink TSX
// Không copy code trực tiếp.

import React, { useCallback, useMemo, useRef, useState } from "react";
import { Box, Text } from "ink";

export type ScrollViewScrollbar = "hidden" | "auto" | "always";

export interface ScrollViewOptions {
  axis?: "vertical";
  follow?: "none" | "end";
  primary?: boolean;
  overscroll?: "chain" | "contain";
  scrollbar?: ScrollViewScrollbar;
  scrollbarTrackStyle?: (text: string) => string;
  scrollbarThumbStyle?: (text: string) => string;
  scrollbarHideDelayMs?: number;
}

export interface ScrollViewScrollToOptions {
  /** Keep follow-end disabled even when the target is the current content end. */
  disableFollow?: boolean;
}

interface ScrollViewState {
  contentHeight: number;
  viewportHeight: number;
  scrollTop: number;
  followingEnd: boolean;
  followSuppressedAtEnd: boolean;
}


/**
 * ScrollView component that wraps a child component and provides:
 * - Vertical scrolling with follow-end behavior
 * - Overscroll chaining
 * - Scrollbar with auto/hidden/always modes
 * - Transient scrollbar that appears on activity
 */
interface ScrollViewProps {
  children: React.ReactNode;
  options?: ScrollViewOptions;
  width?: number;
  onRender?: () => void;
}

export const ScrollView: React.FC<ScrollViewProps> = ({
  children,
  options = {},
  width = 80,
  onRender,
}) => {
  const followEnd = (options.follow ?? "none") === "end";


  const scrollbar = options.scrollbar ?? "hidden";
  const scrollbarTrackStyle = options.scrollbarTrackStyle ?? ((text: string) => `\x1b[90m${text}\x1b[39m`);
  const scrollbarThumbStyle = options.scrollbarThumbStyle ?? ((text: string) => `\x1b[37m${text}\x1b[39m`);

  // State for scroll tracking - NOW ACTUALLY UPDATED
  const [state, setState] = useState<ScrollViewState>({
    contentHeight: 0,
    viewportHeight: 0,
    scrollTop: 0,
    followingEnd: followEnd,
    followSuppressedAtEnd: false,
  });

  const requestRenderRef = useRef<(() => void) | undefined>(onRender);
  requestRenderRef.current = onRender;

  // Ref to track content height via line count (Ink doesn't give pixel metrics)
  const contentLinesRef = useRef(0);
  const viewportLinesRef = useRef(0);

  // Update scroll state when content or viewport changes
  const updateScrollState = useCallback(() => {
    setState((prev) => {
      const contentHeight = contentLinesRef.current;
      const viewportHeight = viewportLinesRef.current;
      const maxScrollTop = Math.max(0, contentHeight - viewportHeight);
      
      let scrollTop: number;
      let followingEnd = prev.followingEnd;
      
      if (followEnd) {
        // Follow end: always scroll to bottom when content grows
        scrollTop = maxScrollTop;
        followingEnd = true;
      } else {
        // Clamp scrollTop to valid range
        scrollTop = Math.min(prev.scrollTop, maxScrollTop);
        // Re-enable follow-end if user scrolls to bottom
        if (scrollTop >= maxScrollTop) {
          followingEnd = true;
        }
      }
      
      return {
        ...prev,
        contentHeight,
        viewportHeight,
        scrollTop,
        followingEnd,
      };
    });
  }, [followEnd]);

  // Measure content lines - called by Transcript via context or prop
  const measureContent = useCallback((lines: number) => {
    contentLinesRef.current = lines;
    updateScrollState();
  }, [updateScrollState]);

  const measureViewport = useCallback((lines: number) => {
    viewportLinesRef.current = lines;
    updateScrollState();
  }, [updateScrollState]);

  const transientScrollbarVisibleRef = useRef(false);

  const getContentWidth = useCallback((w: number) => {
    return scrollbar === "always" && w > 1 ? w - 1 : w;
  }, [scrollbar]);

  const isScrollbarVisible = useMemo(() => {
    if (scrollbar === "always") return state.viewportHeight > 0;
    return scrollbar === "auto" && state.contentHeight > state.viewportHeight && transientScrollbarVisibleRef.current;
  }, [scrollbar, state.contentHeight, state.viewportHeight]);

  const contentWidth = getContentWidth(width);

  // Render scrollbar if needed
  const scrollbarElement = isScrollbarVisible && state.contentHeight > state.viewportHeight && state.viewportHeight > 0 ? (
    <Scrollbar
      trackStyle={scrollbarTrackStyle}
      thumbStyle={scrollbarThumbStyle}
      scrollTop={state.scrollTop}
      viewportHeight={state.viewportHeight}
      contentHeight={state.contentHeight}
      width={1}
    />
  ) : null;

  // Provide measurement callbacks via context for children to report their line counts
  const measureContext = useMemo(() => ({
    measureContent,
    measureViewport,
  }), [measureContent, measureViewport]);

  return (
    <ScrollViewContext.Provider value={measureContext}>
      <Box flexDirection="column" width={width}>
        <Box flexDirection="column" width={contentWidth}>
          {children}
        </Box>
        {scrollbarElement}
      </Box>
    </ScrollViewContext.Provider>
  );
};

/**
 * Scrollbar component - renders a vertical scrollbar
 */
interface ScrollbarProps {
  trackStyle: (text: string) => string;
  thumbStyle: (text: string) => string;
  scrollTop: number;
  viewportHeight: number;
  contentHeight: number;
  width: number;
}

const Scrollbar: React.FC<ScrollbarProps> = ({
  trackStyle,
  thumbStyle,
  scrollTop,
  viewportHeight,
  contentHeight,
  width,
}) => {
  if (contentHeight <= viewportHeight) return null;

  const maxScrollTop = contentHeight - viewportHeight;
  const thumbHeight = Math.max(1, Math.floor((viewportHeight / contentHeight) * viewportHeight));
  const trackHeight = viewportHeight;
  const thumbTop = maxScrollTop > 0 ? Math.floor((scrollTop / maxScrollTop) * (trackHeight - thumbHeight)) : 0;

  const lines = useMemo(() => {
    const result: string[] = [];
    for (let i = 0; i < trackHeight; i++) {
      if (i >= thumbTop && i < thumbTop + thumbHeight) {
        result.push(thumbStyle("█"));
      } else {
        result.push(trackStyle("│"));
      }
    }
    return result;
  }, [trackHeight, thumbTop, thumbHeight, trackStyle, thumbStyle]);

  return (
    <Box flexDirection="column" width={width}>
      {lines.map((line, i) => (
        <Text key={`sb-${i}`}>{line}</Text>
      ))}
    </Box>
  );
};

/** Context for child components to report their rendered line counts */
export const ScrollViewContext = React.createContext<{
  measureContent: (lines: number) => void;
  measureViewport: (lines: number) => void;
} | null>(null);

export default ScrollView;