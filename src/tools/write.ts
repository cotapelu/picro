// SPDX-License-Identifier: Apache-2.0
/**
 * Write tool - Write content to file
 *
 * Built under rustc-grade TypeScript discipline (AGENTS.md):
 * - No `any`, no `null`, no `throw` for recoverable failures.
 * - Every async I/O carries and propagates an AbortSignal.
 * - File writes are serialised per path to avoid lost updates on parallel batches.
 * - All results are returned as `Result<T, E>`; callers must consume them.
 * - Functions ≤ 50 lines, nesting ≤ 3.
 */

import { mkdir, writeFile } from 'fs/promises';
import { dirname } from 'path';
import { resolveToCwd, validatePathWithinBase } from './path-utils.js';

/* ------------------------------------------------------------------ */
/* File mutation queue                                                */
/* ------------------------------------------------------------------ */

/**
 * Serialises file mutations per absolute path so concurrent writes to
 * the same file cannot overwrite each other (lost update).
 */
export class FileMutationQueue {
  private readonly locks = new Map<string, Promise<unknown>>();

  enqueue<T, E>(
    absolutePath: string,
    action: () => Promise<Result<T, E>>,
  ): Promise<Result<T, E>> {
    const previous = this.locks.get(absolutePath) ?? Promise.resolve();
    const recovered = previous.catch(() => undefined);
    const next = recovered.then(() => action());
    this.locks.set(absolutePath, next);
    return next;
  }
}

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

export interface WriteToolInput {
  readonly path: string;
  readonly content: string;
  readonly append?: boolean;
  readonly createDirs?: boolean;
}

export interface WriteToolOutput {
  readonly success: true;
  readonly path: string;
  readonly bytesWritten: number;
}

export interface WriteToolError {
  readonly code: 'path-outside-cwd' | 'io-failure' | 'aborted';
  readonly message: string;
  readonly cause?: unknown;
}

/* ------------------------------------------------------------------ */
/* Pluggable file-system operations                                   */
/* ------------------------------------------------------------------ */

/**
 * Pluggable file-system operations for the write tool.
 * Kept separate so the tool can be tested or redirected (e.g. to SSH)
 * without touching the orchestration logic.
 */
export interface WriteOperations {
  readonly mkdir: (dir: string) => Promise<void>;
  readonly writeFile: (
    absolutePath: string,
    content: string,
    flag: 'w' | 'a',
  ) => Promise<void>;
}

const defaultWriteOperations: WriteOperations = {
  mkdir: async (dir: string): Promise<void> => {
    await mkdir(dir, { recursive: true });
  },
  writeFile: async (
    absolutePath: string,
    content: string,
    flag: 'w' | 'a',
  ): Promise<void> => {
    await writeFile(absolutePath, content, { flag, encoding: 'utf8' });
  },
};

/* ------------------------------------------------------------------ */
/* Pure helpers                                                       */
/* ------------------------------------------------------------------ */

const isAborted = (signal?: AbortSignal): boolean => signal?.aborted ?? false;

function resolveAndValidate(
  filePath: string,
  cwd: string,
): Result<string, WriteToolError> {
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

async function createDirectories(
  dir: string,
  signal: AbortSignal | undefined,
  ops: WriteOperations,
): Promise<Result<void, WriteToolError>> {
  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  // Idempotent: no pre-check, avoids TOCTOU race.
  try {
    await ops.mkdir(dir);
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'io-failure',
        message: 'Failed to create directories',
        cause,
      },
    };
  }

  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  return { ok: true, value: undefined };
}

async function performWrite(
  resolvedPath: string,
  reportPath: string,
  content: string,
  flag: 'w' | 'a',
  signal: AbortSignal | undefined,
  ops: WriteOperations,
): Promise<Result<WriteToolOutput, WriteToolError>> {
  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  try {
    await ops.writeFile(resolvedPath, content, flag);
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'io-failure',
        message: 'Failed to write file',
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
      path: reportPath,
      bytesWritten: Buffer.byteLength(content, 'utf8'),
    },
  };
}

async function writeAction(
  resolvedPath: string,
  filePath: string,
  content: string,
  flag: 'w' | 'a',
  createDirs: boolean,
  signal: AbortSignal | undefined,
  ops: WriteOperations,
): Promise<Result<WriteToolOutput, WriteToolError>> {
  if (isAborted(signal)) {
    return { ok: false, error: { code: 'aborted', message: 'Operation aborted' } };
  }

  if (createDirs) {
    const dir = dirname(resolvedPath);
    const mkdirResult = await createDirectories(dir, signal, ops);
    if (!mkdirResult.ok) {
      return mkdirResult;
    }
  }

  return performWrite(resolvedPath, filePath, content, flag, signal, ops);
}

/** JSON schema for write tool parameters. */
const writeParameters = {
  type: 'object' as const,
  properties: {
    path: { type: 'string', description: 'File path to write' },
    content: { type: 'string', description: 'Content to write' },
    append: { type: 'boolean', description: 'Append instead of overwrite' },
    createDirs: { type: 'boolean', description: 'Create parent directories if missing' },
  },
  required: ['path', 'content'] as const,
} as const;

/* ------------------------------------------------------------------ */
/* Tool definition                                                    */
/* ------------------------------------------------------------------ */

async function executeWrite(
  queue: FileMutationQueue,
  ops: WriteOperations,
  cwd: string,
  input: WriteToolInput,
  signal?: AbortSignal,
): Promise<Result<WriteToolOutput, WriteToolError>> {
  if (isAborted(signal)) {
    return {
      ok: false,
      error: { code: 'aborted', message: 'Operation aborted' },
    };
  }

  const { path: filePath, content, append = false, createDirs = true } = input;

  const resolution = resolveAndValidate(filePath, cwd);
  if (!resolution.ok) {
    return resolution;
  }
  const resolvedPath = resolution.value;

  const flag = append ? 'a' : 'w';

  const action = async (): Promise<
    Result<WriteToolOutput, WriteToolError>
  > => {
    return writeAction(
      resolvedPath,
      filePath,
      content,
      flag,
      createDirs,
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

export function createWriteToolDefinition(
  cwd: string,
  options?: { readonly operations?: WriteOperations },
): {
  readonly name: 'write';
  readonly description: string;
  readonly executionMode: 'sequential';
  readonly promptSnippet: string;
  readonly promptGuides: readonly string[];
  readonly parameters: typeof writeParameters;
  readonly execute: (
    input: WriteToolInput,
    signal?: AbortSignal,
  ) => Promise<Result<WriteToolOutput, WriteToolError>>;
} {
  const ops = options?.operations ?? defaultWriteOperations;
  const queue = new FileMutationQueue();

  return {
    name: 'write',
    description:
      'Create or overwrite files. Use for new files, updating existing files, or appending content.',
    executionMode: 'sequential',
    promptSnippet:
      'Write text to a file. Example: write({ path: "newFile.txt", content: "Hello World" })',
    promptGuides: [
      'Creates parent directories automatically (createDirs: true by default)',
      'Use append: true to add to end of file without overwriting',
      'Always use UTF-8 encoding',
    ],
    parameters: writeParameters,
    execute: (input: WriteToolInput, signal?: AbortSignal) =>
      executeWrite(queue, ops, cwd, input, signal),
  };
}
