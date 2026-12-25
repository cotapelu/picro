// SPDX-License-Identifier: Apache-2.0
/**
 * FindTool - Find files using fd
 *
 * Học từ legacy mà KHÔNG copy code:
 * - Glob pattern matching
 * - Output truncation
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolveContainedPath } from "./path-utils.js";

export interface FindToolInput {
  pattern: string;
  path?: string;
  limit?: number;
}

const DEFAULT_LIMIT = 1000;

function spawnFd(
  pattern: string,
  searchPath: string,
  limit: number,
): Promise<{ output: string; resultCount: number }> {
  return new Promise((resolvePromise, reject) => {
    const args = [
      "--glob", pattern,
      "--color=never",
      "--hidden",
      "--no-require-git",
      "--max-results", String(limit),
      searchPath,
    ];

    const child = spawn("fd", args, { stdio: ["ignore", "pipe", "pipe"] });
    const rl = createInterface({ input: child.stdout });
    let output = "";

    rl.on("line", (line) => {
      if (line.trim()) {
        output += line + "\n";
      }
    });

    child.on("close", () => {
      const lines = output.trim().split("\n");
      const resultCount = lines.length;

      if (resultCount >= limit && resultCount > 0) {
        output = lines.slice(0, limit).join("\n");
        output += `\n\n[${resultCount} files found, showing first ${limit}.]`;
      }

      resolvePromise({ output: output.trim(), resultCount });
    });

    child.on("error", (error) => {
      reject(new Error(`fd not found: ${error.message}`));
    });
  });
}

export async function findTool(
  input: FindToolInput,
  cwd: string,
): Promise<{ content: Array<{ type: "text"; text: string }>; details: { resultCount: number } | undefined }> {
  const { pattern, path = ".", limit = DEFAULT_LIMIT } = input;
  // Exists + contained within cwd (absolute/.. paths rejected).
  const searchPath = resolveContainedPath(path, cwd);

  const { output, resultCount } = await spawnFd(pattern, searchPath, limit);

  if (!output) {
    return {
      content: [{ type: "text", text: "No files found matching pattern" }],
      details: { resultCount: 0 },
    };
  }

  return {
    content: [{ type: "text", text: output }],
    details: { resultCount },
  };
}

export const findToolDefinition = {
  name: "find",
  description: "Search for files by glob pattern. Returns matching file paths.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match files" },
      path: { type: "string", description: "Directory to search in" },
      limit: { type: "number", description: "Maximum number of results" },
    },
    required: ["pattern"],
  },
};

/**
 * Create the find tool definition bound to a working directory.
 *
 * See createGrepToolDefinition: without this factory the agent had no way to
 * register the tool, so `find` was advertised but never available.
 */
export function createFindToolDefinition(cwd: string) {
  return {
    name: "find",
    description: "Find files by glob pattern. Returns matching paths.",
    // Read-only: safe for tool-result caching (see ToolDefinition.readOnly).
    readOnly: true,
    promptSnippet: 'Find files. Example: find({ pattern: "*.ts" })',
    promptGuides: [
      "pattern is a glob, matched against the whole path",
      "Use path to search a specific directory",
    ],
    schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern to match (e.g. \"*.ts\")" },
        path: { type: "string", description: "Directory to search (default: cwd)" },
        limit: { type: "number", description: "Maximum results to return" },
      },
      required: ["pattern"],
    },
    async execute(input: FindToolInput): Promise<any> {
      return findTool(input, cwd);
    },
  };
}
