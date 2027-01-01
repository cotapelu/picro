/*
 * Remaining numeric literals are data (color tables, key codes, binary
 * signatures) -- not magic numbers.
 */
/* eslint-disable no-magic-numbers */
// SPDX-License-Identifier: Apache-2.0

/**
 * Process @file CLI arguments into text content and image attachments.
 * Simple implementation: reads files, detects images via magic numbers,
 * returns concatenated text (with file tags) and base64 image data.
 *
 * Throws errors on failure; callers should handle/report and exit appropriately.
 */
 




import { readFile, stat } from "node:fs/promises";
import type { ImageContent } from "../llm/index.js";
import { resolveReadPath } from "../tools/path-utils.js";
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

export interface ProcessedFiles {
  text: string;
  images: ImageContent[];
}

export interface ProcessFileOptions {
  /** Whether to auto-resize images (currently a no-op, may be implemented later) */
  autoResizeImages?: boolean;
}

/** Magic number signatures for common image formats.
 *  WebP is NOT matched by its bare "RIFF" prefix here: every RIFF container
 *  (WAV audio, AVI video, ...) shares those four bytes, so a .wav file was
 *  reported as an image and shipped to the model as one. WebP is identified by
 *  the explicit "WEBP" check at offset 8 in detectByMagic(). */
const IMAGE_SIGNATURES: Array<{ mime: string; signature: number[]; minLength: number }> = [
  { mime: "image/jpeg", signature: [0xff, 0xd8, 0xff], minLength: 3 },
  { mime: "image/png", signature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], minLength: 8 },
  { mime: "image/gif", signature: [0x47, 0x49, 0x46, 0x38, 0x37, 0x61], minLength: 6 }, // GIF87a
  { mime: "image/gif", signature: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], minLength: 6 }, // GIF89a
];

const IMAGE_EXTENSIONS: Map<string, string> = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
]);

/** Detect image mime type from file extension (fallback) */
function detectByExtension(filePath: string): string | null {
  const ext = filePath.toLowerCase().slice(filePath.lastIndexOf("."));
  return IMAGE_EXTENSIONS.get(ext) || null;
}

/** Kiểm tra xem dữ liệu có khớp với một signature ảnh nào không. */
function matchImageSignature(data: Buffer, img: { mime: string; signature: number[]; minLength: number }): boolean {
  if (data.length < img.minLength) return false;
  for (let i = 0; i < img.signature.length; i++) {
    if (data[i] !== img.signature[i]) return false;
  }
  return true;
}

/** Kiểm tra xem dữ liệu có phải WebP không ("WEBP" tại offset 8). */
function isWebP(data: Buffer): boolean {
  return data.length >= 12 &&
    data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
    data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50;
}

/** Detect image mime type by reading file magic numbers */
async function detectByMagic(filePath: string): Promise<string | null> {
  try {
    const data = await readFile(filePath);
    for (const img of IMAGE_SIGNATURES) {
      if (matchImageSignature(data, img)) return img.mime;
    }
    if (isWebP(data)) return "image/webp";
  } catch {
    // ignore read errors
  }
  return null;
}

/** Xử lý file ảnh: đọc, encode base64, trả về ImageContent. */
async function processImageFile(
  absolutePath: string,
  mimeType: string,
  options: ProcessFileOptions
): Promise<{ textPart: string; image: ImageContent }> {
  const content = await readFile(absolutePath);
  const base64 = content.toString("base64");

  if (options.autoResizeImages !== false && base64.length > 5 * 1024 * 1024) {
    logger.warn(`Warning: Image ${absolutePath} is ${(base64.length/1024/1024).toFixed(1)}MB, may exceed model limits.`);
  }

  const image: ImageContent = {
    type: "image",
    mimeType,
    data: base64,
  };

  return {
    textPart: `<file name="${absolutePath}"></file>\n`,
    image,
  };
}

/** Xử lý file văn bản: đọc utf-8, trả về textPart. */
async function processTextFile(absolutePath: string): Promise<{ textPart: string }> {
  const content = await readFile(absolutePath, "utf-8");
  return {
    textPart: `<file name="${absolutePath}">\n${content}\n</file>\n`,
  };
}

/** Process a single file */
async function processFile(filePath: string, cwd: string, options: ProcessFileOptions): Promise<{ textPart: string; image?: ImageContent }> {
  const absolutePath = resolveReadPath(filePath, cwd);

  // Check if exists and get stats (stat will throw if missing)
  const stats = await stat(absolutePath);
  if (stats.size === 0) {
    return { textPart: "" };
  }

  // Detect image: try magic first, then extension fallback
  let mimeType = await detectByMagic(absolutePath);
  if (!mimeType) {
    mimeType = detectByExtension(absolutePath);
  }

  if (mimeType) {
    return processImageFile(absolutePath, mimeType, options);
  }

  try {
    return await processTextFile(absolutePath);
  } catch (error: any) {
    throw new Error(`Could not read file ${absolutePath}: ${error.message}`, { cause: error });
  }
}

/** Process multiple @file arguments */
export async function processFileArguments(fileArgs: string[], options?: ProcessFileOptions): Promise<ProcessedFiles> {
  const opts = { autoResizeImages: true, ...options };
  let text = "";
  const images: ImageContent[] = [];

  for (const fileArg of fileArgs) {
    // Remove @ prefix if present (already done by caller? Convention says fileArgs comes from parsedArgs.fileArgs which have @ removed)
    const cleanPath = fileArg.startsWith("@") ? fileArg.slice(1) : fileArg;
    const result = await processFile(cleanPath, process.cwd(), opts);
    text += result.textPart;
    if (result.image) {
      images.push(result.image);
    }
  }

  return { text, images };
}
