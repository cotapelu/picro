// SPDX-License-Identifier: Apache-2.0
/**
 * Regression test: số dòng ĐO (transcriptLineCount) phải khớp số dòng THỰC TẾ
 * render (Ink output). Nếu đo < thực → sliceTranscript giữ quá nhiều items →
 * frame cao hơn terminal → Ink bị terminal scroll: fragment cũ kẹt trên màn
 * hình, khoảng trống giữa các tin nhắn, stream "biến mất".
 *
 * Lịch sử bug (2026-12-14): OSC133 <Text> markers + <Text>{" "}</Text> spacers
 * chiếm dòng vô hình; revert commit f806f49 đã đưa chúng trở lại. Test này
 * chặn mọi tái phạm — kể cả lệch do markdown (bảng 5 dòng vs plain-wrap 3).
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { Editor } from './Editor.js';
import {
  Transcript,
  transcriptLineCount,
  sliceTranscript,
  type TranscriptItem,
} from './Transcript.js';

const W = 80;

async function frame(instance: { lastFrame: () => string | undefined }): Promise<string> {
  let previous: string | undefined;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const value = instance.lastFrame();
    if (value && value === previous) return value;
    previous = value;
  }
  return instance.lastFrame() ?? '';
}

/** Đo thực tế bằng cách render ĐÚNG một lần rồi đếm dòng. */
async function renderedLineCount(items: TranscriptItem[]): Promise<number> {
  const instance = render(<Transcript items={items} width={W} />);
  const out = await frame(instance);
  return out.split('\n').length;
}

const assistant = (text: string, extra: Partial<TranscriptItem> = {}): TranscriptItem => ({
  id: `a-${text.slice(0, 8)}-${extra.stopReason ?? 'x'}`,
  kind: 'assistant',
  index: 0,
  text,
  ...extra,
});

describe('transcript measurement drift', () => {
  it('mỗi loại item: đo >= thực (không được overflow)', async () => {
    const items: TranscriptItem[] = [
      { id: 'u1', kind: 'user', index: 0, text: 'Xin chào, hãy phân tích repo giúp tôi' },
      assistant(''),
      assistant('Đây là câu trả lời.\nDòng hai.\nDòng ba.'),
      assistant('Có thinking', { thinking: 'Suy nghĩ trước khi trả lời\nthêm dòng' }),
      {
        id: 't1',
        kind: 'tool',
        index: 0,
        text: 'ok',
        toolName: 'read_file',
        toolArgs: {},
        toolResult: { content: [{ type: 'text', text: 'ok' }], isError: false },
      },
      { id: 'b1', kind: 'bash', index: 0, text: '', command: 'ls -la', output: 'total 0', exitCode: 0 },
      { id: 's1', kind: 'system', index: 0, text: '⚠ lỗi mẫu' },
    ];
    for (const item of items) {
      const actual = await renderedLineCount([item]);
      const measured = transcriptLineCount([item], W);
      // measured < actual => frame cao hơn khung nhìn => terminal scroll => bug
      expect(measured, `item ${item.kind} drift=${actual - measured}`).toBeGreaterThanOrEqual(actual);
    }
  });

  it('markdown phong phú (bảng/list/code fence) không lệch số dòng', async () => {
    const cases = [
      'Xin chào\nDòng hai',
      '- mục một\n- mục hai\n- mục ba',
      'Trước\n```js\nconst a = 1;\nconst b = 2;\n```\nSau',
      '| a | b |\n|---|---|\n| 1 | 2 |',
      '# Tiêu đề\n\nĐoạn văn.',
    ];
    for (const text of cases) {
      const item = assistant(text);
      const actual = await renderedLineCount([item]);
      const measured = transcriptLineCount([item], W);
      expect(measured, `markdown "${text.slice(0, 20)}" drift=${actual - measured}`).toBeGreaterThanOrEqual(actual);
    }
  });

  it('ghi chú stopReason (length/aborted/error) được đo', async () => {
    for (const stopReason of ['length', 'aborted', 'error'] as const) {
      const item = assistant('Nội dung partial', { stopReason, errorMessage: 'Model failed: connection reset' });
      const actual = await renderedLineCount([item]);
      const measured = transcriptLineCount([item], W);
      expect(measured, `stopReason ${stopReason} drift=${actual - measured}`).toBeGreaterThanOrEqual(actual);
    }
  });

  it('streaming: mọi bước tăng nội dung đều không lệch', async () => {
    const steps = ['Bắt đầu', 'Bắt đầu stream', 'Bắt đầu stream và thêm chữ', 'Bắt đầu stream và thêm chữ\n- mục một\n- mục hai'];
    for (const text of steps) {
      const item = assistant(text);
      const actual = await renderedLineCount([item]);
      const measured = transcriptLineCount([item], W);
      expect(measured, `stream step "${text.slice(0, 20)}" drift=${actual - measured}`).toBeGreaterThanOrEqual(actual);
    }
  });

  it('không render dòng vô hình nào (OSC133/spacer) trong transcript', async () => {
    const instance = render(
      <Transcript
        items={[
          { id: 'u1', kind: 'user', index: 0, text: 'hello' },
          assistant('world'),
        ]}
        width={W}
      />,
    );
    const out = await frame(instance);
    // OSC133 shell markers không được render thành dòng riêng
    expect(out).not.toContain('\x1b]133;');
    const lineCount = out.split('\n').length;
    const measured = transcriptLineCount(
      [
        { id: 'u1', kind: 'user', index: 0, text: 'hello' },
        assistant('world'),
      ],
      W,
    );
    expect(lineCount).toBeLessThanOrEqual(measured);
  });

  it('sliceTranscript không giữ quá maxLines theo đo (trừ mutable tail)', () => {
    const items: TranscriptItem[] = Array.from({ length: 40 }, (_, i) =>
      assistant(`Đoạn trả lời số ${i}\ndòng hai của đoạn ${i}`, { stopReason: 'stop' }),
    );
    // Item cuối cùng đang stream (không có stopReason) → mutable tail
    items[items.length - 1] = { ...items[items.length - 1]!, stopReason: undefined };

    const viewport = 12;
    const { items: sliced } = sliceTranscript(items, W, viewport, 0);

    // Tìm vị trí bắt đầu của mutable tail (item cuối cùng không có stopReason)
    const tailStart = sliced.findIndex((i) => i.stopReason === undefined);
    const beforeTail = sliced.slice(0, tailStart);
    // Các item trước mutable tail không vượt viewport
    expect(transcriptLineCount(beforeTail, W)).toBeLessThanOrEqual(viewport);
    // Mutable tail luôn được giữ (ít nhất 1 item)
    expect(tailStart).toBeGreaterThanOrEqual(0);
    expect(sliced.length).toBeGreaterThan(tailStart);
  });

  it('sliceTranscript với skipLines không vượt tổng số dòng (trừ mutable tail)', () => {
    const items: TranscriptItem[] = Array.from({ length: 40 }, (_, i) =>
      assistant(`Đoạn ${i}`, { stopReason: 'stop' }),
    );
    const viewport = 10;
    for (const skip of [0, 5, 20]) {
      const { items: sliced } = sliceTranscript(items, W, viewport, skip);
      // Các item giữ được (trừ mutable tail nếu có) không vượt viewport
      const allButLast = sliced.slice(0, -1);
      expect(transcriptLineCount(allButLast, W)).toBeLessThanOrEqual(viewport);
    }
  });
});


describe('editor height wiring', () => {
  it('Editor báo chiều cao thực tế cho onHeightChange', async () => {
    const seen: number[] = [];
    const instance = render(
      <Editor
        value={''}
        onChange={() => {}}
        onSubmit={() => {}}
        width={W}
        onHeightChange={(n) => seen.push(n)}
      />,
    );
    await frame(instance);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[seen.length - 1]).toBeGreaterThanOrEqual(1);
  });

  it('Editor nhiều dòng báo chiều cao lớn hơn 1', async () => {
    const seen: number[] = [];
    const value = 'dòng một\n dòng hai\n dòng ba\n dòng bốn';
    const instance = render(
      <Editor
        value={value}
        onChange={() => {}}
        onSubmit={() => {}}
        width={W}
        onHeightChange={(n) => seen.push(n)}
      />,
    );
    await frame(instance);
    expect(seen[seen.length - 1]).toBeGreaterThan(1);
  });
});
