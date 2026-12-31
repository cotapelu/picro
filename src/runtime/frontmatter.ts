// SPDX-License-Identifier: Apache-2.0
/**
 * Shared YAML frontmatter parsing for SKILL.md and prompt templates.
 *
 * Semantics follow pi-mono's utils/frontmatter.ts, without taking a YAML
 * dependency: the closing "---" fence is located with indexOf so it may sit at
 * EOF with no trailing newline, a BOM and CRLF/CR line endings are normalised
 * away, and a value may span several indented lines.
 *
 * The per-caller copies this replaces all used
 * /^---\n([\s\S]*?)\n---\n([\s\S]*)$/ plus manual "key: value" splitting, which
 * lost the whole frontmatter for files written on Windows, files starting with a
 * BOM, and files whose closing fence ended the file - and collapsed a
 * multi-line value to its block-scalar marker.
 */

const UTF8_BOM = 0xfeff;

/** Drop a leading UTF-8 BOM so the opening fence is recognised. */
export function stripBom(content: string): string {
  return content.charCodeAt(0) === UTF8_BOM ? content.slice(1) : content;
}

/** CRLF/CR (Windows editors) must not hide the "---" fences. */
export function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** Coerce a YAML scalar to the type callers expect (booleans, numbers, text). */
export function parseScalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (isEmptyScalar(value)) return "";
  if (value === "true") return true;
  if (value === "false") return false;
  if (isNumericScalar(value)) return Number(value);
  if (isQuotedScalar(value)) return value.slice(1, -1);
  return value;
}

/** Whether the trimmed value is an empty/null YAML scalar. */
function isEmptyScalar(value: string): boolean {
  return value === "" || value === "~" || value === "null";
}

/** Whether the trimmed value looks like a number. */
function isNumericScalar(value: string): boolean {
  return /^-?\d+$/.test(value) || /^-?\d*\.\d+$/.test(value);
}

/** Whether the trimmed value is a quoted string. */
function isQuotedScalar(value: string): boolean {
  return (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  );
}

/** Check if a line is a continuation of a multi-line scalar value. */
function isContinuationLine(line: string, currentKey: string | null): boolean {
  const indent = line.length - line.trimStart().length;
  const trimmed = line.trim();
  return indent > 0 && currentKey !== null && !/^[-\w"']+:/.test(trimmed);
}

/** Parse a single key: value line from the YAML block. */
function parseKeyValueLine(
  line: string,
  frontmatter: Record<string, string | number | boolean>,
): { currentKey: string | null } {
  const trimmed = line.trim();
  const colonIndex = trimmed.indexOf(":");
  if (colonIndex === -1) {
    return { currentKey: null };
  }

  const key = trimmed.slice(0, colonIndex).trim();
  const rawValue = trimmed.slice(colonIndex + 1).trim();
  // Block scalar markers ("|", "|-", ">", ">-") introduce indented lines.
  if (rawValue === "|" || rawValue === "|-" || rawValue === ">" || rawValue === ">-") {
    frontmatter[key] = "";
    return { currentKey: key };
  }
  frontmatter[key] = parseScalar(rawValue);
  return { currentKey: key };
}

/** Parse the YAML block into key/value pairs. */
function parseYamlBlock(
  yamlBlock: string,
  frontmatter: Record<string, string | number | boolean>,
): void {
  let currentKey: string | null = null;
  for (const line of yamlBlock.split("\n")) {
    if (line.trim() === "") continue;

    if (isContinuationLine(line, currentKey) && currentKey !== null) {
      const previous = String(frontmatter[currentKey] ?? "");
      const trimmed = line.trim();
      frontmatter[currentKey] = previous === "" ? trimmed : `${previous}\n${trimmed}`;
      continue;
    }

    const result = parseKeyValueLine(line, frontmatter);
    currentKey = result.currentKey;
  }
}

/**
 * Parse frontmatter delimited by "---" fences.
 * @returns the parsed key/value pairs and the body with the fences removed.
 */
export function parseFrontmatter<T extends Record<string, unknown> = Record<string, unknown>>(
  content: string,
): { frontmatter: T; body: string } {
  const normalized = normalizeNewlines(stripBom(content));

  if (!normalized.startsWith("---")) {
    return { frontmatter: {} as T, body: normalized };
  }

  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) {
    return { frontmatter: {} as T, body: normalized };
  }

  const yamlBlock = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 4).trim();
  const frontmatter: Record<string, string | number | boolean> = {};

  parseYamlBlock(yamlBlock, frontmatter);

  return { frontmatter: frontmatter as T, body };
}

/** Frontmatter removed, body only. */
export function stripFrontmatter(content: string): string {
  return parseFrontmatter(content).body;
}
