// Tests for the cross-platform clipboard helpers.
//
// Two paths are covered: the optional `clipboardy` dependency (preferred when
// installed) and the native OS commands used as fallback. Both `execSync`
// entry points (named export and CJS interop default) share one mock so it does
// not matter which one the module under test resolves.
import { describe, it, expect, vi, afterEach } from 'vitest';

const { execSyncMock, clipboardyState } = vi.hoisted(() => ({
  execSyncMock: vi.fn(),
  clipboardyState: {
    read: undefined as undefined | (() => Promise<string>),
    write: undefined as undefined | ((text: string) => Promise<void>),
  },
}));

vi.mock('node:child_process', () => ({
  execSync: execSyncMock,
  default: { execSync: execSyncMock },
}));

vi.mock('clipboardy', () => ({
  default: {
    read: () => clipboardyState.read?.(),
    write: (text: string) => clipboardyState.write?.(text),
  },
}));

const {
  readClipboardText,
  writeClipboardText,
  osc52Encode,
  osc52Decode,
  writeClipboardTextOSC52,
  readClipboardTextOSC52,
} = await import('./clipboard.js');

afterEach(() => {
  execSyncMock.mockReset();
  clipboardyState.read = undefined;
  clipboardyState.write = undefined;
});

describe('readClipboardText', () => {
  it('uses clipboardy when it can read', async () => {
    clipboardyState.read = async () => 'from clipboardy';
    expect(await readClipboardText()).toBe('from clipboardy');
    expect(execSyncMock).not.toHaveBeenCalled();
  });

  it('falls back to a native command when clipboardy cannot read', async () => {
    clipboardyState.read = async () => {
      throw new Error('no helper');
    };
    execSyncMock.mockReturnValue('from native');
    expect(await readClipboardText()).toBe('from native');
    expect(execSyncMock).toHaveBeenCalled();
  });

  it('returns undefined when every command fails', async () => {
    clipboardyState.read = async () => {
      throw new Error('no helper');
    };
    execSyncMock.mockImplementation(() => {
      throw new Error('command not found');
    });
    expect(await readClipboardText()).toBeUndefined();
  });

  it('returns an empty string when the clipboard is empty', async () => {
    clipboardyState.read = async () => '';
    expect(await readClipboardText()).toBe('');
  });
});

describe('writeClipboardText', () => {
  it('uses clipboardy when it can write', async () => {
    clipboardyState.write = async () => {};
    expect(await writeClipboardText('hello')).toBe(true);
    expect(execSyncMock).not.toHaveBeenCalled();
  });

  it('falls back to a native command when clipboardy fails', async () => {
    clipboardyState.write = async () => {
      throw new Error('no helper');
    };
    execSyncMock.mockReturnValue(Buffer.from(''));
    expect(await writeClipboardText('hello')).toBe(true);
    expect(execSyncMock).toHaveBeenCalled();
  });

  it('reports failure when every command fails', async () => {
    clipboardyState.write = async () => {
      throw new Error('no helper');
    };
    execSyncMock.mockImplementation(() => {
      throw new Error('no clipboard helper');
    });
    expect(await writeClipboardText('hello')).toBe(false);
  });
});

describe('OSC52 clipboard', () => {
  const originalStdoutWrite = process.stdout.write;
  const originalStdinOn = process.stdin.on.bind(process.stdin);
  let stdoutWriteCalls: string[] = [];

  beforeEach(() => {
    stdoutWriteCalls = [];
    process.stdout.write = ((chunk: unknown) => {
      stdoutWriteCalls.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Buffer).toString('utf8'));
      return true;
    }) as any;
  });

  afterEach(() => {
    process.stdout.write = originalStdoutWrite;
    process.stdin.on = originalStdinOn;
    vi.useRealTimers();
  });

  it('osc52Encode produces correct escape sequence', () => {
    expect(osc52Encode('hello')).toBe('\x1b]52;;aGVsbG8=\x07');
  });

  it('osc52Encode handles empty string', () => {
    expect(osc52Encode('')).toBe('\x1b]52;;\x07');
  });

  it('osc52Decode decodes BEL-terminated response', () => {
    expect(osc52Decode('\x1b]52;;aGVsbG8=\x07')).toBe('hello');
  });

  it('osc52Decode decodes ST-terminated response', () => {
    expect(osc52Decode('\x1b]52;;aGVsbG8=\x1b\\')).toBe('hello');
  });

  it('osc52Decode returns undefined for invalid input', () => {
    expect(osc52Decode('not osc52')).toBeUndefined();
    expect(osc52Decode('')).toBeUndefined();
    expect(osc52Decode('\x1b]52;;invalid-base64!\x07')).toBeUndefined();
  });

  it('osc52Decode round-trips unicode text', () => {
    const text = '你好世界 🚀';
    expect(osc52Decode(osc52Encode(text))).toBe(text);
  });

  it('writeClipboardTextOSC52 writes to stdout', () => {
    const result = writeClipboardTextOSC52('hello');
    expect(result).toBe(true);
    expect(stdoutWriteCalls).toContain('\x1b]52;;aGVsbG8=\x07');
  });

  it('writeClipboardTextOSC52 returns false on stdout error', () => {
    process.stdout.write = (() => {
      throw new Error('no stdout');
    }) as any;
    expect(writeClipboardTextOSC52('hello')).toBe(false);
  });

  it('readClipboardTextOSC52 sends read request and decodes response', async () => {
    const stdinOn = process.stdin.on;
    let dataListener: ((chunk: any) => void) | undefined;
    let endListener: (() => void) | undefined;
    process.stdin.on = ((event: string, listener: any) => {
      if (event === 'data') dataListener = listener;
      if (event === 'end') endListener = listener;
      return process.stdin;
    }) as any;

    try {
      const promise = readClipboardTextOSC52();

      // Verify read request was sent
      expect(stdoutWriteCalls).toContain('\x1b]52;?\x07');

      // Simulate terminal response
      dataListener!('\x1b]52;;aGVsbG8=\x07');
      endListener!();

      const result = await promise;
      expect(result).toBe('hello');
    } finally {
      process.stdin.on = stdinOn;
    }
  });

  it('readClipboardTextOSC52 returns undefined on timeout', async () => {
    vi.useFakeTimers();
    process.stdin.on = (() => process.stdin) as any;

    try {
      const promise = readClipboardTextOSC52();
      vi.advanceTimersByTime(2001);
      const result = await promise;
      expect(result).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
