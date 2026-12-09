// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for clipboard-image.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { detectImageMimeType, extensionForImageMimeType, hasClipboardImage } from './clipboard-image.js';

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