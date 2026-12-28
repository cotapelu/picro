// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for clipboard-image.ts
 *
 * readClipboardImage() shells out to osascript / powershell / wl-paste / xclip
 * and reads the produced file back from a temp dir. Those are mocked the same
 * way clipboard.test.ts mocks child_process so every platform branch can be
 * driven deterministically.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { detectImageMimeType, extensionForImageMimeType, hasClipboardImage, readClipboardImage } from './clipboard-image.js';

const mocks = vi.hoisted(() => ({
  platform: 'linux' as string,
  spawnSync: vi.fn(),
  files: new Map<string, Buffer>(),
  removed: [] as string[],
  mkdtempPrefixes: [] as string[],
  tmpDir: '/fake-tmp-dir',
}));

/** Make a temp file "exist" with the given bytes. */
function stageFile(path: string, data: string | Buffer): void {
  mocks.files.set(path, Buffer.from(data as any));
}

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  const patched = { ...actual, platform: () => mocks.platform };
  return { ...patched, default: patched };
});

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  const patched = { ...actual, platform: () => mocks.platform };
  return { ...patched, default: patched };
});

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const patched = { ...actual, spawnSync: mocks.spawnSync };
  return { ...patched, default: patched };
});

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const patched = { ...actual, spawnSync: mocks.spawnSync };
  return { ...patched, default: patched };
});

async function fsPatched(importOriginal: () => Promise<typeof import('node:fs')>) {
  const actual = await importOriginal();
  const patched = {
    ...actual,
    mkdtempSync: (prefix: string) => { mocks.mkdtempPrefixes.push(prefix); return mocks.tmpDir; },
    writeFileSync: (path: string, data: any) => { mocks.files.set(path, Buffer.from(data)); },
    readFileSync: (path: string) => {
      const file = mocks.files.get(path);
      if (!file) {
        const err: any = new Error(`ENOENT: no such file, open '${path}'`);
        err.code = 'ENOENT';
        throw err;
      }
      return file;
    },
    rmSync: (path: string) => { mocks.removed.push(path); },
  };
  return { ...patched, default: patched };
}

vi.mock('node:fs', fsPatched);
vi.mock('fs', fsPatched);

/** The temp dir the implementation creates for one call. */
const TMP = mocks.tmpDir;
const CLIPBOARD_FILE = `${TMP}/clipboard`;

beforeEach(() => {
  mocks.platform = 'linux';
  mocks.spawnSync.mockReset();
  mocks.files.clear();
  mocks.removed = [];
  mocks.mkdtempPrefixes = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('detectImageMimeType', () => {
  it('should detect PNG from magic bytes', () => {
    // PNG needs at least 12 bytes (function checks length < 12 first)
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
    const result = detectImageMimeType(pngHeader);
    expect(result).toBe('image/png');
  });

  it('should detect JPEG from magic bytes', () => {
    // JPEG needs at least 12 bytes (function checks length < 12 first)
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const result = detectImageMimeType(jpegHeader);
    expect(result).toBe('image/jpeg');
  });

  it('should detect GIF from magic bytes', () => {
    // GIF needs at least 12 bytes (function checks length < 12 first)
    const gif87a = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const gif89a = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    expect(detectImageMimeType(gif87a)).toBe('image/gif');
    expect(detectImageMimeType(gif89a)).toBe('image/gif');
  });

  it('should detect WebP from magic bytes', () => {
    const webpHeader = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const result = detectImageMimeType(webpHeader);
    expect(result).toBe('image/webp');
  });

  it('should detect BMP from magic bytes', () => {
    // BMP needs at least 12 bytes (function checks length < 12 first)
    const bmpHeader = Buffer.from([0x42, 0x4d, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const result = detectImageMimeType(bmpHeader);
    expect(result).toBe('image/bmp');
  });

  it('should return application/octet-stream for unknown formats', () => {
    const unknown = Buffer.from([0x00, 0x01, 0x02, 0x03]);
    const result = detectImageMimeType(unknown);
    expect(result).toBe('application/octet-stream');
  });

  it('should return application/octet-stream for too short buffer', () => {
    const short = Buffer.from([0xff]);
    const result = detectImageMimeType(short);
    expect(result).toBe('application/octet-stream');
  });

  it('should handle empty buffer', () => {
    const empty = Buffer.from([]);
    const result = detectImageMimeType(empty);
    expect(result).toBe('application/octet-stream');
  });
});

describe('extensionForImageMimeType', () => {
  it('should return png for image/png', () => {
    expect(extensionForImageMimeType('image/png')).toBe('png');
  });

  it('should return jpg for image/jpeg', () => {
    expect(extensionForImageMimeType('image/jpeg')).toBe('jpg');
  });

  it('should return gif for image/gif', () => {
    expect(extensionForImageMimeType('image/gif')).toBe('gif');
  });

  it('should return webp for image/webp', () => {
    expect(extensionForImageMimeType('image/webp')).toBe('webp');
  });

  it('should return bmp for image/bmp', () => {
    expect(extensionForImageMimeType('image/bmp')).toBe('bmp');
  });

  it('should return bin for unknown mime type', () => {
    expect(extensionForImageMimeType('image/unknown')).toBe('bin');
    expect(extensionForImageMimeType('application/octet-stream')).toBe('bin');
  });
});

describe('hasClipboardImage', () => {
  it('should return false (synchronous check not implemented)', () => {
    expect(hasClipboardImage()).toBe(false);
  });
});

describe('readClipboardImage', () => {
  /** Build a spawnSync result for the "buffer" encoding used on Linux. */
  function bufferResult(status: number, data: string | null): { status: number; stdout: Buffer | null } {
    return { status, stdout: data === null ? null : Buffer.from(data, 'binary') };
  }

  describe('linux (wl-paste / xclip)', () => {
    beforeEach(() => {
      mocks.platform = 'linux';
    });

    it('returns undefined when every clipboard command fails', async () => {
      mocks.spawnSync.mockImplementation(() => bufferResult(1, null));
      const result = await readClipboardImage();
      expect(result).toBeUndefined();
      expect(mocks.removed).toEqual([TMP]);
    });

    it('tries wl-paste then xclip for PNG, then both for JPEG', async () => {
      mocks.spawnSync.mockImplementation(() => bufferResult(1, null));
      await readClipboardImage();
      const commands = mocks.spawnSync.mock.calls.map(c => `${c[0]} ${(c[1] as string[]).join(' ')}`);
      expect(commands).toEqual([
        'wl-paste -t image/png',
        'xclip -selection clipboard -t image/png -o',
        'wl-paste -t image/jpeg',
        'xclip -selection clipboard -t image/jpeg -o',
      ]);
    });

    it('returns the PNG written by wl-paste', async () => {
      mocks.spawnSync.mockImplementation((cmd: string) =>
        cmd === 'wl-paste' ? bufferResult(0, 'png-bytes') : bufferResult(1, null));
      const result = await readClipboardImage();
      expect(result).toEqual({
        data: Buffer.from('png-bytes', 'binary').toString('base64'),
        mimeType: 'image/png',
        extension: 'png',
      });
      expect(mocks.files.get(`${CLIPBOARD_FILE}.png`)?.toString('binary')).toBe('png-bytes');
    });

    it('falls back to xclip when wl-paste fails', async () => {
      mocks.spawnSync.mockImplementation((cmd: string) =>
        cmd === 'xclip' ? bufferResult(0, 'xclip-png') : bufferResult(1, null));
      const result = await readClipboardImage();
      expect(result?.mimeType).toBe('image/png');
      expect(result?.extension).toBe('png');
      expect(Buffer.from(result!.data, 'base64').toString('binary')).toBe('xclip-png');
    });

    it('skips a command that succeeds but produces no output', async () => {
      mocks.spawnSync.mockImplementation((cmd: string) => {
        if (cmd === 'wl-paste') return bufferResult(0, null); // empty stdout
        return bufferResult(0, null);
      });
      const result = await readClipboardImage();
      expect(result).toBeUndefined();
    });

    it('returns a JPEG from wl-paste when the PNG attempts fail', async () => {
      mocks.spawnSync.mockImplementation((cmd: string, args: string[]) => {
        const target = args[1];
        if (target === 'image/jpeg' && cmd === 'wl-paste') return bufferResult(0, 'jpeg-bytes');
        return bufferResult(1, null);
      });
      const result = await readClipboardImage();
      expect(result).toEqual({
        data: Buffer.from('jpeg-bytes', 'binary').toString('base64'),
        mimeType: 'image/jpeg',
        extension: 'jpeg',
      });
      expect(mocks.files.get(`${CLIPBOARD_FILE}.jpg`)?.toString('binary')).toBe('jpeg-bytes');
    });

    it('returns a JPEG from xclip when everything else fails', async () => {
      mocks.spawnSync.mockImplementation((cmd: string, args: string[]) => {
        if (cmd === 'xclip' && args.includes('image/jpeg')) return bufferResult(0, 'xclip-jpeg');
        return bufferResult(1, null);
      });
      const result = await readClipboardImage();
      expect(result?.mimeType).toBe('image/jpeg');
      expect(result?.extension).toBe('jpeg');
      expect(Buffer.from(result!.data, 'base64').toString('binary')).toBe('xclip-jpeg');
    });

    it('ignores a non-zero exit status even when stdout has data', async () => {
      mocks.spawnSync.mockImplementation(() => bufferResult(3, 'ignored'));
      const result = await readClipboardImage();
      expect(result).toBeUndefined();
      expect(mocks.files.size).toBe(0);
    });
  });

  describe('darwin (osascript)', () => {
    beforeEach(() => {
      mocks.platform = 'darwin';
    });

    it('returns the PNG decoded by osascript', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'png' });
      stageFile(`${CLIPBOARD_FILE}.png`, 'darwin-png');
      const result = await readClipboardImage();
      expect(mocks.spawnSync).toHaveBeenCalledWith('osascript', ['-e', expect.any(String)], { encoding: 'utf-8' });
      expect(result).toEqual({
        data: Buffer.from('darwin-png').toString('base64'),
        mimeType: 'image/png',
        extension: 'png',
      });
    });

    it('returns a JPEG with the jpeg extension when osascript reports jpg', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'jpg' });
      stageFile(`${CLIPBOARD_FILE}.jpeg`, 'darwin-jpeg');
      const result = await readClipboardImage();
      expect(result).toEqual({
        data: Buffer.from('darwin-jpeg').toString('base64'),
        mimeType: 'image/jpeg',
        extension: 'jpeg',
      });
    });

    it('trims whitespace around the reported type', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: ' png\n' });
      stageFile(`${CLIPBOARD_FILE}.png`, 'trimmed');
      const result = await readClipboardImage();
      expect(result?.extension).toBe('png');
    });

    it('returns undefined when osascript reports no image', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'none' });
      expect(await readClipboardImage()).toBeUndefined();
    });

    it('returns undefined when osascript reports an unknown type', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'tiff' });
      expect(await readClipboardImage()).toBeUndefined();
    });

    it('returns undefined when osascript produced no output', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: '' });
      expect(await readClipboardImage()).toBeUndefined();
    });

    it('returns undefined when the decoded file is missing', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'png' });
      // no file staged -> readFileSync throws inside the try/catch
      expect(await readClipboardImage()).toBeUndefined();
    });

    it('F-20: AppleScript writes the file directly — no `do shell script`', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'none' });
      await readClipboardImage();
      const script = mocks.spawnSync.mock.calls[0][1][1] as string;
      expect(script).not.toContain('do shell script');
      expect(script).toContain('open for access');
    });
  });

  describe('win32 (powershell)', () => {
    beforeEach(() => {
      mocks.platform = 'win32';
    });

    it('returns a PNG reported by PowerShell', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'PNG' });
      stageFile(`${CLIPBOARD_FILE}.png`, 'win-png');
      const result = await readClipboardImage();
      // F-20: temp path đi qua env var PICLIP_TEMP_FILE, không nội suy vào script.
      expect(mocks.spawnSync).toHaveBeenCalledWith('powershell', ['-NoProfile', '-Command', expect.any(String)], {
        encoding: 'utf-8',
        env: expect.objectContaining({ PICLIP_TEMP_FILE: CLIPBOARD_FILE }),
      });
      expect(result).toEqual({
        data: Buffer.from('win-png').toString('base64'),
        mimeType: 'image/png',
        extension: 'png',
      });
    });

    it('lowercases the PowerShell output and maps jpg to image/jpeg', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: ' JPG ' });
      stageFile(`${CLIPBOARD_FILE}.jpg`, 'win-jpg');
      const result = await readClipboardImage();
      expect(result).toEqual({
        data: Buffer.from('win-jpg').toString('base64'),
        mimeType: 'image/jpeg',
        extension: 'jpg',
      });
    });

    it('maps a jpeg output to image/jpeg with the jpeg extension', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'jpeg' });
      stageFile(`${CLIPBOARD_FILE}.jpeg`, 'win-jpeg');
      const result = await readClipboardImage();
      expect(result?.mimeType).toBe('image/jpeg');
      expect(result?.extension).toBe('jpeg');
    });

    it('passes an arbitrary extension through to the mime type', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'gif' });
      stageFile(`${CLIPBOARD_FILE}.gif`, 'win-gif');
      const result = await readClipboardImage();
      expect(result).toEqual({
        data: Buffer.from('win-gif').toString('base64'),
        mimeType: 'image/gif',
        extension: 'gif',
      });
    });

    it('returns undefined when PowerShell reports nothing', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: '' });
      expect(await readClipboardImage()).toBeUndefined();
    });

    it('returns undefined when the copied file is missing', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'png' });
      expect(await readClipboardImage()).toBeUndefined();
    });

    it('F-20: PowerShell script uses env var for temp path and validates $ext', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: '' });
      await readClipboardImage();
      const script = mocks.spawnSync.mock.calls[0][1][2] as string;
      expect(script).toContain('$env:PICLIP_TEMP_FILE');
      expect(script).toContain("'^[A-Za-z0-9]{1,10}$'");
      expect(script).toContain('-LiteralPath');
      // không còn nội suy đường dẫn temp vào text script
      expect(script).not.toContain(TMP);
    });

    it('F-20: rejects a malicious extension reported by PowerShell', async () => {
      mocks.spawnSync.mockReturnValue({ status: 0, stdout: '../../evil' });
      // Stage đúng đường dẫn mà code SẼ đọc nếu validation lọt qua
      // (`${CLIPBOARD_FILE}.${'../../evil'}`) — nếu result khác undefined
      // nghĩa là path traversal đã thoát regex.
      stageFile(`${CLIPBOARD_FILE}.../evil`, 'x');
      const result = await readClipboardImage();
      expect(result).toBeUndefined();
    });
  });

  it('always removes the temp dir it created', async () => {
    mocks.platform = 'darwin';
    mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'png' });
    await readClipboardImage();
    expect(mocks.removed).toEqual([TMP]);

    mocks.removed = [];
    mocks.spawnSync.mockReturnValue({ status: 1, stdout: '' });
    await readClipboardImage();
    expect(mocks.removed).toEqual([TMP]);
  });

  it('creates a scratch dir under the OS temp directory', async () => {
    mocks.platform = 'darwin';
    mocks.spawnSync.mockReturnValue({ status: 0, stdout: 'none' });
    await readClipboardImage();
    expect(mocks.mkdtempPrefixes).toEqual([expect.stringContaining('pi-clipboard-')]);
    expect(mocks.spawnSync).toHaveBeenCalledTimes(1);
  });
});