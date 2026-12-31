// useSmoothTranscript - tích lũy delta khi streaming, debounce render để tránh nháy
// Nguyên tắc tham khảo pi-mono:
//   - TuiBase.scheduleRender() + MIN_RENDER_INTERVAL (16ms) → không render quá nhanh
//   - contentChanged flag → chỉ render khi có thay đổi thực sự
//   - Differential diff (firstChanged/lastChanged) → chỉ vẽ phần thay đổi

import { useCallback, useRef, useState, useEffect } from "react";
import type { TranscriptItem } from "../../../modes/interactive/types.js";

// Debounce ms khi streaming: 80ms (~12fps) cân bằng giữa mượt mắt và giảm
// tần suất re-render khi thinking block dài (markdownToLines được cache ở
// MarkdownRenderer, itemLineCount hit cache cho nội dung đã đo rồi).
const STREAM_DEBOUNCE_MS = 80;
// Debounce ms khi không streaming (bình thường): 0ms, phản hồi ngay.
const IDLE_DEBOUNCE_MS = 0;

/**
 * Trả về stable id cho item (dùng cho key React, tránh re-render toàn bộ list).
 */
function stableItemId(item: TranscriptItem, index: number): string {
  return item.id ?? `idx-${index}`;
}

/**
 * So sánh hai transcript items có thay đổi nội dung hay không.
 * Chỉ so sánh các trường ảnh hưởng render, tránh so sánh object phức tạp.
 */
function itemsEqual(a: TranscriptItem, b: TranscriptItem): boolean {
  const simpleFields = [
    "kind", "text", "thinking", "summary", "label", "stopReason",
    "errorMessage", "toolName", "command", "output", "running",
    "exitCode", "cancelled", "toolPartial", "toolExpanded", "excludeFromContext",
  ];
  for (const field of simpleFields) {
    if (a[field as keyof TranscriptItem] !== b[field as keyof TranscriptItem]) return false;
  }
  const ar = JSON.stringify(a.toolResult ?? null);
  const br = JSON.stringify(b.toolResult ?? null);
  return ar === br;
}

/**
 * Phát hiện thay đổi giữa items mới và lastItemsRef, buffer các item mới.
 * Nếu phát hiện reset (danh sách ngắn hơn hoặc id đầu thay đổi), thay thế toàn bộ.
 * Ngược lại, so sánh từng item theo id và buffer những item mới/thay đổi.
 */
function detectItemChanges(
  items: TranscriptItem[],
  lastItemsRef: { current: TranscriptItem[] },
  bufferRef: { current: TranscriptItem[] },
  setTick: React.Dispatch<React.SetStateAction<number>>,
  onItemsChange?: (items: TranscriptItem[]) => void,
  scheduleFlush?: () => void,
): void {
  const prev = lastItemsRef.current;

  // Reset (live region emptied out / session switch / branch change): replace
  // the whole displayed list. MUST assign lastItemsRef directly — flushNow()
  // returns early on an empty buffer, so routing an empty `items` through it
  // would leave STALE rows.
  if (isNeedsReset(items, lastItemsRef)) {
    bufferRef.current = [];
    lastItemsRef.current = [...items];
    setTick((t) => t + 1);
    onItemsChange?.(lastItemsRef.current);
    return;
  }

  const prevById = new Map<string, TranscriptItem>();
  prev.forEach((i, n) => prevById.set(i.id ?? `idx-${n}`, i));

  // Phát hiện MỌI thay đổi, không chỉ dòng cuối. Controller giữ nguyên tham chiếu
  // cho dòng không đổi nên so sánh reference là O(1); chỉ khi reference đổi mới
  // phải so nội dung.
  const changed = collectChangedItems(items, prevById);
  for (const item of changed) {
    bufferRef.current.push(item);
  }
  if (changed.length > 0 && scheduleFlush) {
    scheduleFlush();
  }
}

/** Collect items missing from prev (by reference or by content equality). */
function collectChangedItems(items: TranscriptItem[], prevById: Map<string, TranscriptItem>): TranscriptItem[] {
  const changed: TranscriptItem[] = [];
  for (let n = 0; n < items.length; n++) {
    const item = items[n];
    if (item === undefined) break;
    const id = item.id ?? `idx-${n}`;
    const prevItem = prevById.get(id);
    if (prevItem && prevItem === item) continue;
    if (prevItem && itemsEqual(prevItem, item)) continue;
    changed.push(item);
  }
  return changed;
}

export interface UseSmoothTranscriptOptions {
  /** Danh sách item hiện tại từ controller (full list). */
  items: TranscriptItem[];
  /** Chiều rộng terminal. */
  width: number;
  /** Bật streaming mode (debounce ngắn hơn). */
  streaming?: boolean;
  /** Callback khi có item mới flush. */
  onItemsChange?: (items: TranscriptItem[]) => void;
}

function mergeBufferedItems(
  last: TranscriptItem[],
  buffered: TranscriptItem[],
): TranscriptItem[] {
  // Merge theo id tại MỌI vị trí: update giữa danh sách (tool call xong,
  // thinking lớn dần...) phải thay đúng dòng của nó, không chỉ dòng cuối.
  const merged = [...last];
  const indexById = new Map<string, number>();
  merged.forEach((m, n) => indexById.set(m.id ?? `m-${n}`, n));
  for (const item of buffered) {
    const id = item.id ?? `m-${indexById.size}`;
    const at = indexById.get(id);
    if (at !== undefined) {
      merged[at] = item;
    } else {
      merged.push(item);
      indexById.set(id, merged.length - 1);
    }
  }
  return merged;
}

/**
 * Phát hiện xem danh sách items có bị reset không (danh sách ngắn hơn hoặc id đầu thay đổi).
 */
function isNeedsReset(
  items: TranscriptItem[],
  lastItemsRef: { current: TranscriptItem[] },
): boolean {
  return (
    items.length < lastItemsRef.current.length ||
    (lastItemsRef.current.length > 0 &&
      items.length > 0 &&
      (lastItemsRef.current[0]?.id ?? null) !== (items[0]?.id ?? null))
  );
}

/**
 * Deduplicate items bằng stable id, giữ thứ tự.
 */
function deduplicateItems(current: TranscriptItem[]): TranscriptItem[] {
  const seen = new Set<string>();
  const result: TranscriptItem[] = [];
  for (const item of current) {
    const id = stableItemId(item, result.length);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(item);
  }
  return result;
}

/**
 * Hook quản lý transcript mượt mà:
 * - Nhận items từ controller (có thể thay đổi mỗi token khi streaming)
 * - Tích lũy các item mới vào buffer, chỉ flush sau debounce
 * - Trả về stableItems (đã deduplicate, có stable key) để React.memo hoạt động
 */
function cancelTimer(timerRef: { current: ReturnType<typeof setTimeout> | null }): void {
  if (timerRef.current) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
}

function updateStreamingStatus(
  streaming: boolean,
  isStreamingRef: React.MutableRefObject<boolean>,
  prevStreamingRef: React.MutableRefObject<boolean>,
  flushNow: () => void,
): void {
  isStreamingRef.current = streaming;
  if (prevStreamingRef.current && !streaming) {
    flushNow();
  }
  prevStreamingRef.current = streaming;
}

function setupFlushHandlers(
  timerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>,
  bufferRef: React.MutableRefObject<TranscriptItem[]>,
  lastItemsRef: React.MutableRefObject<TranscriptItem[]>,
  debounceMs: number,
  setTick: React.Dispatch<React.SetStateAction<number>>,
  onItemsChange: ((items: TranscriptItem[]) => void) | undefined,
): { scheduleFlush: () => void; flushNow: () => void } {
  const scheduleFlush = useCallback(() => {
    cancelTimer(timerRef);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      flushNow();
    }, debounceMs);
  }, [debounceMs]);

  const flushNow = useCallback(() => {
    cancelTimer(timerRef);
    const buffered = bufferRef.current;
    if (buffered.length === 0) return;

    const merged = mergeBufferedItems(lastItemsRef.current, buffered);
    bufferRef.current = [];
    lastItemsRef.current = merged;
    setTick((t) => t + 1);
    onItemsChange?.(merged);
  }, [onItemsChange]);

  return { scheduleFlush, flushNow };
}

function setupFlushAndForceRender(
  flushNow: () => void,
  setTick: React.Dispatch<React.SetStateAction<number>>,
): { flush: () => void; forceRender: () => void } {
  const flush = useCallback(() => {
    flushNow();
  }, [flushNow]);

  const forceRender = useCallback(() => {
    setTick((t) => t + 1);
  }, []);

  return { flush, forceRender };
}

function setupRefs(streaming: boolean): {
  bufferRef: React.MutableRefObject<TranscriptItem[]>;
  lastItemsRef: React.MutableRefObject<TranscriptItem[]>;
  timerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  isStreamingRef: React.MutableRefObject<boolean>;
  prevStreamingRef: React.MutableRefObject<boolean>;
} {
  return {
    bufferRef: useRef<TranscriptItem[]>([]),
    lastItemsRef: useRef<TranscriptItem[]>([]),
    timerRef: useRef<ReturnType<typeof setTimeout> | null>(null),
    isStreamingRef: useRef(streaming),
    prevStreamingRef: useRef(streaming),
  };
}

function computeNeedsResetAndStableItems(
  items: TranscriptItem[],
  lastItemsRef: React.MutableRefObject<TranscriptItem[]>,
): { needsReset: boolean; stableItems: TranscriptItem[] } {
  const needsReset = isNeedsReset(items, lastItemsRef);
  const stableItems = computeStableItems(items, lastItemsRef, needsReset);
  return { needsReset, stableItems };
}

export function useSmoothTranscript(options: UseSmoothTranscriptOptions): {
  stableItems: TranscriptItem[];
  isStreaming: boolean;
  flush: () => void;
  forceRender: () => void;
} {
  // width không dùng trong hook (chỉ hook cần items/streaming); giữ trong
  // options cho API gọi tập trung ở SmoothTranscript.
  const { items, streaming = false, onItemsChange } = options;

  const {
    bufferRef,
    lastItemsRef,
    timerRef,
    isStreamingRef,
    prevStreamingRef,
  } = setupRefs(streaming);

  // State để trigger re-render khi flush
  const [, setTick] = useState(0);

  const debounceMs = streaming ? STREAM_DEBOUNCE_MS : IDLE_DEBOUNCE_MS;

  const { scheduleFlush, flushNow } = setupFlushHandlers(
    timerRef,
    bufferRef,
    lastItemsRef,
    debounceMs,
    setTick,
    onItemsChange,
  );

  setupStreamingEffect(streaming, isStreamingRef, prevStreamingRef, flushNow);

  const { flush, forceRender } = setupFlushAndForceRender(flushNow, setTick);

  setupItemChangesEffect(
    items,
    lastItemsRef,
    bufferRef,
    setTick,
    onItemsChange,
    scheduleFlush,
  );

  const { stableItems } = computeNeedsResetAndStableItems(items, lastItemsRef);

  return { stableItems, isStreaming: isStreamingRef.current, flush, forceRender };
}

function setupStreamingEffect(
  streaming: boolean,
  isStreamingRef: React.MutableRefObject<boolean>,
  prevStreamingRef: React.MutableRefObject<boolean>,
  flushNow: () => void,
): void {
  useEffect(() => {
    updateStreamingStatus(streaming, isStreamingRef, prevStreamingRef, flushNow);
  }, [streaming]);
}

function setupItemChangesEffect(
  items: TranscriptItem[],
  lastItemsRef: React.MutableRefObject<TranscriptItem[]>,
  bufferRef: React.MutableRefObject<TranscriptItem[]>,
  setTick: React.Dispatch<React.SetStateAction<number>>,
  onItemsChange: ((items: TranscriptItem[]) => void) | undefined,
  scheduleFlush: () => void,
): void {
  useEffect(() => {
    detectItemChanges(
      items,
      lastItemsRef,
      bufferRef,
      setTick,
      onItemsChange,
      scheduleFlush,
    );
  }, [items, scheduleFlush]);
}

function computeStableItems(
  items: TranscriptItem[],
  lastItemsRef: React.MutableRefObject<TranscriptItem[]>,
  needsReset: boolean,
): TranscriptItem[] {
  const current = needsReset ? items : lastItemsRef.current;
  return deduplicateItems(current);
}

export default useSmoothTranscript;
