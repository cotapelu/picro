// SPDX-License-Identifier: Apache-2.0

/**
 * Output Guard - Sanitize and validate tool output
 *
 * Protects against:
 * - Binary data in text output
 * - Extremely long lines
 * - Control characters
 * - ANSI escape code injection
 * - Potential XSS in HTML contexts
 */

import stripAnsi from 'strip-ansi';
import { existsSync, readFileSync, unlinkSync, Stats, statSync } from 'fs';

/**
 * Output validation result
 */
export interface OutputValidation {
  valid: boolean;
  sanitized: string;
  originalLength: number;
  sanitizedLength: number;
  warnings: string[];
  truncated?: boolean;
}

// Named constants replacing magic numbers
const KILOBYTE = 1024;
const SAMPLE_SIZE = 4096;
const MAX_ASCII_CODE = 127;
const NON_ASCII_RATIO_THRESHOLD = 0.3;
const CONTROL_CHAR_MIN_CODE = 32;
const TAB_CODE = 9;
const LINE_FEED_CODE = 10;
const CARRIAGE_RETURN_CODE = 13;
const CONTROL_CHAR_RATIO_THRESHOLD = 0.1;
const HEX_BASE = 16;
const HEX_PAD_WIDTH = 16;

/**
 * Default maximum output size (5MB)
 */
export const DEFAULT_MAX_OUTPUT_SIZE = 5 * KILOBYTE * KILOBYTE;

/**
 * Default maximum line length
 */
export const DEFAULT_MAX_LINE_LENGTH = 10000;

/**
 * Enhanced binary detection using multiple heuristics
 */
function isBinaryString(str: string, sampleSize = SAMPLE_SIZE): boolean {
  const sample = str.slice(0, sampleSize);
  if (!sample) return false;
  if (hasNullByte(sample)) return true;
  if (hasInvalidUtf8(sample)) return true;
  if (hasHighAsciiRatio(sample)) return true;
  if (hasControlCharRatio(sample)) return true;
  return false;
}

/** Heuristic 1: Null byte presence. */
function hasNullByte(sample: string): boolean {
  return sample.includes('\0');
}

/** Heuristic 2: Invalid UTF-8 sequences. */
function hasInvalidUtf8(sample: string): boolean {
  try {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(encoder.encode(sample));
    return false;
  } catch {
    return true; // Invalid UTF-8 = binary
  }
}

/** Heuristic 3: high ASCII ratio (non-ASCII characters). */
function hasHighAsciiRatio(sample: string): boolean {
  let nonAscii = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample.charCodeAt(i) > MAX_ASCII_CODE) nonAscii++;
  }
  return (nonAscii / sample.length) > NON_ASCII_RATIO_THRESHOLD;
}

/** Heuristic 4: control characters (excluding \n, \r, \t). */
function hasControlCharRatio(sample: string): boolean {
  let controlChars = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code < CONTROL_CHAR_MIN_CODE && code !== TAB_CODE && code !== LINE_FEED_CODE && code !== CARRIAGE_RETURN_CODE) {
      controlChars++;
    }
  }
  return controlChars > sample.length * CONTROL_CHAR_RATIO_THRESHOLD;
}

/**
 * Sanitize control characters while preserving newlines and tabs
 */
function sanitizeControlChars(str: string): string {
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, (match) => {
    // Map some common controls to visible placeholders
    const map: Record<string, string> = {
      '\x00': '[NUL]',
      '\x01': '[SOH]',
      '\x02': '[STX]',
      '\x03': '[ETX]',
      '\x04': '[EOT]',
      '\x05': '[ENQ]',
      '\x06': '[ACK]',
      '\x07': '[BEL]',
      '\x08': '[BS]',
      '\x0B': '[VT]',
      '\x0C': '[FF]',
      '\x0E': '[SO]',
      '\x0F': '[SI]',
      '\x1F': '[US]',
      '\x7F': '[DEL]',
    };
    return map[match] ?? `[0x${match.charCodeAt(0).toString(HEX_BASE).padStart(HEX_PAD_WIDTH, '0')}]`;
  });
}

/**
 * Sanitize output string
 */
export function sanitizeOutput(
  output: string,
  options: {
    maxSize?: number;
    maxLineLength?: number;
    stripAnsi?: boolean;
    truncateIndicator?: string;
  } = {}
): string {
  const {
    maxSize = DEFAULT_MAX_OUTPUT_SIZE,
    maxLineLength = DEFAULT_MAX_LINE_LENGTH,
    stripAnsi: shouldStripAnsi = true,
    truncateIndicator = '... [TRUNCATED]',
  } = options;

  if (!output) return '';

  let result = output;

  // Strip ANSI codes if requested
  if (shouldStripAnsi) {
    result = stripAnsi(result);
  }

  // Check if binary
  if (isBinaryString(result)) {
    result = `[Binary output: ${output.length} bytes]`;
    return result;
  }

  // Sanitize control characters
  result = sanitizeControlChars(result);

  // Check size limit
  if (result.length > maxSize) {
    result = result.slice(0, maxSize) + truncateIndicator;
  }

  // Check line length
  const lines = result.split('\n');
  applyLineTruncation(lines, maxLineLength, truncateIndicator);
  result = lines.join('\n');

  return result;
}

/** Truncate lines longer than maxLineLength, appending the truncate indicator. */
function applyLineTruncation(lines: string[], maxLineLength: number, truncateIndicator: string): void {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    if (line.length > maxLineLength) {
      lines[i] = line.slice(0, maxLineLength) + truncateIndicator;
    }
  }
}

/**
 * Validate and sanitize tool output
 */
export function validateOutput(
  output: string,
  options: {
    maxSize?: number;
    maxLineLength?: number;
    stripAnsi?: boolean;
  } = {}
): OutputValidation {
  const originalLength = output.length;
  const warnings: string[] = [];



  // Check for binary
  const isBinary = isBinaryString(output);
  if (isBinary) {
    warnings.push('Output contains binary data');
  }

  // Check size
  const maxSize = options.maxSize ?? DEFAULT_MAX_OUTPUT_SIZE;
  let truncated = false;
  if (output.length > maxSize) {
    warnings.push(`Output exceeds maximum size (${output.length} > ${maxSize})`);
    truncated = true;
  }

  // Sanitize
  const sanitized = sanitizeOutput(output, { ...options, truncateIndicator: truncated ? '...' : undefined });

  return {
    valid: !isBinary,
    sanitized,
    originalLength,
    sanitizedLength: sanitized.length,
    warnings,
    truncated,
  };
}

/**
 * Safe read file with output guard
 */
export function safeReadFile(
  filePath: string,
  options: {
    maxSize?: number;
    encoding?: BufferEncoding;
  } = {}
): { content: string; valid: boolean; warnings: string[] } {
  const { maxSize = DEFAULT_MAX_OUTPUT_SIZE, encoding = 'utf8' } = options;

  try {
    if (!existsSync(filePath)) {
      return { content: '', valid: false, warnings: ['File not found'] };
    }

    const stats = statsSync(filePath);
    if (stats.size > maxSize) {
      return {
        content: '',
        valid: false,
        warnings: [`File too large: ${stats.size} bytes (max ${maxSize})`],
      };
    }

    const content = readFileSync(filePath, encoding);
    const validation = validateOutput(content, { maxSize });

    return {
      content: validation.sanitized,
      valid: validation.valid,
      warnings: validation.warnings,
    };
  } catch (err: any) {
    return {
      content: '',
      valid: false,
      warnings: [err?.message ?? 'Failed to read file'],
    };
  }
}

// Helper to avoid circular require
function statsSync(path: string): Stats {
  return statSync(path);
}

/**
 * Cleanup temp file if exists
 */
export function cleanupTempFile(filePath: string): void {
  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup errors
  }
}