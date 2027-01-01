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
 * Read tool output: nội dung đã áp offset/maxLines + metadata hiển thị.
 */
export interface ReadToolResult {
  content: string;
  path: string;
  size: number;
  lineCount: number;
  hint?: string;
}

/**
 * Create read tool definition
 *
 * @param cwd - Working directory to resolve relative paths against
 */
async function executeReadTool(input: ReadToolInput, cwd: string): Promise<ReadToolResult> {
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

  const content = readFileSync(resolvedPath, 'utf8');
  const applied = applyOffsetAndMaxLines(content, offset, maxLines);

  let hint: string | undefined;
  if (offset > 0) {
    if (applied.shownEnd < applied.totalLines) {
      hint = `[Showing lines ${offset + 1}-${applied.shownEnd} of ${applied.totalLines}. Use offset=${applied.shownEnd} to continue.]`;
    } else {
      hint = `[Showing lines ${offset + 1}-${applied.totalLines} of ${applied.totalLines} (end of file).]`;
    }
  } else if (maxLines !== undefined && applied.shownEnd < applied.totalLines) {
    hint = `[Showing first ${applied.shownCount} lines of ${applied.totalLines}. Use offset=${applied.shownCount} to continue.]`;
  }

  return {
    content: applied.content,
    path: filePath,
    size: applied.content.length,
    lineCount: applied.lines.length,
    ...(hint ? { hint } : {}),
  };
}

/**
 * Apply offset + maxLines to file lines, returning trimmed content + stats.
 * Extracted from executeReadTool to keep functions under lint line limits.
 */
function applyOffsetAndMaxLines(
  content: string,
  offset: number,
  maxLines?: number,
): {
  content: string;
  lines: string[];
  totalLines: number;
  shownEnd: number;
  shownCount: number;
} {
  const lines = content.split('\n');
  const totalLines = lines.length;
  const offsetStart = offset > 0 ? Math.min(offset, totalLines) : 0;
  const shownEnd =
    maxLines !== undefined ? Math.min(offsetStart + maxLines, totalLines) : totalLines;
  const shownCount = shownEnd - offsetStart;

  if (offsetStart > 0 || maxLines !== undefined) {
    lines.splice(0, offsetStart);
    if (shownEnd < totalLines) {
      lines.splice(shownEnd - offsetStart);
    }
  }

  return { content: lines.join('\n'), lines, totalLines, shownEnd, shownCount };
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
    async execute(input: ReadToolInput): Promise<ReadToolResult> {
      return executeReadTool(input, cwd);
    },
  };
}
