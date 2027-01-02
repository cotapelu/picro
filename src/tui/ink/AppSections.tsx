// AppSections - các vùng hiển thị của App + AppView (tách từ App.tsx,
// Iteration 104, max-lines-per-function). JSX giữ nguyên cấu trúc/cấu trúc
// prop so với bản gốc; chỉ di chuyển, không đổi hành vi.

/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import React from "react";
import { Box, Static, Text } from "ink";
import type { FooterData } from "../../modes/interactive/types.js";
import { getTheme, fg } from "./theme/index.js";
import type { InteractiveControllerLike, IndicatorState } from "./controller-bridge.js";
import { ChatViewport } from "./components/ChatViewport.js";
import { Header } from "./components/Header.js";
import { MessageInput } from "./components/MessageInput.js";
import { StatusBar } from "./components/StatusBar.js";
import { Toast } from "./components/Toast.js";
import { Modal } from "./components/Modal.js";
import { StatusIndicator } from "./components/StatusIndicator.js";
import { TranscriptRow, type TranscriptItem } from "./components/Transcript.js";
import { SmoothTranscript } from "./components/SmoothTranscript.js";
import { AltScreenSearch } from "./components/AltScreenSearch.js";
import { MouseHandler, type MouseHandlerEvent } from "./components/MouseHandler.js";
import { stripAnsiCodes } from '../../utils/ansi.js';
import {
  BANNER_ITEM,
  type AppStateBundle,
  type QueueState,
  type SearchState,
} from "./AppBindings.js";

/**
 * Xử lý sự kiện chuột từ terminal (qua MouseHandler).
 * Hiện tại chỉ log, có thể mở rộng để xử lý click chọn session, model, v.v.
 */
export const handleMouse = (_event: MouseHandlerEvent): void => {
  // TODO: Xử lý click chuột vào các mục trong transcript, selector, v.v.
  // Ví dụ: click vào model trong ModelSelector, click vào session trong SessionSelector
};

const SearchBox: React.FC<{
  query: string;
  onChange: (query: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  width: number;
}> = ({ query }) => {
  // Lưu ý: component này KHÔNG gọi useInput vì Ink chỉ cho một component nhận
  // phím. Phím được route từ MessageInput -> onAppAction -> controller -> App.
  const t = getTheme();
  return (
    <Box flexDirection="row">
      <Text>{t.fg("accent", "/")}</Text>
      <Text>{t.fg("text", query)}</Text>
      <Text>{t.fg("accent", "_")}</Text>
      <Text>{t.fg("dim", "  Enter: kết quả tiếp · Esc: đóng")}</Text>
    </Box>
  );
};

/** Hàng đợi hiển thị trong dock nhập liệu (pi-mono updatePendingMessagesDisplay). */
const PendingQueue: React.FC<{
  queue: QueueState;
  width: number;
}> = ({ queue, width }) => {
  const t = getTheme();
  return (
    <Box flexDirection="column">
      {queue.steering.map((text, i) => (
        <Text key={`st-${i}`}>{truncateLine(t.fg("dim", `Steering: ${text}`), width)}</Text>
      ))}
      {queue.followUp.map((text, i) => (
        <Text key={`fu-${i}`}>{truncateLine(t.fg("dim", `Follow-up: ${text}`), width)}</Text>
      ))}
      <Text>{t.fg("dim", "↳ đang chờ agent xử lý")}</Text>
    </Box>
  );
};

/** Cắt một dòng theo chiều rộng khung nhìn (bỏ qua escape). */
function truncateLine(text: string, width: number): string {
  const plain = stripAnsiCodes(text);
  if (plain.length <= width) return text;
  return `${text.slice(0, Math.max(0, width - 1))}…`;
}

/** Danh sách dự phòng khi runtime chưa nạp (tránh ô nhập không có gợi ý). */
const DEFAULT_SLASH_COMMANDS: Array<{ name: string; description?: string }> = [
  { name: "help", description: "hiện trợ giúp" },
  { name: "model", description: "chọn mô hình" },
  { name: "thinking", description: "đặt cấp độ suy nghĩ" },
  { name: "settings", description: "bảng cài đặt" },
  { name: "theme", description: "đổi chủ đề" },
  { name: "compact", description: "nén ngữ cảnh" },
  { name: "sessions", description: "liệt kê/chuyển phiên" },
  { name: "new", description: "tạo phiên mới" },
  { name: "resume", description: "mở lại phiên cũ" },
  { name: "tree", description: "điều hướng cây phiên" },
  { name: "fork", description: "fork từ tin nhắn" },
  { name: "trust", description: "tin tưởng dự án" },
  { name: "login", description: "đăng nhập" },
  { name: "logout", description: "đăng xuất" },
  { name: "name", description: "đặt tên phiên" },
  { name: "hotkeys", description: "phím tắt" },
  { name: "export", description: "xuất phiên" },
  { name: "import", description: "nhập phiên" },
  { name: "reload", description: "nạp lại tài nguyên" },
  { name: "quit", description: "thoát" },
];

/**
 * Lấy danh sách lệnh slash cho autocomplete.
 * Đọc từ globalThis.__PICRO_SLASH_COMMANDS__ (được set trong main.ts trước khi render).
 * Phải là function để đọc giá trị MỚI NHẤT tại render time, không phải module load time.
 */
function getSlashCommands(): Array<{ name: string; description?: string; argumentHint?: string }> {
  return (
    (globalThis as { __PICRO_SLASH_COMMANDS__?: Array<{ name: string; description?: string; argumentHint?: string }> })
      .__PICRO_SLASH_COMMANDS__ ?? DEFAULT_SLASH_COMMANDS
  );
}

interface AppSearchSectionProps {
  width: number;
  search: SearchState;
  searchableLines: string[];
  searchIndex: number;
  searchCount: number;
  onSearchChange: (query: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

function AppSearchSection(props: AppSearchSectionProps): React.ReactElement {
  const { width, search, searchableLines, searchIndex, searchCount, onSearchChange, onSubmit, onCancel } = props;
  return (
    <Box flexDirection="column" width={width}>
      <AltScreenSearch
        lines={searchableLines.map((line) => stripAnsiCodes(line))}
        query={search.query}
        resultLabel={
          search.query.trim()
            ? `${Math.min(searchIndex + 1, searchCount)}/${searchCount}`
            : "gõ để tìm"
        }
      />
      <SearchBox
        query={search.query}
        onChange={onSearchChange}
        onSubmit={onSubmit}
        onCancel={onCancel}
        width={width}
      />
    </Box>
  );
}

interface AppStaticTranscriptProps {
  staticItems: TranscriptItem[];
  cwd: string;
  layout: "compact" | "full";
  width: number;
  toolsExpanded: boolean;
  hideThinkingBlock: boolean;
  markdownTransformers: readonly import("../../modes/interactive/renderers/markdown-transform.js").MarkdownTransformer[];
}

function AppStaticTranscript(props: AppStaticTranscriptProps): React.ReactElement {
  const { staticItems, cwd, layout, width, toolsExpanded, hideThinkingBlock, markdownTransformers } = props;
  return (
    /**
     * Lịch sử đã hoàn tất: <Static> ghi vào scrollback MỘT LẦN — Ink không
     * bao giờ erase/vẽ lại phần này. BANNER_ITEM (Header) là phần tử đầu,
     * cũng chỉ vẽ một lần. /clear //new: Static tự reset index khi mảng co
     * lại (setIndex(items.length) trong layout effect của Ink) — banner cũ
     * vẫn nằm trong scrollback, không nhân bản.
     */
    <Static items={staticItems}>
      {(item, i) =>
        item === BANNER_ITEM ? (
          <Header key="banner" title="picro" cwd={cwd} expanded={layout === "full"} />
        ) : (
          <TranscriptRow
            key={item.id ?? `static-${i}`}
            item={item}
            width={width}
            toolsExpanded={toolsExpanded}
            hideThinkingBlock={hideThinkingBlock}
            markdownTransformers={markdownTransformers}
          />
        )
      }
    </Static>
  );
}

interface AppLiveTranscriptProps {
  items: TranscriptItem[];
  width: number;
  viewportHeight: number;
  toolsExpanded: boolean;
  hideThinkingBlock: boolean;
  markdownTransformers: readonly import("../../modes/interactive/renderers/markdown-transform.js").MarkdownTransformer[];
}

function AppLiveTranscript(props: AppLiveTranscriptProps): React.ReactElement {
  const { items, width, viewportHeight, toolsExpanded, hideThinkingBlock, markdownTransformers } = props;
  /**
   * Live region: toàn bộ item đang mutable (stream/tool chạy/bash chạy)
   * được đùn thẳng ra terminal, không cắt lát. Terminal tự cuộn
   * scrollback khi nội dung vượt khung nhìn.
   */
  return (
    <SmoothTranscript
      items={items}
      width={width}
      viewportHeight={viewportHeight}
      toolsExpanded={toolsExpanded}
      hideThinkingBlock={hideThinkingBlock}
      markdownTransformers={markdownTransformers}
    />
  );
}

function AppStatusSlot({ indicator }: { indicator: IndicatorState }): React.ReactElement {
  return indicator.kind === "working" ? (
    <StatusIndicator kind="working" message={indicator.message} embedded />
  ) : indicator.kind === "reasoning" ? (
    <StatusIndicator kind="reasoning" message={indicator.message || "Reasoning"} embedded />
  ) : indicator.kind === "compaction" ? (
    <StatusIndicator
      kind="compaction"
      message={indicator.reason === "manual" ? "Đang nén ngữ cảnh… (Esc để hủy)" : "Tự động nén ngữ cảnh…"}
      embedded
    />
  ) : indicator.kind === "retry" ? (
    <StatusIndicator
      kind="retry"
      message={`Thử lại ${indicator.attempt}/${indicator.maxAttempts}…`}
      countdownMs={indicator.delayMs}
      embedded
    />
  ) : (
    <Text>
      {fg("success", "●")} {fg("dim", "Ready")}
    </Text>
  );
}

interface AppFooterSlotProps {
  status: ReturnType<InteractiveControllerLike["getStatus"]>;
  footerData: FooterData;
  cwd: string;
  gitBranch: string | undefined;
  toolsExpanded: boolean;
}

function AppFooterSlot(props: AppFooterSlotProps): React.ReactElement {
  const { status, footerData, cwd, gitBranch, toolsExpanded } = props;
  return (
    <StatusBar
      model={status.model}
      tokens={status.tokens}
      footer={footerData}
      cwd={cwd}
      gitBranch={gitBranch}
      contextPercent={status.contextPercent}
      isProcessing={status.isProcessing}
      thinkingLevel={status.thinkingLevel}
      routedModel={status.routedModel}
      usage={status.usage}
      toolsExpanded={toolsExpanded}
    />
  );
}

interface AppEditorSlotProps {
  app: AppStateBundle;
  width: number;
}

function AppEditorSlot({ app, width }: AppEditorSlotProps): React.ReactElement {
  const controller = app.controller;
  return (
    <MessageInput
      ref={app.editorRef}
      onSubmit={app.handleSubmit}
      onQueue={app.handleQueue}
      onAppAction={app.handleAppAction}
      onToggleExpand={() => controller.toggleToolExpansion?.()}
      disabled={app.status.isProcessing}
      onHeightChange={app.setEditorLines}
      width={width}
      bashMode={app.bashMode}
      searchActive={app.search.active}
      onSearchChange={app.handleSearchChange}
      onSearchSubmit={app.handleSearchSubmit}
      onSearchCancel={app.handleSearchCancel}
      history={controller.getHistory()}
      slashCommands={getSlashCommands()}
      promptTemplates={controller.getPromptTemplates?.() ?? []}
      extensionCommands={controller.getExtensionCommands?.() ?? []}
      skillCommands={controller.getSkillCommands?.() ?? []}
      pathSuggestions={(_base, prefix) =>
        // PathSuggestionSource nhận (baseDir, prefix) — base do
        // MessageInput tính từ getCwd; prefix mới là query cần hỏi.
        controller.getPathSuggestions?.(prefix) ?? Promise.resolve([])
      }
      getCwd={controller.getCwd}
    />
  );
}

export interface AppViewProps {
  app: AppStateBundle;
  width: number;
  viewportHeight: number;
  layout: "compact" | "full";
  overlayNode: React.ReactNode;
}

export function AppView(props: AppViewProps): React.ReactElement {
  const { app, width, viewportHeight, layout, overlayNode } = props;
  return (
    <MouseHandler onMouse={handleMouse}>
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} width={width}>
        {/**
         * Toast nằm TRÊN vùng hội thoại chứ không phải dưới footer: pi-mono đặt
       * lỗi/cảnh báo (showError/showWarning) vào chatContainer nên người dùng
       * thấy chúng ngay trên ô nhập. Để sau footer thì chúng nằm dưới hàng phím
       * tắt và không ai chú ý.
       */}
      <Toast toasts={app.toasts} />
      {app.search.active ? (
        <AppSearchSection width={width} search={app.search} searchableLines={app.searchableLines} searchIndex={app.searchIndex} searchCount={app.searchCount} onSearchChange={app.handleSearchChange} onSubmit={app.handleSearchSubmit} onCancel={app.handleSearchCancel} />
      ) : null}
      <AppStaticTranscript staticItems={app.staticItems} cwd={app.cwd} layout={layout} width={width} toolsExpanded={app.toolsExpanded} hideThinkingBlock={app.hideThinkingBlock} markdownTransformers={app.markdownTransformers} />
      <ChatViewport
        width={width}
        useScrollView={true}
        transcript={<AppLiveTranscript items={app.live} width={width} viewportHeight={viewportHeight} toolsExpanded={app.toolsExpanded} hideThinkingBlock={app.hideThinkingBlock} markdownTransformers={app.markdownTransformers} />}
        pendingMessages={app.queue.steering.length > 0 || app.queue.followUp.length > 0 ? <PendingQueue queue={app.queue} width={width} /> : null}
        editor={
          app.overlay === "none" ? (
            <AppEditorSlot app={app} width={width} />
          ) : (
            <Box flexDirection="column" width={width}>
              {overlayNode ?? <Text>Cửa sổ này chưa khả dụng.</Text>}
            </Box>
          )
        }
        status={<AppStatusSlot indicator={app.indicator} />}
        footer={<AppFooterSlot status={app.status} footerData={app.footerData} cwd={app.cwd} gitBranch={app.gitBranch} toolsExpanded={app.toolsExpanded} />}
      />
      <Modal modal={{ type: "none" }} width={width} />
      </Box>
    </MouseHandler>
  );
}