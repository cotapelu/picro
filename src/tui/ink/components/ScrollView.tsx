// ScrollView - simple viewport window with follow-end
// Manages scroll state internally (uncontrolled). onScroll is a notification
// callback only — it never feeds back into controlled props, so there is no
// update-depth feedback loop with the parent.



import React, { useCallback, useMemo, useRef, useState, useEffect } from "react";
import { Box, Text } from "ink";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

export type ScrollViewFollow = "none" | "end";

export interface ScrollViewOptions {
  axis?: "vertical";
  follow?: ScrollViewFollow;
  primary?: boolean;
  overscroll?: "chain" | "contain";
  scrollbar?: "hidden" | "auto" | "always";
  scrollbarTrackStyle?: (text: string) => string;
  scrollbarThumbStyle?: (text: string) => string;
}

interface ScrollViewProps {
  children: React.ReactNode;
  options?: ScrollViewOptions;
  width?: number;
  initialFollow?: ScrollViewFollow;
  onScroll?: (scrollTop: number, followingEnd: boolean) => void;
}

const SCROLL_STATE_THROTTLE_MS = 50;

function computeScrollState(
  contentHeight: number,
  viewportHeight: number,
  prevScrollTop: number,
  prevFollowingEnd: boolean,
): { scrollTop: number; followingEnd: boolean } {
  const maxScrollTop = Math.max(0, contentHeight - viewportHeight);
  let scrollTop: number;
  let followingEnd: boolean;

  if (prevFollowingEnd) {
    scrollTop = maxScrollTop;
    followingEnd = true;
  } else {
    scrollTop = Math.min(prevScrollTop, maxScrollTop);
    followingEnd = scrollTop >= maxScrollTop;
  }

  return { scrollTop, followingEnd };
}

function useScrollState(startFollow: boolean) {
  const [state, setState] = useState({
    contentHeight: 0,
    viewportHeight: 0,
    scrollTop: 0,
    followingEnd: startFollow,
  });

  const contentLinesRef = useRef(0);
  const viewportLinesRef = useRef(0);
  const lastMeasureTime = useRef(0);

  const updateScrollState = useCallback(() => {
    setState((prev) => {
      const contentHeight = contentLinesRef.current;
      const viewportHeight = viewportLinesRef.current;
      const { scrollTop, followingEnd } = computeScrollState(
        contentHeight,
        viewportHeight,
        prev.scrollTop,
        prev.followingEnd,
      );
      return { contentHeight, viewportHeight, scrollTop, followingEnd };
    });
  }, []);

  const measureThrottled = useCallback(
    (lines: number, isContent: boolean) => {
      if (isContent) contentLinesRef.current = lines;
      else viewportLinesRef.current = lines;
      const now = Date.now();
      if (now - lastMeasureTime.current < SCROLL_STATE_THROTTLE_MS) return;
      lastMeasureTime.current = now;
      updateScrollState();
    },
    [updateScrollState],
  );

  const measureContent = useCallback((lines: number) => measureThrottled(lines, true), [
    measureThrottled,
  ]);
  const measureViewport = useCallback((lines: number) => measureThrottled(lines, false), [
    measureThrottled,
  ]);

  return { state, measureContent, measureViewport };
}

function useScrollBarVisibility(
  scrollbar: string,
  contentHeight: number,
  viewportHeight: number,
) {
  const isVisible =
    scrollbar === "always" || (scrollbar === "auto" && contentHeight > viewportHeight);
  return isVisible && contentHeight > viewportHeight && viewportHeight > 0;
}

const ScrollViewInner = (props: ScrollViewProps) => {
  const { children, options = {}, width = DEFAULT_TERMINAL_WIDTH, initialFollow, onScroll } =
    props;
  const startFollow = initialFollow ? initialFollow === "end" : (options.follow ?? "none") === "end";

  const { state, measureContent, measureViewport } = useScrollState(startFollow);

  const prevScrollTopRef = useRef(state.scrollTop);
  const prevFollowingEndRef = useRef(state.followingEnd);

  useEffect(() => {
    if (
      onScroll &&
      (prevScrollTopRef.current !== state.scrollTop ||
        prevFollowingEndRef.current !== state.followingEnd)
    ) {
      prevScrollTopRef.current = state.scrollTop;
      prevFollowingEndRef.current = state.followingEnd;
      onScroll(state.scrollTop, state.followingEnd);
    }
  }, [state.scrollTop, state.followingEnd, onScroll]);

  const { scrollbar, contentWidth } = resolveScrollViewLayout(options, width);
  const scrollbarTrackStyle = options.scrollbarTrackStyle ?? ((t: string) => `\x1b[90m${t}\x1b[39m`);
  const scrollbarThumbStyle = options.scrollbarThumbStyle ?? ((t: string) => `\x1b[37m${t}\x1b[39m`);

  const showScrollbar = useScrollBarVisibility(scrollbar, state.contentHeight, state.viewportHeight);

  const contextValue = useMemo(() => ({ measureContent, measureViewport }), [
    measureContent,
    measureViewport,
  ]);

  return (
    <ScrollViewContext.Provider value={contextValue}>
      <ScrollViewContent
        children={children}
        showScrollbar={showScrollbar}
        scrollbarTrackStyle={scrollbarTrackStyle}
        scrollbarThumbStyle={scrollbarThumbStyle}
        scrollTop={state.scrollTop}
        viewportHeight={state.viewportHeight}
        contentHeight={state.contentHeight}
        width={width}
        contentWidth={contentWidth}
      />
    </ScrollViewContext.Provider>
  );
};

export const ScrollView = React.memo(ScrollViewInner);

function ScrollViewContent(props: {
  children: React.ReactNode;
  showScrollbar: boolean;
  scrollbarTrackStyle: (t: string) => string;
  scrollbarThumbStyle: (t: string) => string;
  scrollTop: number;
  viewportHeight: number;
  contentHeight: number;
  width: number;
  contentWidth: number;
}) {
  const {
    children,
    showScrollbar,
    scrollbarTrackStyle,
    scrollbarThumbStyle,
    scrollTop,
    viewportHeight,
    contentHeight,
    width,
    contentWidth,
  } = props;
  return (
    <Box flexDirection="column" width={width}>
      <Box flexDirection="column" width={contentWidth}>
        {children}
      </Box>
      {showScrollbar ? (
        <ScrollBarMemo
          trackStyle={scrollbarTrackStyle}
          thumbStyle={scrollbarThumbStyle}
          scrollTop={scrollTop}
          viewportHeight={viewportHeight}
          contentHeight={contentHeight}
          width={1}
        />
      ) : null}
    </Box>
  );
}

/** Giải quyết scrollbar mode và contentWidth từ options và width. */
function resolveScrollViewLayout(
  options: ScrollViewProps["options"] = {},
  width: number,
): { scrollbar: string; contentWidth: number } {
  const scrollbar = options.scrollbar ?? "hidden";
  const contentWidth = scrollbar === "always" && width > 1 ? width - 1 : width;
  return { scrollbar, contentWidth };
}

const Scrollbar: React.FC<{
  trackStyle: (t: string) => string;
  thumbStyle: (t: string) => string;
  scrollTop: number;
  viewportHeight: number;
  contentHeight: number;
  width: number;
}> = ({ trackStyle, thumbStyle, scrollTop, viewportHeight, contentHeight, width }) => {
  if (contentHeight <= viewportHeight) return null;

  const maxScrollTop = contentHeight - viewportHeight;
  const thumbHeight = Math.max(
    1,
    Math.floor((viewportHeight / contentHeight) * viewportHeight),
  );
  const thumbTop =
    maxScrollTop > 0
      ? Math.floor((scrollTop / maxScrollTop) * (viewportHeight - thumbHeight))
      : 0;

  const lines = useMemo(() => {
    const result: string[] = [];
    for (let i = 0; i < viewportHeight; i++) {
      result.push(i >= thumbTop && i < thumbTop + thumbHeight ? thumbStyle("█") : trackStyle("│"));
    }
    return result;
  }, [viewportHeight, thumbTop, thumbHeight, trackStyle, thumbStyle]);

  return (
    <Box flexDirection="column" width={width}>
      {lines.map((line, i) => <Text key={`sb-${i}`}>{line}</Text>)}
    </Box>
  );
};

const ScrollBarMemo = React.memo(Scrollbar);

export const ScrollViewContext = React.createContext<{
  measureContent: (lines: number) => void;
  measureViewport: (lines: number) => void;
} | null>(null);

export default ScrollView;
