// SPDX-License-Identifier: Apache-2.0

/**
 * Ls tool - List directory contents
 */

import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { resolveToCwd, validatePathWithinBase } from './path-utils.js';
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

/**
 * Ls tool input
 */
export interface LsToolInput {
  path?: string;
  recursive?: boolean;
  includeHidden?: boolean;
  /** Maximum number of entries to return (default 500). */
  limit?: number;
}

const DEFAULT_LS_LIMIT = 500;

/**
 * File entry
 */
export interface LsEntry {
  name: string;
  path: string;
  type: 'file' | 'directory' | 'symlink';
  size: number;
  modified: number;
}

/**
 * Create ls tool definition
 *
 * @param cwd - Working directory to resolve relative paths against
 */
interface LsListResult {
  entries: LsEntry[];
  count: number;
  truncated: boolean;
  total: number;
}

/**
 * Walk a directory recursively and collect LsEntry for each file/dir.
 * Extracted from listLsEntries to keep functions under lint line limits.
 */
function walkDirectory(
  dir: string,
  options: { recursive: boolean; includeHidden: boolean; maxDepth: number },
): LsEntry[] {
  const entries: LsEntry[] = [];

  const walk = (currentDir: string, depth: number): void => {
    if (depth > options.maxDepth) return;

    let files: import('fs').Dirent[];
    try {
      files = readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      throw new Error(`Failed to read directory ${dir}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    for (const file of files) {
      if (!options.includeHidden && file.name.startsWith('.')) continue;

      const fullPath = join(currentDir, file.name);
      const stats = statFileOrNull(fullPath);
      if (!stats) continue;

      entries.push({
        name: file.name,
        path: fullPath,
        type: lsEntryType(file),
        size: stats.size,
        modified: stats.mtimeMs,
      });

      if (options.recursive && file.isDirectory()) {
        walk(fullPath, depth + 1);
      }
    }
  };

  walk(dir, 0);
  return entries;
}

/** Stat a path, returning null (with a warning) when the file cannot be stat'ed. */
function statFileOrNull(fullPath: string): import('fs').Stats | null {
  try {
    return statSync(fullPath);
  } catch (e) {
    // Skip file that can't be stat'ed
    logger.warn(`ls: cannot stat ${fullPath}:`, { error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
/** Map a Dirent to a file entry type. */
function lsEntryType(file: { isDirectory(): boolean; isSymbolicLink(): boolean }): LsEntry['type'] {
  if (file.isDirectory()) return 'directory';
  if (file.isSymbolicLink()) return 'symlink';
  return 'file';
}
/**
 * Apply sort + limit to entries, returning truncated result stats.
 * Extracted from listLsEntries to keep functions under lint line limits.
 */
function applyLsLimit(
  entries: LsEntry[],
  limit: number,
): { entries: LsEntry[]; count: number; truncated: boolean; total: number } {
  // Sort alphabetically (case-insensitive) — deterministic output like the legacy ls-tool.
  entries.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

  const total = entries.length;
  const truncated = total > limit;
  if (truncated) {
    entries = entries.slice(0, limit);
  }

  return { entries, count: entries.length, truncated, total };
}

async function listLsEntries(input: LsToolInput, cwd: string): Promise<LsListResult> {
  const { path: dirPath = '.', recursive = false, includeHidden = false } = input;

  // Resolve directory path safely within cwd
  const resolvedDir = resolveToCwd(dirPath, cwd);

  // Validate the resolved directory is within cwd (security)
  if (!validatePathWithinBase(resolvedDir, cwd)) {
    throw new Error(`Access denied: Path outside working directory (resolved: ${resolvedDir}, cwd: ${cwd})`);
  }

  const entries = walkDirectory(resolvedDir, { recursive, includeHidden, maxDepth: 5 });

  return applyLsLimit(entries, input.limit ?? DEFAULT_LS_LIMIT);
}

function formatLsOutput(entries: LsEntry[]): string {
  const lines: string[] = [];
  for (const entry of entries) {
    const type = entry.type === 'directory' ? 'd' : entry.type === 'symlink' ? 'l' : '-';
    const size = entry.size.toString();
    const date = new Date(entry.modified).toISOString().split('T')[0];
    lines.push(`${type} ${size} ${date} ${entry.path}`);
  }
  return lines.join('\n');
}

/**
 * Handler method for Agent tool execution (returns formatted text blocks).
 * Extracted from createLsToolDefinition to keep functions under lint line limits.
 */
async function handleLsList(input: LsToolInput, cwd: string): Promise<{ type: string; text: string }[]> {
  const { entries, count, truncated, total } = await listLsEntries(input, cwd);
  let output = `${formatLsOutput(entries)}\n\nTotal: ${count} of ${total} entries`;
  if (truncated) {
    output += `\n[Showing first ${count} entries. Use limit parameter for more.]`;
  }
  return [{ type: 'text', text: output }];
}

export function createLsToolDefinition(cwd: string) {
  // Execute method for direct invocation (returns structured data)
  const execute = async (input: LsToolInput) => {
    const result = await listLsEntries(input, cwd);
    return result; // { entries, count }
  };

  const handler = async (input: LsToolInput, _context?: any, _onProgress?: any) => {
    return handleLsList(input, cwd);
  };

  return {
    name: 'ls',
    description: 'List directory contents with details (permissions, size, date). Use to explore project structure.',
    // Read-only: safe for tool-result caching (see ToolDefinition.readOnly).
    readOnly: true,
    promptSnippet: 'List files and directories in current location. Example: ls() or ls({ path: "src" })',
    promptGuides: [
      'Use ls() to see current directory',
      'Use ls({ path: "src" }) to list specific directory',
      'Use ls({ recursive: true }) to list recursively (limited depth)',
      'Use ls({ includeHidden: true }) to see dotfiles',
    ],
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Directory path to list (default: current directory)",
        },
        recursive: {
          type: "boolean",
          description: "List recursively",
        },
        includeHidden: {
          type: "boolean",
          description: "Include hidden files",
        },
        limit: {
          type: "number",
          description: `Maximum number of entries to return (default: ${DEFAULT_LS_LIMIT})`,
        },
      },
      required: [],
    },
    execute,
    handler,
  };
}
