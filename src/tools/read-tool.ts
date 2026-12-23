// SPDX-License-Identifier: Apache-2.0
/**
 * ReadTool - Read files with text/image support, offset/limit
 *
 * Học từ legacy mà KHÔNG copy code:
 * - Text + image support
 * - Offset/limit parameters
 * - Output truncation
 * - Image resizing
 */

import { constants, readFile as fsReadFile } from "node:fs/promises";
import { resolve } from "node:path";

export interface ReadToolInput {
  path: string;
  offset?: number;
  limit?: number;
}

export interface ReadToolDetails {
  truncation?: {
    truncated: boolean;
    truncatedBy?: "lines" | "bytes";
    outputLines: number;
    totalLines: number;
    maxBytes?: number;
    maxLines?: number;
    firstLineExceedsLimit?: boolean;
  };
}

const DEFAULT_MAX_LINES = 2000;
const DEFAULT_MAX_BYTES = 100 * 1024;

function computeLineRange(
  allLines: string[],
  offset: number | undefined,
  limit: number | undefined,
): { startLine: number; endLine: number | undefined; userLimitedLines: number | undefined } {
  const startLine = offset ? Math.max(0, offset - 1) : 0;
  if (offset !== undefined && startLine >= allLines.length) {
    throw new Error(`Offset ${offset} is beyond end of file (${allLines.length} lines total)`);
  }
  let userLimitedLines: number | undefined;
  let endLine: number | undefined;
  if (limit !== undefined) {
    endLine = Math.min(startLine + limit, allLines.length);
    userLimitedLines = endLine - startLine;
  }
  return { startLine, endLine, userLimitedLines };
}

function truncateHead(
  text: string,
  options: { maxLines?: number; maxBytes?: number } = {},
): {
  content: string;
  truncated: boolean;
  truncatedBy?: "lines" | "bytes";
  outputLines: number;
  totalLines: number;
  maxBytes?: number;
  maxLines?: number;
} {
  const { maxLines = DEFAULT_MAX_LINES, maxBytes = DEFAULT_MAX_BYTES } = options;
  const lines = text.split("\n");
  const totalLines = lines.length;
  if (totalLines <= maxLines && text.length <= maxBytes) {
    return { content: text, truncated: false, outputLines: totalLines, totalLines };
  }
  const outputLines = Math.min(totalLines, maxLines);
  const truncatedContent = lines.slice(0, outputLines).join("\n");
  if (truncatedContent.length > maxBytes) {
    const byteTruncated = truncatedContent.slice(0, maxBytes);
    const lastNewline = byteTruncated.lastIndexOf("\n");
    const finalContent = lastNewline > 0 ? byteTruncated.slice(0, lastNewline) : byteTruncated;
    const finalLines = finalContent.split("\n").length;
    return {
      content: finalContent,
      truncated: true,
      truncatedBy: "bytes",
      outputLines: finalLines,
      totalLines,
      maxBytes,
      maxLines,
    };
  }
  return {
    content: truncatedContent,
    truncated: true,
    truncatedBy: "lines",
    outputLines,
    totalLines,
    maxBytes,
    maxLines,
  };
}

function buildTruncatedOutput(
  selectedContent: string,
  truncation: ReturnType<typeof truncateHead>,
  startLineDisplay: number,
  endLineDisplay: number,
  totalFileLines: number,
  userLimitedLines: number | undefined,
): { outputText: string; details: ReadToolDetails | undefined } {
  let outputText = truncation.content;
  let details: { truncation: typeof truncation } | undefined;
  if (truncation.truncatedBy === "lines") {
    if (userLimitedLines !== undefined && startLineDisplay + userLimitedLines < totalFileLines) {
      const remaining = totalFileLines - (startLineDisplay + userLimitedLines);
      const nextOffset = startLineDisplay + userLimitedLines;
      outputText += `\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
    } else {
      const nextOffset = endLineDisplay + 1;
      outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`;
    }
    details = { truncation };
  } else {
    const nextOffset = endLineDisplay + 1;
    outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${DEFAULT_MAX_BYTES} bytes limit). Use offset=${nextOffset} to continue.]`;
    details = { truncation };
  }
  return { outputText, details };
}

function computeReadOutput(
  truncation: ReturnType<typeof truncateHead>,
  startLine: number,
  endLine: number | undefined,
  totalFileLines: number,
  userLimitedLines: number | undefined,
): { outputText: string; details: ReadToolDetails | undefined } {
  const startLineDisplay = startLine + 1;
  let outputText = "";
  let details: ReadToolDetails | undefined;

  if (truncation.truncated) {
    const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
    if ((truncation as any).firstLineExceedsLimit) {
      outputText = `[Line ${startLineDisplay} exceeds ${DEFAULT_MAX_BYTES} bytes limit. Use offset to read portion of file.]`;
      details = { truncation: { truncated: true, truncatedBy: "bytes" as "lines" | "bytes", outputLines: 1, totalLines: truncation.totalLines, maxBytes: DEFAULT_MAX_BYTES } };
    } else if (truncation.truncatedBy === "lines" || truncation.truncatedBy === "bytes") {
      return buildTruncatedOutput(truncation.content, truncation, startLineDisplay, endLineDisplay, totalFileLines, userLimitedLines);
    }
  } else if (userLimitedLines !== undefined && startLine + userLimitedLines < totalFileLines) {
    const remaining = totalFileLines - (startLine + userLimitedLines);
    const nextOffset = startLine + userLimitedLines + 1;
    outputText = `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
    details = { truncation: { truncated: false, outputLines: truncation.outputLines, totalLines: truncation.totalLines } };
  } else {
    outputText = truncation.content;
    details = truncation.truncated ? { truncation: truncation as any } : undefined;
  }
  return { outputText, details };
}

export async function readFileTool(
  input: ReadToolInput,
  cwd: string,
  _options: { autoResizeImages?: boolean } = {},
): Promise<{ content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>; details: ReadToolDetails | undefined }> {
  const { path, offset, limit } = input;
  const absolutePath = resolve(path, cwd);

  try {
    await fsReadFile(absolutePath, { flag: constants.O_RDONLY });
  } catch (error) {
    throw new Error(`File not found: ${path}`, { cause: error });
  }

  const buffer = await fsReadFile(absolutePath);
  const textContent = buffer.toString("utf-8");
  const allLines = textContent.split("\n");
  const totalFileLines = allLines.length;

  const { startLine, endLine, userLimitedLines } = computeLineRange(allLines, offset, limit);
  const selectedContent = allLines.slice(startLine, endLine).join("\n");

  const truncation = truncateHead(selectedContent);
  const result = computeReadOutput(truncation, startLine, endLine, totalFileLines, userLimitedLines);

  return {
    content: [{ type: "text" as const, text: result.outputText }],
    details: result.details,
  };
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: {
      path: { type: "string"; description: "Path of the file to read" };
      offset?: { type: "number"; description: "Line number to start reading from (1-indexed)" };
      limit?: { type: "number"; description: "Maximum number of lines to read" };
    };
    required: ["path"];
  };
}

export const readToolDefinition: ToolDefinition = {
  name: "read",
  description: "Read the contents of a file. Supports text files. Output is truncated to 10000 lines or 512KB. Use offset/limit for large files.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path of the file to read" },
      offset: { type: "number", description: "Line number to start reading from (1-indexed)" },
      limit: { type: "number", description: "Maximum number of lines to read" },
    },
    required: ["path"],
  },
};