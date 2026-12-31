/**
 * Event stream for LLM streaming events.
 *
 * Design principle (pi-mono inspired): no unbounded event queue between the
 * stream producer and the agent consumer. Events flow through; the queue is
 * capped so a long-running stream (all day, all week) cannot grow RAM
 * uncontrollably. Terminal events (done/error) are never dropped.
 */


import type { AssistantMessageEvent, AssistantMessage } from './types.js';

/** Thời gian tối đa (ms) đợi sự kiện mới vào hàng đợi trước khi coi như stream bị treo. */
const STREAM_IDLE_TIMEOUT_MS = 60_000;

/** Số sự kiện tối đa giữ trong hàng đợi. Quá ngưỡng, các sự kiện cũ nhất (không phải terminal) bị loại. */
const MAX_QUEUE_SIZE = 500;

export class AssistantMessageEventStream implements AsyncIterable<AssistantMessageEvent> {
  private queue: AssistantMessageEvent[] = [];
  private waiting: ((value: IteratorResult<AssistantMessageEvent>) => void)[] = [];
  private done = false;
  private resolveFinal!: (result: AssistantMessage) => void;
  private readonly resultPromise: Promise<AssistantMessage>;

  constructor() {
    this.resultPromise = new Promise<AssistantMessage>((resolve) => {
      this.resolveFinal = resolve;
    });
  }

  /** Thêm sự kiện vào hàng đợi. Không accumulate vô hạn. */
  push(event: AssistantMessageEvent): void {
    if (this.done) return;

    if (event.type === 'done' || event.type === 'error') {
      this.done = true;
      const result = event.type === 'done' ? event.message : event.error;
      if (result !== undefined) {
        this.resolveFinal(result);
      }
    }

    const waiter = this.waiting.shift();
    if (waiter) {
      waiter({ value: event, done: false });
      return;
    }

    // Drop oldest non-terminal events when queue is full, keeping FIFO for what remains.
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      const dropIdx = this.queue.findIndex((e) => e.type !== 'done' && e.type !== 'error');
      if (dropIdx >= 0) {
        this.queue.splice(dropIdx, 1);
      } else {
        // Queue only has terminal events already; cannot push more after done anyway.
        return;
      }
    }
    this.queue.push(event);
  }

  end(result?: AssistantMessage): void {
    this.done = true;
    if (result !== undefined) {
      this.resolveFinal(result);
    }
    while (this.waiting.length > 0) {
      const waiter = this.waiting.shift();
      if (waiter === undefined) break;
      waiter({ value: undefined as any, done: true });
    }
  }

  result(): Promise<AssistantMessage> {
    return this.resultPromise;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<AssistantMessageEvent> {
    while (true) {
      if (this.queue.length > 0) {
        const item = this.queue.shift();
        if (item === undefined) return;
        yield item;
      } else if (this.done) {
        return;
      } else {
        let result: IteratorResult<AssistantMessageEvent>;
        try {
          result = await Promise.race([
            new Promise<IteratorResult<AssistantMessageEvent>>((resolve) => {
              this.waiting.push(resolve);
            }),
            new Promise<never>((_resolve, reject) => {
              setTimeout(() => {
                reject(new Error('Stream idle timeout: no event from provider'));
              }, STREAM_IDLE_TIMEOUT_MS);
            }),
          ]);
        } catch (err) {
          yield {
            type: 'error',
            reason: 'error',
            error: { errorMessage: String(err), stopReason: 'error' } as AssistantMessage,
          } as AssistantMessageEvent;
          return;
        }
        if (result.done) return;
        yield result.value;
      }
    }
  }
}
