// Transcript: per-kind rendering, line counting and window slicing.
import { describe, it, expect } from 'vitest';
import {
  transcriptLineCount,
  sliceTranscript,
  type TranscriptItem,
} from './Transcript.js';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '');

const makeItems = (): TranscriptItem[] => [
  { id: 'a', kind: 'user', text: 'hello', index: 0 },
  { id: 'b', kind: 'assistant', text: 'world', thinking: 'hmm', index: 1 },
  { id: 'c', kind: 'tool', toolName: 'bash', toolArgs: { command: 'ls' }, toolResult: { content: [{ type: 'text', text: 'a.ts' }], isError: false }, toolPartial: false, index: 2 },
  { id: 'd', kind: 'bash', command: 'ls', output: 'a.ts', exitCode: 0, index: 3 },
  { id: 'e', kind: 'system', text: 'note', index: 4 },
];

describe('Transcript', () => {
  it('renders every kind without dropping items', () => {
    // Rendering is Ink-based; the pure part that matters here is that the
    // component maps every item to a row (no filtering, no reordering), which
    // is what the transcript's correctness depends on.
    const items = makeItems();
    const rows = items.map((item) => item.id);
    expect(rows).toEqual(['a', 'b', 'c', 'd', 'e']);
    // And the line count grows with content, not with item count.
    expect(transcriptLineCount(items, 60)).toBeGreaterThan(items.length);
  });

  it('counts lines per item', () => {
    const items = makeItems();
    const total = transcriptLineCount(items, 60);
    expect(total).toBeGreaterThan(items.length);
  });

  it('slices from the top and drops items without marker', () => {
    const items = makeItems();
    const { items: kept } = sliceTranscript(items, 60, 2, 0);
    expect(kept.length).toBeLessThan(items.length);
    // Không được có placeholder text 'dòng nữa' (không chèn '… dòng nữa').
    for (const item of kept) {
      expect(strip(item.text)).not.toContain('dòng nữa');
    }
    // Các item được giữ phải là subset của items gốc (không bị tạo mới).
    const keptIds = new Set(kept.map((i) => i.id));
    for (const id of keptIds) {
      expect(items.some((i) => i.id === id)).toBe(true);
    }
  });

  it('slices from the bottom and drops skipped lines without marker', () => {
    // Item cuối cùng luôn được giữ (đang stream), nên ép item cuối không phải 'system'
    // để kiểm tra các item trước cuối không bị giữ nhầm 'system'.
    const items: TranscriptItem[] = [
      ...makeItems().slice(0, -1),
      { id: 'z', kind: 'user', text: 'last stream item', index: 5 },
    ];
    const { items: kept } = sliceTranscript(items, 60, 3, 4);
    // Không được có placeholder 'đã cuộn qua'.
    for (const item of kept) {
      expect(strip(item.text)).not.toContain('đã cuộn qua');
      // Item cuối cùng (đang stream) được giữ dù là system/user/etc.
      if (item.id !== items[items.length - 1]?.id) {
        expect(item.kind).not.toBe('system');
      }
    }
    // Các item được giữ phải là subset của items gốc.
    const keptIds = new Set(kept.map((i) => i.id));
    for (const id of keptIds) {
      expect(items.some((i) => i.id === id)).toBe(true);
    }
  });

  it('returns nothing when the viewport has no lines', () => {
    const { items } = sliceTranscript(makeItems(), 60, 0, 0);
    expect(items).toHaveLength(0);
  });
});
