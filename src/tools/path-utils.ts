// SPDX-License-Identifier: Apache-2.0
/**
 * Path utilities for securing file tool access.
 *
 * Ensures all file operations are confined to the specified cwd.
 * Provides path resolution with ~ expansion, absolute path handling,
 * and defense against directory traversal attacks.
 *
 * Reference: llm-context/coding-agent/core/tools/path-utils.ts
 */

import { accessSync, constants, existsSync, realpathSync } from 'node:fs';
import * as os from 'node:os';
import { isAbsolute, relative, resolve as resolvePath, sep, dirname } from 'node:path';

// Unicode normalization for macOS screenshot paths
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const NARROW_NO_BREAK_SPACE = "\u202F";

function normalizeUnicodeSpaces(str: string): string {
  return str.replace(UNICODE_SPACES, " ");
}

function normalizeAtPrefix(filePath: string): string {
  return filePath.startsWith("@") ? filePath.slice(1) : filePath;
}

/**
 * Expand user home directory (~) and normalize path.
 */
export function expandPath(filePath: string): string {
  const normalized = normalizeUnicodeSpaces(normalizeAtPrefix(filePath));
  if (normalized === "~") {
    return os.homedir();
  }
  if (normalized.startsWith("~/")) {
    return os.homedir() + normalized.slice(1);
  }
  return normalized;
}

/**
 * Check if a file exists (synchronously).
 */
function fileExists(filePath: string): boolean {
  try {
    accessSync(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a path relative to the given cwd, with ~ expansion.
 * This is the base function; for read operations use resolveReadPath
 * which includes macOS/corner-case handling.
 */
export function resolveToCwd(filePath: string, cwd: string): string {
  const expanded = expandPath(filePath);
  if (isAbsolute(expanded)) {
    return expanded;
  }
  return resolvePath(cwd, expanded);
}

/**
 * Try alternative path variants for common macOS file naming issues.
 */
function tryMacOSScreenshotPath(filePath: string): string {
  return filePath.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`);
}

function tryNFDVariant(filePath: string): string {
  return filePath.normalize("NFD");
}

function tryCurlyQuoteVariant(filePath: string): string {
  return filePath.replace(/'/g, "\u2019");
}

/**
 * Resolve a path for reading with comprehensive fallbacks.
 * Handles:
 * - cwd-relative resolution
 * - ~ expansion
 * - macOS screenshot naming variants (AM/PM spacing)
 * - NFD normalization (macOS)
 * - Curly quote normalization
 *
 * Returns the first path that exists, or the resolved path if none exist.
 */
export function resolveReadPath(filePath: string, cwd: string): string {
  const resolved = resolveToCwd(filePath, cwd);

  if (fileExists(resolved)) {
    return resolved;
  }

  // Try macOS AM/PM variant (narrow no-break space before AM/PM)
  const amPmVariant = tryMacOSScreenshotPath(resolved);
  if (amPmVariant !== resolved && fileExists(amPmVariant)) {
    return amPmVariant;
  }

  // Try NFD variant (macOS stores filenames in NFD form)
  const nfdVariant = tryNFDVariant(resolved);
  if (nfdVariant !== resolved && fileExists(nfdVariant)) {
    return nfdVariant;
  }

  // Try curly quote variant (macOS uses U+2019 in screenshot names)
  const curlyVariant = tryCurlyQuoteVariant(resolved);
  if (curlyVariant !== resolved && fileExists(curlyVariant)) {
    return curlyVariant;
  }

  // Try combined NFD + curly quote (for French macOS screenshots like "Capture d'écran")
  const nfdCurlyVariant = tryCurlyQuoteVariant(nfdVariant);
  if (nfdCurlyVariant !== resolved && fileExists(nfdCurlyVariant)) {
    return nfdCurlyVariant;
  }

  return resolved;
}

/**
 * Validate that a resolved path is within the allowed base directory.
 * Prevents directory traversal attacks.
 */
export function validatePathWithinBase(resolvedPath: string, baseDir: string): boolean {
  // Resolve symlinks where possible: a lexical-only check lets a symlink inside
  // cwd point outside it and escape containment. realpathSync fails for paths
  // whose tail does not exist yet (new files), so walk up to the deepest
  // existing ancestor, realpath that, and rejoin the missing tail.
  const normalizedResolved = realpathWithExistingAncestor(resolvedPath);
  const normalizedBase = realpathWithExistingAncestor(baseDir);
  // Bản cũ so chuỗi prefix với `base + '/'`, sai trên Windows (separator là \)
  // và khi base là gốc "/" (thành "//" nên không path nào khớp). relative()
  // xử lý cả hai, và kết quả bắt đầu bằng ".." (hoặc là path tuyệt đối ở
  // Windows khi khác ổ đĩa) là dấu hiệu nằm ngoài base.
  if (normalizedResolved === normalizedBase) return true;
  const rel = relative(normalizedBase, normalizedResolved);
  return rel.length > 0 && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

/** Bound the ancestor walk (filesystem paths never nest this deep). */
const MAX_REALPATH_ANCESTOR_DEPTH = 64;

/**
 * realpath the deepest existing ancestor of `p` and rejoin the missing tail.
 * Falls back to the lexical resolve when even the ancestor cannot be resolved.
 */
function realpathWithExistingAncestor(p: string): string {
  const resolved = resolvePath(p);
  let candidate = resolved;
  const missing: string[] = [];
  // Walk up until an existing path is found (bounded by filesystem depth).
  for (let i = 0; i < MAX_REALPATH_ANCESTOR_DEPTH; i++) {
    try {
      const real = realpathSync(candidate);
      return missing.length > 0 ? joinPath(real, missing.reverse().join(sep)) : real;
    } catch {
      const parent = dirname(candidate);
      if (parent === candidate) break;
      missing.push(candidate.slice(parent.length + 1) || candidate);
      candidate = parent;
    }
  }
  return resolved;
}

function joinPath(base: string, tail: string): string {
  if (!tail) return base;
  return base.endsWith(sep) ? base + tail : base + sep + tail;
}

/**
 * Resolve a search/tool path against cwd, requiring it to exist AND stay
 * inside cwd. Containment matters for search tools (grep/find): absolute
 * paths and `..` traversal used to be accepted there while the file tools
 * (read/write/edit/ls) were contained.
 */
export function resolveContainedPath(filePath: string, cwd: string): string {
  const resolved = resolvePath(cwd, filePath);
  if (!existsSync(resolved)) {
    throw new Error(`Path not found: ${filePath}`);
  }
  if (!validatePathWithinBase(resolved, cwd)) {
    throw new Error(`Access denied: Path outside working directory (${filePath})`);
  }
  return resolved;
}
