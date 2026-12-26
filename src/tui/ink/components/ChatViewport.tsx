// ChatViewport - bố cục transcript + dock nhập liệu cố định
// Bắt chước nguyên tắc pi-mono modes/interactive/chat-viewport.ts:
//   - root = VStack: transcript (basis 0, grow 1, shrink 1, minSize 1)
//     + dock (basis auto, grow 0, shrink 1, minSize 1)
//   - dock = VStack các lớp: tin nhắn chờ, trạng thái, widget trên, editor,
//     widget dưới, footer — tất cả shrink 1, editor minSize 3
//   - Trong Ink: transcript chiếm flexGrow=1, dock là Box flexShrink=0
//   - follow end + scrollbar cho transcript
// Port sang Ink TSX, khong copy code truc iep.

const DEFAULT_VIEWPORT_WIDTH = 80;

import React, { useMemo, memo } from "react";
import { Box, Box as InkBox } from "ink";
import { ScrollView, type ScrollViewOptions, type ScrollViewFollow } from "./ScrollView.js";

export interface ChatViewportProps {
  /** Vùng nội dung hội thoại (đã cuộn). */
  transcript: React.ReactNode;
  /** Các lớp trong dock nhập liệu, từ trên xuống. */
  pendingMessages?: React.ReactNode;
  status?: React.ReactNode;
  widgetsAbove?: React.ReactNode;
  /** Ô nhập liệu; không bao giờ bị co xuống dưới 3 dòng. */
  editor: React.ReactNode;
  widgetsBelow?: React.ReactNode;
  footer?: React.ReactNode;
  /** Chiều rộng khung nhìn (dùng cho ScrollView). */
  width?: number;
  /** ScrollView options for transcript area */
  scrollViewOptions?: ScrollViewOptions;
  /** Initial follow mode ("end" = auto-scroll to bottom). */
  initialFollow?: ScrollViewFollow;
  /** Callback when scroll position or follow state changes */
  onScroll?: (scrollTop: number, followingEnd: boolean) => void;
  /** Tắt ScrollView: render transcript thẳng ra terminal, để terminal tự cuộn scrollback. */
  useScrollView?: boolean;
}

/**
 * Bố cục chính của chế độ tương tác:
 *   - Transcript giãn chiếm toàn bộ không gian còn lại
 *   - Dock nhập liệu cố định ở đáy, co lại trước khi bị đẩy khỏi màn hình
 *   - Ô nhập liệu luôn giữ tối thiểu 3 dòng
 */
function renderTranscript(
  transcript: React.ReactNode,
  options: ScrollViewOptions,
  initialFollow: ScrollViewFollow | undefined,
  width: number,
  onScroll: ((scrollTop: number, followingEnd: boolean) => void) | undefined,
  useScrollView: boolean,
): React.ReactNode {
  const transcriptBox = (
    <Box
      flexDirection="column"
      flexGrow={useScrollView ? 0 : 1}
      flexShrink={1}
      minHeight={1}
    >
      {transcript}
    </Box>
  );
  if (!useScrollView) return transcriptBox;
  return (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1}>
      <ScrollView
        options={options}
        initialFollow={initialFollow}
        width={width}
        onScroll={onScroll}
      >
        {transcriptBox}
      </ScrollView>
    </Box>
  );
}

function renderDock(
  pendingMessages: React.ReactNode | undefined,
  status: React.ReactNode | undefined,
  widgetsAbove: React.ReactNode | undefined,
  editor: React.ReactNode,
  widgetsBelow: React.ReactNode | undefined,
  footer: React.ReactNode | undefined,
): React.ReactNode {
  return (
    <InkBox flexDirection="column" flexShrink={0} minHeight={1}>
      {pendingMessages ? <Box flexShrink={1} minHeight={0}>{pendingMessages}</Box> : null}
      {status ? <Box flexShrink={1} minHeight={0}>{status}</Box> : null}
      {widgetsAbove ? <Box flexShrink={1} minHeight={0}>{widgetsAbove}</Box> : null}
      <Box flexShrink={1} minHeight={1}>
        {editor}
      </Box>
      {widgetsBelow ? <Box flexShrink={1} minHeight={0}>{widgetsBelow}</Box> : null}
      {footer ? <Box flexShrink={1} minHeight={0}>{footer}</Box> : null}
    </InkBox>
  );
}

const ChatViewportInner: React.FC<ChatViewportProps> = ({
  transcript,
  pendingMessages,
  status,
  widgetsAbove,
  editor,
  widgetsBelow,
  footer,
  width = DEFAULT_VIEWPORT_WIDTH,
  scrollViewOptions = {},
  initialFollow,
  onScroll,
  useScrollView = true,
}) => {
  // Default ScrollView options matching pi-mono: follow=end, primary=true, overscroll=chain
  const mergedOptions = useMemo<ScrollViewOptions>(() => ({
    follow: "end",
    primary: true,
    overscroll: "chain",
    scrollbar: "hidden",
    ...scrollViewOptions,
  }), [scrollViewOptions]);

  return (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1}>
      {renderTranscript(transcript, mergedOptions, initialFollow, width, onScroll, useScrollView)}
      {renderDock(pendingMessages, status, widgetsAbove, editor, widgetsBelow, footer)}
    </Box>
  );
};

const ChatViewportMemo = memo(ChatViewportInner);
export default ChatViewportMemo;
export { ChatViewportInner, ChatViewportMemo as ChatViewport };
