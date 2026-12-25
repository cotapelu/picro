// SPDX-License-Identifier: Apache-2.0
/* eslint-disable no-console */
/**
 * Ls tool - List directory contents
 */

import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { resolveToCwd, validatePathWithinBase } from './path-utils.js';

/**
 * Ls tool input
 */
export interface LsToolInput {
  path?: string;
  recursive?: boolean;
  includeHidden?: boolean;
}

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
async function listLsEntries(input: LsToolInput, cwd: string): Promise<{ entries: LsEntry[]; count: number }> {
  const { path: dirPath = '.', recursive = false, includeHidden = false } = input;

  // Resolve directory path safely within cwd
  const resolvedDir = resolveToCwd(dirPath, cwd);

  // Validate the resolved directory is within cwd (security)
  if (!validatePathWithinBase(resolvedDir, cwd)) {
    throw new Error(`Access denied: Path outside working directory (resolved: ${resolvedDir}, cwd: ${cwd})`);
  }

  const entries: LsEntry[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;

    try {
      const files = readdirSync(dir, { withFileTypes: true });
      for (const file of files) {
        if (!includeHidden && file.name.startsWith('.')) continue;

        const fullPath = join(dir, file.name);
        try {
          const stats = statSync(fullPath);
          entries.push({
            name: file.name,
            path: fullPath,
            type: file.isDirectory() ? 'directory' : file.isSymbolicLink() ? 'symlink' : 'file',
            size: stats.size,
            modified: stats.mtimeMs,
          });

          if (recursive && file.isDirectory()) {
            walk(fullPath, depth + 1);
          }
        } catch (e: any) {
          // Skip file that can't be stat'ed
          console.warn(`ls: cannot stat ${fullPath}:`, e?.message || e);
        }
      }
    } catch (err: any) {
      throw new Error(`Failed to read directory ${dir}: ${err.message || err}`, { cause: err });
    }
  };

  walk(resolvedDir, 0);
  return { entries, count: entries.length };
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

export function createLsToolDefinition(cwd: string) {
  // Execute method for direct invocation (returns structured data)
  const execute = async (input: LsToolInput) => {
    const result = await listLsEntries(input, cwd);
    return result; // { entries, count }
  };

  // Handler method for Agent tool execution (returns formatted text blocks)
  const handler = async (input: LsToolInput, _context?: any, _onProgress?: any) => {
    const { entries, count } = await listLsEntries(input, cwd);
    const output = formatLsOutput(entries) + `\n\nTotal: ${count} entries`;
    return [{ type: 'text', text: output }];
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
      },
      required: [],
    },
    execute,
    handler,
  };
}
