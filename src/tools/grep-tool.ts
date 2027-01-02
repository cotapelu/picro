// SPDX-License-Identifier: Apache-2.0
/**
 * GrepTool - Search content using ripgrep
 *
 * Học từ legacy mà KHÔNG copy code:
 * - Pattern matching (regex + literal)
 * - Glob filtering
 * - Context lines
 * - Output truncation
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolveContainedPath } from "./path-utils.js";

export interface GrepToolInput {
  pattern: string;
  path?: string;
  glob?: string;
  ignoreCase?: boolean;
  literal?: boolean;
  context?: number;
  limit?: number;
}

const DEFAULT_LIMIT = 100;

function buildRipgrepArgs(
  input: Pick<GrepToolInput, "ignoreCase" | "literal" | "glob" | "context">
): string[] {
  const { ignoreCase, literal, glob, context } = input;
  const args = ["--json", "--line-number", "--color=never", "--hidden"];
  if (ignoreCase) args.push("--ignore-case");
  if (literal) args.push("--fixed-strings");
  if (glob) args.push("--glob", glob);
  if (context && context > 0) {
    args.push(`--context=${context}`);
  }
  return args;
}

/** Mutable state shared with the ripgrep line handler. */
interface GrepLineState {
  matchCount: number;
  output: string;
}

/** Apply one ripgrep JSON line to the shared state. */
function applyGrepLine(line: string, state: GrepLineState): void {
  if (!line.trim()) return;
  try {
    const event = JSON.parse(line) as Record<string, unknown>;
    if (event['type'] === "match") {
      applyGrepMatch(event, state);
    }
  } catch {
    // Skip malformed lines
  }
}

/** Apply a single ripgrep "match" event to the shared state. */
function applyGrepMatch(event: Record<string, unknown>, state: GrepLineState): void {
  state.matchCount++;
  const data = event['data'] as
    | { path?: { text?: string }; line_number?: number; lines?: { text?: string } }
    | undefined;
  const filePath = data?.path?.text;
  const lineNumber = data?.line_number;
  const lineText = data?.lines?.text;
  if (filePath && lineNumber !== undefined) {
    state.output += `${filePath}:${lineNumber}: ${lineText || ""}\n`;
  }
}

function formatGrepOutput(
  matchCount: number,
  output: string,
  limit: number
): { content: Array<{ type: "text"; text: string }>; details: { matchCount: number } } {
  if (matchCount === 0) {
    return {
      content: [{ type: "text", text: "No matches found" }],
      details: { matchCount: 0 },
    };
  }

  // Truncate if needed
  if (matchCount > limit) {
    const lines = output.split("\n").slice(0, limit);
    output = lines.join("\n") + `\n\n[${matchCount} matches found, showing first ${limit}. Use limit parameter for more.]`;
  }

  return {
    content: [{ type: "text", text: output.trim() }],
    details: { matchCount },
  };
}

export async function grepTool(
  input: GrepToolInput,
  cwd: string
): Promise<{ content: Array<{ type: "text"; text: string }>; details: { matchCount: number } }> {
  const { pattern, path = ".", glob, ignoreCase, literal, context, limit = DEFAULT_LIMIT } = input;
  // Exists + contained within cwd (absolute/.. paths rejected).
  const searchPath = resolveContainedPath(path, cwd);

  const args = buildRipgrepArgs({ ignoreCase, literal, glob, context });
  args.push(pattern, searchPath);

  const child = spawn("rg", args, { stdio: ["ignore", "pipe", "pipe"] });
  const rl = createInterface({ input: child.stdout });

  const state: GrepLineState = { matchCount: 0, output: "" };

  await new Promise<void>((resolve, reject) => {
    rl.on("line", (line) => applyGrepLine(line, state));

    child.on("close", () => {
      resolve();
    });

    child.on("error", (error) => {
      reject(new Error(`ripgrep not found: ${error.message}`));
    });
  });

  return formatGrepOutput(state.matchCount, state.output, limit);
}

export function createGrepToolDefinition(cwd: string) {
  return {
    name: "grep",
    description: "Search file contents for a pattern. Returns matching lines with file paths and line numbers.",
    // Read-only: safe for tool-result caching (see ToolDefinition.readOnly).
    readOnly: true,
    promptSnippet: "Search content with a pattern. Example: grep({ pattern: 'TODO', path: 'src' })",
    promptGuides: [
      "Use a regex pattern; wrap in quotes if it contains shell metacharacters",
      "Use literal: true to treat the pattern as a literal string",
      "If a path or pattern seems wrong, check the search path and glob filters first",
    ],
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Search pattern (regex or literal string)" },
        path: { type: "string", description: "Directory or file to search" },
        glob: { type: "string", description: "Filter files by glob pattern" },
        ignoreCase: { type: "boolean", description: "Case-insensitive search" },
        literal: { type: "boolean", description: "Treat pattern as literal string" },
        context: { type: "number", description: "Lines of context to show" },
        limit: { type: "number", description: "Maximum matches to return" },
      },
      required: ["pattern"],
    },
    async execute(input: GrepToolInput): Promise<any> {
      return grepTool(input, cwd);
    },
  };
}
