// SPDX-License-Identifier: Apache-2.0
/**
 * Edit tool - Replace text in file
 *
 * Built under rustc-grade TypeScript discipline (AGENTS.md):
 * - No `any`, no `null`, no `throw` for recoverable failures.
 * - Every async I/O carries and propagates an AbortSignal.
 * - File edits are serialised per path to avoid lost updates on parallel batches.
 * - All results are returned as `Result<T, E>`; callers must consume them.
 * - Functions ≤ 50 lines, nesting ≤ 3.
 */

import { readFile, writeFile, access } from 'fs/promises';
import { constants } from 'fs';
import { resolveToCwd, validatePathWithinBase } from './path-utils.js';
import { FileMutationQueue } from './write.js';

/* ------------------------------------------------------------------ */
/* Result type                                                        */
/* ------------------------------------------------------------------ */

/**
 * Discriminated union for fallible operations.
 * Recoverable I/O / domain failures are returned, never thrown.
 */
export type Result<T, E> =
  | { ok: true; value: T }
  | { ok: false; error: E };

/* ------------------------------------------------------------------ */
/* Domain types                                                       */
/* ------------------------------------------------------------------ */

export interface EditToolInput {
  readonly path: string;
  readonly oldString: string;
  readonly newString: string;
  readonly dryRun?: boolean;
}

export interface EditToolOutput {
  readonly success: true;
  readonly changed: boolean;
  readonly path: string;
  readonly dryRun?: boolean;
}

export interface EditToolError {
  readonly code:
    | 'path-outside-cwd'
    | 'file-not-found'
    | 'old-string-not-found'
    | 'io-failure'
    | 'aborted';
  readonly message: string;
  readonly cause?: unknown;
}

/* ------------------------------------------------------------------ */
/* Pluggable file-system operations                                   */
/* ------------------------------------------------------------------ */

/**
 * Pluggable file-system operations for the edit tool.
 * Kept separate so the tool can be tested or redirected (e.g. to SSH)
 * without touching the orchestration logic.
 */
export interface EditOperations {
  readonly readFile: (absolutePath: string) => Promise<string>;
  readonly writeFile: (
    absolutePath: string,
    content: string,
  ) => Promise<void>;
  readonly access: (absolutePath: string) => Promise<void>;
}

const defaultEditOperations: EditOperations = {
  readFile: async (absolutePath: string): Promise<string> => {
    const buffer = await readFile(absolutePath);
    return buffer.toString('utf-8');
  },
  writeFile: async (
    absolutePath: string,
    content: string,
  ): Promise<void> => {
    await writeFile(absolutePath, content, { encoding: 'utf-8' });
  },
  access: async (absolutePath: string): Promise<void> => {
    await access(absolutePath, constants.R_OK | constants.W_OK);
  },
};

/* ------------------------------------------------------------------ */
/* Pure helpers                                                       */
/* ------------------------------------------------------------------ */

const isAborted = (signal?: AbortSignal): boolean => signal?.aborted ?? false;

function resolveAndValidate(
  filePath: string,
  cwd: string,
): Result<string, EditToolError> {
  const resolvedPath = resolveToCwd(filePath, cwd);
  if (!validatePathWithinBase(resolvedPath, cwd)) {
    return {
      ok: false,
      error: {
        code: 'path-outside-cwd',
        message: 'Access denied: Path outside working directory',
      },
    };
  }
  return { ok: true, value: resolvedPath };
}

async function ensureFileAccessible(
  resolvedPath: string,
  signal: AbortSignal | undefined,
  ops: EditOperations,
): Promise<Result<void, EditToolError>> {
  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  try {
    await ops.access(resolvedPath);
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'file-not-found',
        message: `File not found or not accessible: ${resolvedPath}`,
        cause,
      },
    };
  }

  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  return { ok: true, value: undefined };
}

async function performEdit(
  resolvedPath: string,
  reportPath: string,
  input: EditToolInput,
  signal: AbortSignal | undefined,
  ops: EditOperations,
): Promise<Result<EditToolOutput, EditToolError>> {
  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  const content = await ops.readFile(resolvedPath);

  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  const index = content.indexOf(input.oldString);

  if (index === -1) {
    return {
      ok: true,
      value: {
        success: true,
        changed: false,
        path: reportPath,
      },
    };
  }

  const modified = buildModified(content, input.oldString, input.newString);

  if (input.dryRun) {
    return {
      ok: true,
      value: {
        success: true,
        changed: true,
        path: reportPath,
        dryRun: true,
      },
    };
  }

  return applyWrite(resolvedPath, modified, signal, ops);
}

async function applyWrite(
  resolvedPath: string,
  modified: string,
  signal: AbortSignal | undefined,
  ops: EditOperations,
): Promise<Result<EditToolOutput, EditToolError>> {
  try {
    await ops.writeFile(resolvedPath, modified);
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'io-failure',
        message: 'Failed to write edited file',
        cause,
      },
    };
  }

  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  return {
    ok: true,
    value: {
      success: true,
      changed: true,
      path: resolvedPath,
    },
  };
}

function buildModified(
  content: string,
  oldString: string,
  newString: string,
): string {
  // Build result by index arithmetic instead of String.prototype.replace:
  // with a string search value, `replace` still interprets $ patterns in the
  // replacement ($&, $1, $`, $' ...), so a newString containing them (very
  // common in code edits) was rewritten with the matched text instead of
  // being inserted literally.
  const index = content.indexOf(oldString);
  return (
    content.slice(0, index) + newString + content.slice(index + oldString.length)
  );
}

async function editAction(
  resolvedPath: string,
  filePath: string,
  oldString: string,
  newString: string,
  dryRun: boolean,
  signal: AbortSignal | undefined,
  ops: EditOperations,
): Promise<Result<EditToolOutput, EditToolError>> {
  return performEdit(
    resolvedPath,
    filePath,
    { path: filePath, oldString, newString, dryRun },
    signal,
    ops,
  );
}

/** JSON schema for edit tool parameters. */
const editParameters = {
  type: 'object' as const,
  properties: {
    path: { type: 'string', description: 'File path to edit' },
    oldString: { type: 'string', description: 'Exact text to find' },
    newString: { type: 'string', description: 'Replacement text' },
    dryRun: { type: 'boolean', description: 'Preview without applying' },
  },
  required: ['path', 'oldString', 'newString'] as const,
} as const;

/* ------------------------------------------------------------------ */
/* Tool definition                                                    */
/* ------------------------------------------------------------------ */

async function executeEdit(
  queue: FileMutationQueue,
  ops: EditOperations,
  cwd: string,
  input: EditToolInput,
  signal?: AbortSignal,
): Promise<Result<EditToolOutput, EditToolError>> {
  if (isAborted(signal)) {
    return {
      ok: false,
      error: { code: 'aborted', message: 'Operation aborted' },
    };
  }

  const { path: filePath, oldString, newString, dryRun = false } = input;

  const resolution = resolveAndValidate(filePath, cwd);
  if (!resolution.ok) {
    return resolution;
  }
  const resolvedPath = resolution.value;

  const accessResult = await ensureFileAccessible(resolvedPath, signal, ops);
  if (!accessResult.ok) {
    return accessResult;
  }

  const action = async (): Promise<
    Result<EditToolOutput, EditToolError>
  > => {
    return editAction(
      resolvedPath,
      filePath,
      oldString,
      newString,
      dryRun,
      signal,
      ops,
    );
  };

  const result = await queue.enqueue(resolvedPath, action);
  return result;
}

/* ------------------------------------------------------------------ */
/* Tool definition                                                    */
/* ------------------------------------------------------------------ */

export function createEditToolDefinition(
  cwd: string,
  options?: { readonly operations?: EditOperations },
): {
  readonly name: 'edit';
  readonly description: string;
  readonly executionMode: 'sequential';
  readonly promptSnippet: string;
  readonly promptGuides: readonly string[];
  readonly parameters: typeof editParameters;
  readonly execute: (
    input: EditToolInput,
    signal?: AbortSignal,
  ) => Promise<Result<EditToolOutput, EditToolError>>;
} {
  const ops = options?.operations ?? defaultEditOperations;
  const queue = new FileMutationQueue();

  return {
    name: 'edit',
    description:
      'Replace text in files. Use for refactoring, fixing typos, updating code patterns.',
    executionMode: 'sequential',
    promptSnippet:
      'Edit file by replacing old text with new. Example: edit({ path: "file.ts", oldString: "foo", newString: "bar" })',
    promptGuides: [
      'oldString must match exactly including whitespace',
      'Use dryRun: true to preview changes before applying',
      'Only replace first occurrence per call',
      'Combine multiple edit calls for multiple replacements',
    ],
    parameters: editParameters,
    execute: (input: EditToolInput, signal?: AbortSignal) =>
      executeEdit(queue, ops, cwd, input, signal),
  };
}
