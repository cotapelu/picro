// SPDX-License-Identifier: Apache-2.0
/**
 * Read tool - Read file contents
 */

import { existsSync, readFileSync, statSync } from 'fs';
import { resolveReadPath, validatePathWithinBase } from './path-utils.js';

/**
 * Hard cap for a single read. readFileSync loads the WHOLE file into memory
 * before offset/maxLines are applied, so an unbounded read of a huge file
 * (log dump, binary, dataset) OOMs the agent process. Files above the cap
 * should be inspected with external tools (bash: head/sed/awk) or split reads
 * are impossible without a streaming reader — fail loudly instead.
 */
const MAX_READ_FILE_BYTES = 10 * 1024 * 1024; // 10MB

/**
 * Read tool input
 */
export interface ReadToolInput {
  path: string;
  maxLines?: number;
  offset?: number;
}

/**
 * Create read tool definition
 *
 * @param cwd - Working directory to resolve relative paths against
 */
async function executeReadTool(input: ReadToolInput, cwd: string): Promise<any> {
  const { path: filePath, maxLines, offset = 0 } = input;

  // Resolve path safely within cwd
  const resolvedPath = resolveReadPath(filePath, cwd);

  // Validate the resolved path is within cwd (security)
  if (!validatePathWithinBase(resolvedPath, cwd)) {
    throw new Error(`Access denied: Path outside working directory`);
  }

  if (!existsSync(resolvedPath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = statSync(resolvedPath);
  if (stat.size > MAX_READ_FILE_BYTES) {
    throw new Error(
      `File too large: ${filePath} is ${(stat.size / (1024 * 1024)).toFixed(1)}MB (limit ${MAX_READ_FILE_BYTES / (1024 * 1024)}MB). ` +
      `Use bash with head/sed/awk to inspect portions of large files.`,
    );
  }

  let content = readFileSync(resolvedPath, 'utf8');
  const lines = content.split('\n');

  // Apply offset and maxLines
  if (offset > 0 || maxLines !== undefined) {
    const start = Math.min(offset, lines.length);
    const end = maxLines !== undefined ? Math.min(start + maxLines, lines.length) : lines.length;
    lines.splice(0, start);
    if (end < lines.length) {
      lines.splice(end - start);
    }
    content = lines.join('\n');
  }

  return {
    content,
    path: filePath,
    size: content.length,
    lineCount: lines.length,
  };
}

export function createReadToolDefinition(cwd: string) {
  return {
    name: 'read',
    description: 'Read file contents. Use to examine source code, config files, or any text file.',
    // Read-only: safe for tool-result caching (see ToolDefinition.readOnly).
    readOnly: true,
    promptSnippet: 'Read a file. Example: read({ path: "src/agent/agent.ts" })',
    promptGuides: [
      'Always specify the full path relative to cwd',
      'Use maxLines and offset to read large files incrementally',
      'Check if file exists before reading',
    ],
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to read" },
        maxLines: { type: "number", description: "Maximum number of lines to return" },
        offset: { type: "number", description: "Number of lines to skip from start" }
      },
      required: ["path"]
    },
    async execute(input: ReadToolInput): Promise<any> {
      return executeReadTool(input, cwd);
    },
  };
}
