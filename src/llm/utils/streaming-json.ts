// SPDX-License-Identifier: Apache-2.0
/**
 * Incremental, tolerant JSON accumulator for streamed tool-call arguments.
 *
 * Accumulates raw text chunks and exposes a tolerant snapshot of the value
 * parsed so far. Only when finish() is called is the full text parsed once,
 * avoiding repeated JSON.parse() on incomplete chunks that may be split
 * mid-structure (e.g. {"cmd": "ls" + " -l"}).
 */

export interface ParsedJson {
  readonly value: unknown;
  readonly error: string | undefined;
}

export class JsonAccumulator {
  private readonly chunks: string[] = [];
  private totalLength = 0;

  append(delta: string): void {
    this.chunks.push(delta);
    this.totalLength += delta.length;
  }

  get text(): string {
    return this.chunks.join('');
  }

  get length(): number {
    return this.totalLength;
  }

  finish(): ParsedJson {
    const full = this.text;
    if (full.length === 0) {
      return { value: {}, error: undefined };
    }
    try {
      const value = JSON.parse(full);
      return { value, error: undefined };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return { value: {}, error: message };
    }
  }

  reset(): void {
    this.chunks.length = 0;
    this.totalLength = 0;
  }
}

export interface ToolCallArgumentState {
  readonly toolCallId: string;
  readonly name: string;
  readonly accumulator: JsonAccumulator;
  readonly streamIndex: number | undefined;
  readonly finished: boolean;
}

export function createToolCallArgumentState(
  toolCallId: string,
  name: string,
  streamIndex: number | undefined
): ToolCallArgumentState {
  return {
    toolCallId,
    name,
    accumulator: new JsonAccumulator(),
    streamIndex,
    finished: false,
  };
}

export function appendArgumentDelta(
  state: ToolCallArgumentState,
  delta: string
): void {
  if (state.finished) return;
  state.accumulator.append(delta);
}

export function finalizeArgumentState(
  state: ToolCallArgumentState
): ToolCallArgumentState {
  return { ...state, finished: true };
}
