// useSmoothTranscript - tích lũy delta khi streaming, debounce render để tránh nháy
// Nguyên tắc tham khảo pi-mono:
//   - TuiBase.scheduleRender() + MIN_RENDER_INTERVAL (16ms) → không render quá nhanh
//   - contentChanged flag → chỉ render khi có thay đổi thực sự
//   - Differential diff (firstChanged/lastChanged) → chỉ vẽ phần thay đổi

import { useCallback, useRef, useState, useEffect, useMemo } from "react";
import type { TranscriptItem } from "../../../modes/interactive/types.js";

// Debounce ms khi streaming: 50ms = ~20fps, đủ mượt mắt mà không làm chậm phản hồi.
const STREAM_DEBOUNCE_MS = 50;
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
  if (a.kind !== b.kind) return false;
  if (a.text !== b.text) return false;
  if (a.thinking !== b.thinking) return false;
  if (a.summary !== b.summary) return false;
  if (a.label !== b.label) return false;
  if (a.stopReason !== b.stopReason) return false;
  if (a.errorMessage !== b.errorMessage) return false;
  if (a.toolName !== b.toolName) return false;
  if (a.command !== b.command) return false;
  if (a.output !== b.output) return false;
  if (a.running !== b.running) return false;
  if (a.exitCode !== b.exitCode) return false;
  if (a.cancelled !== b.cancelled) return false;
  if (a.toolPartial !== b.toolPartial) return false;
  if (a.toolExpanded !== b.toolExpanded) return false;
  if (a.excludeFromContext !== b.excludeFromContext) return false;
  // toolResult so sánh shallow bằng JSON (ít thay đổi, chỉ khi tool xong)
  const ar = JSON.stringify(a.toolResult ?? null);
  const br = JSON.stringify(b.toolResult ?? null);
  if (ar !== br) return false;
  return true;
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

/**
 * Hook quản lý transcript mượt mà:
 * - Nhận items từ controller (có thể thay đổi mỗi token khi streaming)
 * - Tích lũy các item mới vào buffer, chỉ flush sau debounce
 * - Trả về stableItems (đã deduplicate, có stable key) để React.memo hoạt động
 */
export function useSmoothTranscript(options: UseSmoothTranscriptOptions): {
  stableItems: TranscriptItem[];
  isStreaming: boolean;
  flush: () => void;
  forceRender: () => void;
} {
  // width không dùng trong hook (chỉ hook cần items/streaming); giữ trong
  // options cho API gọi tập trung ở SmoothTranscript.
  const { items, streaming = false, onItemsChange } = options;

  // Buffer các item đang chờ flush (chưa hiển thị)
  const bufferRef = useRef<TranscriptItem[]>([]);
  // Last flushed items (đã hiển thị trên màn hình)
  const lastItemsRef = useRef<TranscriptItem[]>([]);
  // Timer debounce
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Cờ đang streaming
  const isStreamingRef = useRef(streaming);
  // Phát hiện streaming start/stop
  const prevStreamingRef = useRef(streaming);

  // State để trigger re-render khi flush
  const [tick, setTick] = useState(0);

  const debounceMs = streaming ? STREAM_DEBOUNCE_MS : IDLE_DEBOUNCE_MS;

  // Cập nhật cờ streaming khi thay đổi
  useEffect(() => {
    isStreamingRef.current = streaming;
    // Nếu streaming vừa dừng → flush ngay để hiển thị nội dung cuối cùng
    if (prevStreamingRef.current && !streaming) {
      flushNow();
    }
    prevStreamingRef.current = streaming;
  }, [streaming]);

  const scheduleFlush = useCallback(() => {
    if (timerRef.current) return; // Đã có flush sắp tới
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      flushNow();
    }, debounceMs);
  }, [debounceMs]);

  const flushNow = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const buffered = bufferRef.current;
    if (buffered.length === 0) return;

    const last = lastItemsRef.current;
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

    bufferRef.current = [];
    lastItemsRef.current = merged;
    setTick((t) => t + 1);
    onItemsChange?.(merged);
  }, [onItemsChange]);

  const flush = useCallback(() => {
    flushNow();
  }, [flushNow]);

  const forceRender = useCallback(() => {
    setTick((t) => t + 1);
  }, []);

  // Khi items từ controller thay đổi, buffer các item mới
  useEffect(() => {
    const prev = lastItemsRef.current;

    // Reset (live region emptied out / session switch / branch change): replace
    // the whole displayed list. MUST assign lastItemsRef directly — flushNow()
    // returns early on an empty buffer, so routing an empty `items` through it
    // would leave STALE rows (e.g. a tool stuck at "○ running" in the live
    // region forever, duplicating the committed ✓ version in scrollback).
    const isReset =
      items.length < prev.length ||
      (prev.length > 0 && items.length > 0 && (prev[0]?.id ?? null) !== (items[0]?.id ?? null));
    if (isReset) {
      bufferRef.current = [];
      lastItemsRef.current = [...items];
      setTick((t) => t + 1);
      onItemsChange?.(lastItemsRef.current);
      return;
    }

    const prevById = new Map<string, TranscriptItem>();
    prev.forEach((i, n) => prevById.set(i.id ?? `idx-${n}`, i));

    // Phát hiện MỌI thay đổi, không chỉ dòng cuối: controller giữ nguyên
    // tham chiếu cho dòng không đổi nên so sánh reference là O(1); chỉ khi
    // reference đổi mới phải so nội dung. Bản cũ chỉ bắt update dòng cuối
    // → tool call ở giữa danh sách không bao giờ cập nhật trạng thái xong.
    let hasNew = false;
    for (let n = 0; n < items.length; n++) {
      const item = items[n]!;
      const id = item.id ?? `idx-${n}`;
      const prevItem = prevById.get(id);
      if (!prevItem) {
        bufferRef.current.push(item);
        hasNew = true;
      } else if (prevItem !== item && !itemsEqual(prevItem, item)) {
        bufferRef.current.push(item);
        hasNew = true;
      }
    }

    if (hasNew) {
      scheduleFlush();
    }
  }, [items, scheduleFlush]);

  /**
   * Reset được phát hiện ĐỒNG BỘ trong render phase (không chờ passive effect):
   * effect chạy SAU commit, nên ở commit ghi bản ✓ vào scrollback, live region
   * vẫn render danh sách CŨ → 1 frame hiện cả "○ đang chạy" (stale) lẫn "✓ xong"
   * (committed) cùng lúc — nháy trùng 1 frame. Trả về `items` thẳng khi reset
   * thì frame đó luôn đúng; effect phía trên chỉ đồng bộ ref cho các frame sau.
   */
  const needsReset =
    items.length < lastItemsRef.current.length ||
    (lastItemsRef.current.length > 0 &&
      items.length > 0 &&
      (lastItemsRef.current[0]?.id ?? null) !== (items[0]?.id ?? null));

  // Trả về stableItems: deduplicate bằng stable id, giữ thứ tự
  const stableItems = useMemo(() => {
    const current = needsReset ? items : lastItemsRef.current;
    const seen = new Set<string>();
    const result: TranscriptItem[] = [];
    for (const item of current) {
      const id = stableItemId(item, result.length);
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(item);
    }
    return result;
  }, [tick, needsReset, items]); // phụ thuộc tick để re-compute khi flush

  return { stableItems, isStreaming: isStreamingRef.current, flush, forceRender };
}

export default useSmoothTranscript;
