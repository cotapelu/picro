// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for clipboard.ts pure functions (osc52Encode/osc52Decode,
 * writeClipboardTextOSC52/readClipboardTextOSC52).
 *
 * readClipboardText/writeClipboardText shell out to clipboardy / platform
 * commands via dynamic import("clipboardy"), which cannot be reliably mocked
 * in vitest; those paths are covered by manual testing instead.
 */

import { describe, it, expect } from 'vitest';
import {
  osc52Encode,
  osc52Decode,
  writeClipboardTextOSC52,
  readClipboardTextOSC52,
} from './clipboard.js';

const mockStdoutWrite = vi.fn() as any;
const mockStdinOn = vi.fn() as any;
const mockStdinOnce = vi.fn() as any;
const mockStdinRemoveListener = vi.fn() as any;

const originalStdoutWrite = process.stdout.write;
const originalStdinOn = process.stdin.on;
const originalStdinOnce = process.stdin.once;
const originalStdinRemoveListener = process.stdin.removeListener;

beforeEach(() => {
  mockStdoutWrite.mockReset();
  mockStdinOn.mockReset();
  mockStdinOnce.mockReset();
  mockStdinRemoveListener.mockReset();

  process.stdout.write = mockStdoutWrite;
  process.stdin.on = mockStdinOn;
  process.stdin.once = mockStdinOnce;
  process.stdin.removeListener = mockStdinRemoveListener;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.stdout.write = originalStdoutWrite;
  process.stdin.on = originalStdinOn;
  process.stdin.once = originalStdinOnce;
  process.stdin.removeListener = originalStdinRemoveListener;
});

describe('osc52Encode', () => {
  it('encodes plain ASCII text', () => {
    expect(osc52Encode('hello')).toBe(`\x1b]52;;aGVsbG8=\x07`);
  });

  it('encodes UTF-8 text', () => {
    expect(osc52Encode('chào')).toBe(
      `\x1b]52;;${Buffer.from('chào', 'utf8').toString('base64')}\x07`
    );
  });

  it('encodes empty string', () => {
    expect(osc52Encode('')).toBe(`\x1b]52;;\x07`);
  });
});

describe('osc52Decode', () => {
  it('decodes a valid OSC52 response', () => {
    expect(osc52Decode(`\x1b]52;;aGVsbG8=\x07`)).toBe('hello');
  });

  it('decodes OSC52 response terminated by ST (\x1b\\)', () => {
    expect(osc52Decode(`\x1b]52;;aGVsbG8=\x1b\\`)).toBe('hello');
  });

  it('returns undefined for non-OSC52 response', () => {
    expect(osc52Decode('hello world')).toBeUndefined();
    expect(osc52Decode('')).toBeUndefined();
    expect(osc52Decode('\x1b]52;;invalid-base64!\x07')).toBeUndefined();
  });

  it('returns undefined when base64 decode fails', () => {
    expect(osc52Decode(`\x1b]52;;not!base64\x07`)).toBeUndefined();
  });
});

describe('writeClipboardTextOSC52', () => {
  it('writes OSC52 sequence to stdout', () => {
    const result = writeClipboardTextOSC52('hello');
    expect(result).toBe(true);
    expect(mockStdoutWrite).toHaveBeenCalledTimes(1);
    expect(mockStdoutWrite).toHaveBeenCalledWith('\x1b]52;;aGVsbG8=\x07');
  });

  it('returns false when stdout.write throws', () => {
    mockStdoutWrite.mockImplementation(() => {
      throw new Error('write failed');
    });
    const result = writeClipboardTextOSC52('hello');
    expect(result).toBe(false);
  });
});

describe('readClipboardTextOSC52', () => {
  it('sends OSC52 request and resolves with decoded text', async () => {
    mockStdoutWrite.mockReset();
    mockStdinOn.mockImplementation((event: string, handler: (chunk: Buffer | string) => void) => {
      if (event === 'data') {
        setTimeout(() => handler(Buffer.from('\x1b]52;;aGVsbG8=\x07')), 10);
      }
    });
    mockStdinOnce.mockImplementation((event: string, handler: () => void) => {
      if (event === 'end') {
        setTimeout(handler, 50);
      }
    });

    const result = await readClipboardTextOSC52();
    expect(mockStdoutWrite).toHaveBeenCalledWith('\x1b]52;?\x07');
    expect(result).toBe('hello');
  });

  it('returns undefined on timeout', async () => {
    mockStdoutWrite.mockReset();
    mockStdinOn.mockImplementation(() => {});
    mockStdinOnce.mockImplementation(() => {});

    const result = await readClipboardTextOSC52();
    expect(result).toBeUndefined();
    expect(mockStdinRemoveListener).toHaveBeenCalled();
  });
});
