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

function expandHome(path: string): string {
  if (path.startsWith("~/")) {
    const expanded = join(homedir(), path.slice(2));
    return path.endsWith("/") && !expanded.endsWith("/") ? `${expanded}/` : expanded;
  }
  if (path === "~") return homedir();
  return path;
}

/** Gợi ý file trong thư mục theo tiền tố (node fs). */
export function nodePathSuggestions(baseDir: string, prefix: string): PathSuggestionItem[] {
  try {
    let searchDir: string;
    let searchPrefix: string;
    const displayPrefix = prefix;

    if (prefix === "" || prefix === "./" || prefix === "../" || prefix === "~" || prefix === "~/" || prefix === "/") {
      searchDir = prefix.startsWith("~") || prefix === "/" ? expandHome(prefix) : join(baseDir, prefix);
      searchPrefix = "";
    } else if (prefix.endsWith("/")) {
      searchDir = prefix.startsWith("~") || prefix.startsWith("/") ? expandHome(prefix) : join(baseDir, prefix);
      searchPrefix = "";
    } else {
      const dir = dirname(expandHome(prefix));
      const file = basename(expandHome(prefix));
      searchDir = dir.startsWith("/") ? dir : join(baseDir, dir);
      searchPrefix = file;
    }

    const entries = readdirSync(searchDir, { withFileTypes: true });
    const suggestions: PathSuggestionItem[] = [];
    for (const entry of entries) {
      if (searchPrefix && !entry.name.toLowerCase().startsWith(searchPrefix.toLowerCase())) continue;
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = statSync(join(searchDir, entry.name)).isDirectory();
        } catch {
          // Symlink hỏng: coi như file.
        }
      }
      let rel: string;
      if (displayPrefix.endsWith("/")) rel = `${displayPrefix}${entry.name}`;
      else if (displayPrefix.includes("/")) {
        const d = dirname(displayPrefix);
        rel = d === "." ? entry.name : join(d, entry.name);
        if (displayPrefix.startsWith("./") && !rel.startsWith("./")) rel = `./${rel}`;
      } else rel = entry.name;
      suggestions.push({
        value: isDir ? `${rel}/` : rel,
        label: entry.name + (isDir ? "/" : ""),
      });
    }
    suggestions.sort((a, b) => {
      const aDir = a.label.endsWith("/");
      const bDir = b.label.endsWith("/");
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
    return suggestions;
  } catch {
    return [];
  }
}