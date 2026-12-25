// Tests for PlatformAdapter — specifically nodePlatform.copyToClipboard
// with OSC52 fallback.
import { describe, it, expect, vi, afterEach } from 'vitest';

const clipboardMocks = vi.hoisted(() => ({
  writeClipboardText: vi.fn(),
  writeClipboardTextOSC52: vi.fn(),
}));

vi.mock('../../../utils/clipboard.js', () => ({
  writeClipboardText: async (text: string) => clipboardMocks.writeClipboardText(text),
  writeClipboardTextOSC52: async (text: string) => clipboardMocks.writeClipboardTextOSC52(text),
}));

import { nodePlatform } from './platform.js';

afterEach(() => {
  vi.resetAllMocks();
});

describe('PlatformAdapter.copyToClipboard', () => {
  it('returns true when writeClipboardText succeeds', async () => {
    clipboardMocks.writeClipboardText.mockResolvedValue(true);
    clipboardMocks.writeClipboardTextOSC52.mockResolvedValue(false);

    const result = await nodePlatform.copyToClipboard('hello');
    expect(result).toBe(true);
    expect(clipboardMocks.writeClipboardText).toHaveBeenCalledWith('hello');
    expect(clipboardMocks.writeClipboardTextOSC52).not.toHaveBeenCalled();
  });

  it('falls back to OSC52 when writeClipboardText fails', async () => {
    clipboardMocks.writeClipboardText.mockResolvedValue(false);
    clipboardMocks.writeClipboardTextOSC52.mockResolvedValue(true);

    const result = await nodePlatform.copyToClipboard('hello');
    expect(result).toBe(true);
    expect(clipboardMocks.writeClipboardText).toHaveBeenCalledWith('hello');
    expect(clipboardMocks.writeClipboardTextOSC52).toHaveBeenCalledWith('hello');
  });

  it('returns false when both fail', async () => {
    clipboardMocks.writeClipboardText.mockResolvedValue(false);
    clipboardMocks.writeClipboardTextOSC52.mockResolvedValue(false);

    const result = await nodePlatform.copyToClipboard('hello');
    expect(result).toBe(false);
    expect(clipboardMocks.writeClipboardTextOSC52).toHaveBeenCalledWith('hello');
  });

  it('returns false when OSC52 returns false', async () => {
    clipboardMocks.writeClipboardText.mockResolvedValue(false);
    clipboardMocks.writeClipboardTextOSC52.mockResolvedValue(false);

    const result = await nodePlatform.copyToClipboard('hello');
    expect(result).toBe(false);
    expect(clipboardMocks.writeClipboardTextOSC52).toHaveBeenCalledWith('hello');
  });
});
