// SPDX-License-Identifier: Apache-2.0
/**
 * Gợi ý đường dẫn từ filesystem — BACKEND-ONLY (node:fs/node:os).
 *
 * Tách khỏi tui/ink/core/Autocomplete.ts để tầng view thuần: Web (và test)
 * Inject source qua contract `getPathSuggestions` thay vì tự quét đĩa.
 * Logic giống y cữc cũ (đã có test thực tế trên tmp dir).
 */

import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/** Item gợi ý (giữ nguyên hình dạng cũ trong tui/ink/core/EditorComponent). */
export interface PathSuggestionItem {
  value: string;
  label: string;
}

const ROOT_PATH = "/";
const HOME_PREFIX = "~";
const HOME_PATH_PREFIX = "~/";
const CURRENT_DIR = ".";
const CURRENT_DIR_SLASH = "./";
const PARENT_DIR_SLASH = "../";
const SLASH = "/";

function isRootLikePath(prefix: string): boolean {
  return prefix === "" ||
    prefix === CURRENT_DIR_SLASH ||
    prefix === PARENT_DIR_SLASH ||
    prefix === HOME_PREFIX ||
    prefix === HOME_PATH_PREFIX ||
    prefix === ROOT_PATH;
}

function expandHome(path: string): string {
  if (path.startsWith(HOME_PATH_PREFIX)) {
    const expanded = join(homedir(), path.slice(2));
    return path.endsWith(SLASH) && !expanded.endsWith(SLASH) ? `${expanded}${SLASH}` : expanded;
  }
  if (path === HOME_PREFIX) return homedir();
  return path;
}

function resolveSearchDir(prefix: string, baseDir: string, isRootLike: boolean): string {
  if (isRootLike) {
    return prefix.startsWith(HOME_PREFIX) || prefix === ROOT_PATH ? expandHome(prefix) : join(baseDir, prefix);
  }
  if (prefix.endsWith(SLASH)) {
    return prefix.startsWith(HOME_PREFIX) || prefix.startsWith(ROOT_PATH) ? expandHome(prefix) : join(baseDir, prefix);
  }
  const dir = dirname(expandHome(prefix));
  return dir.startsWith(ROOT_PATH) ? dir : join(baseDir, dir);
}

function resolveSearchPrefix(prefix: string, isRootLike: boolean, isTrailingSlash: boolean): string {
  if (isRootLike || isTrailingSlash) return "";
  return basename(expandHome(prefix));
}

function resolveDisplayPath(displayPrefix: string, entryName: string, isTrailingSlash: boolean, hasSlash: boolean): string {
  if (isTrailingSlash) return `${displayPrefix}${entryName}`;
  if (hasSlash) {
    const d = dirname(displayPrefix);
    let rel = d === CURRENT_DIR ? entryName : join(d, entryName);
    if (displayPrefix.startsWith(CURRENT_DIR_SLASH) && !rel.startsWith(CURRENT_DIR_SLASH)) rel = `${CURRENT_DIR_SLASH}${rel}`;
    return rel;
  }
  return entryName;
}

function checkSymlinkDir(searchDir: string, entryName: string): boolean {
  try {
    return statSync(join(searchDir, entryName)).isDirectory();
  } catch {
    return false;
  }
}

function buildSuggestionEntry(entryName: string, isDir: boolean, rel: string): PathSuggestionItem {
  return {
    value: isDir ? `${rel}/` : rel,
    label: entryName + (isDir ? "/" : ""),
  };
}

function sortSuggestions(suggestions: PathSuggestionItem[]): PathSuggestionItem[] {
  return suggestions.sort((a, b) => {
    const aDir = a.label.endsWith("/");
    const bDir = b.label.endsWith("/");
    if (aDir !== bDir) return aDir ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}

/** Gợi ý file trong thư mục theo tiền tố (node fs). */
export function nodePathSuggestions(baseDir: string, prefix: string): PathSuggestionItem[] {
  try {
    const displayPrefix = prefix;
    const isRootLike = isRootLikePath(prefix);
    const isTrailingSlash = prefix.endsWith(SLASH);
    const hasSlash = prefix.includes(SLASH);

    const searchDir = resolveSearchDir(prefix, baseDir, isRootLike);
    const searchPrefix = resolveSearchPrefix(prefix, isRootLike, isTrailingSlash);

    const entries = readdirSync(searchDir, { withFileTypes: true });
    const suggestions: PathSuggestionItem[] = [];

    for (const entry of entries) {
      if (searchPrefix && !entry.name.toLowerCase().startsWith(searchPrefix.toLowerCase())) continue;
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        isDir = checkSymlinkDir(searchDir, entry.name);
      }
      const rel = resolveDisplayPath(displayPrefix, entry.name, isTrailingSlash, hasSlash);
      suggestions.push(buildSuggestionEntry(entry.name, isDir, rel));
    }

    return sortSuggestions(suggestions);
  } catch {
    return [];
  }
}