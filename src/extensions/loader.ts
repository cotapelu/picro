// SPDX-License-Identifier: Apache-2.0

/**
 * Extensions Loader - Load extensions from file system
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Extension, ExtensionFactory, ExtensionContext, ExtensionRuntime, LoadExtensionsResult } from "./types.js";
import { createExtensionRuntime } from "./runner.js";
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

/**
 * Load extensions from paths
 */
export async function loadExtensions(
  paths: string[],
  cwd: string,
  eventBus?: any
): Promise<LoadExtensionsResult> {
  const extensions: Extension[] = [];
  const errors: Array<{ path: string; error: string }> = [];
  const runtime = createExtensionRuntime();
  await collectLoadOutcomes(paths, cwd, eventBus, runtime, extensions, errors);

  // Detect collisions across loaded extensions
  errors.push(...detectDuplicateNames(extensions));

  return { extensions, errors, runtime };
}

async function collectLoadOutcomes(
  paths: string[],
  cwd: string,
  eventBus: any,
  runtime: ExtensionRuntime,
  extensions: Extension[],
  errors: Array<{ path: string; error: string }>,
): Promise<void> {
  for (const path of paths) {
    const outcome = await tryLoadExtension(path, cwd, eventBus, runtime);
    if (outcome.extension !== null) {
      extensions.push(outcome.extension);
    }
    if (outcome.error !== null) {
      errors.push({ path, error: outcome.error });
    }
  }
}

interface LoadOutcome {
  extension: Extension | null;
  error: string | null;
}

async function tryLoadExtension(
  path: string,
  cwd: string,
  eventBus: any,
  runtime: ExtensionRuntime,
): Promise<LoadOutcome> {
  try {
    const extension = await loadExtension(path, cwd, eventBus, runtime);
    return { extension: extension ?? null, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { extension: null, error: message };
  }
}

/** Thu phát báo trùng tên extension/tool/command giữa các extension đã load. */
function detectDuplicateNames(extensions: Extension[]): Array<{ path: string; error: string }> {
  const errors: Array<{ path: string; error: string }> = [];
  const extensionNames = new Set<string>();
  const toolNames = new Set<string>();
  const commandNames = new Set<string>();
  collectDuplicateNames(extensions, extensionNames, toolNames, commandNames, errors);
  return errors;
}

function collectDuplicateNames(
  extensions: Extension[],
  extensionNames: Set<string>,
  toolNames: Set<string>,
  commandNames: Set<string>,
  errors: Array<{ path: string; error: string }>,
): void {
  for (const ext of extensions) {
    detectDuplicateName(extensionNames, ext.name, ext.path, 'extension', errors);
    for (const [toolName] of ext.tools) {
      detectDuplicateName(toolNames, toolName, ext.path, 'tool', errors);
    }
    for (const [cmdName] of ext.commands) {
      detectDuplicateName(commandNames, cmdName, ext.path, 'command', errors);
    }
  }
}

function detectDuplicateName(
  names: Set<string>,
  name: string,
  path: string,
  kind: 'extension' | 'tool' | 'command',
  errors: Array<{ path: string; error: string }>,
): void {
  if (names.has(name)) {
    const what = `${kind} name`;
    errors.push({ path, error: `Duplicate ${what}: ${name}` });
  } else {
    names.add(name);
  }
}

/**
 * Load a single extension
 */
export async function loadExtension(
  path: string,
  cwd: string,
  _eventBus: any,
  runtime: ExtensionRuntime
): Promise<Extension | null> {
  const resolvedPath = resolve(cwd, path);
  if (!existsSync(resolvedPath)) {
    throw new Error(`Extension path does not exist: ${resolvedPath}`);
  }
  const location = await resolveExtensionLocation(resolvedPath);
  const module = await loadExtensionModule(location.extensionPath);
  const factory = getExtensionFactory(module);
  const context = createExtensionContext(location.extensionDir, cwd, path, runtime);
  return instantiateExtension(factory, context);
}

function getExtensionFactory(module: any): any {
  const factory = module.default || module.extension || module;
  if (!factory) {
    throw new Error("Extension must export a default factory function");
  }
  return factory;
}

async function instantiateExtension(factory: any, context: ExtensionContext): Promise<Extension> {
  if (typeof factory === "function") {
    return await factory(context);
  }
  return factory;
}

interface ResolvedExtensionLocation {
  extensionPath: string;
  extensionDir: string;
}

async function resolveExtensionLocation(resolvedPath: string): Promise<ResolvedExtensionLocation> {
  const stats = await import("node:fs").then(fs => fs.statSync(resolvedPath));

  if (!stats.isDirectory()) {
    return {
      extensionPath: resolvedPath,
      extensionDir: resolvedPath.endsWith(".js") ? resolve(resolvedPath, "..") : resolvedPath,
    };
  }

  // Resolve the real entry point (package.json "pi.extensions", index.ts,
  // index.js). Without this, a directory was imported verbatim, which either
  // failed with "Cannot find module '<dir>'" or - for the documented dev
  // layout that ships only index.ts - silently could not be loaded at all.
  const entries = resolveExtensionEntries(resolvedPath);
  if (!entries || entries.length === 0) {
    throw new Error(
      `No extension entry point found in ${resolvedPath} ` +
      `(expected index.ts, index.js or package.json "pi.extensions")`
    );
  }
  const firstEntry = entries[0];
  if (firstEntry === undefined) {
    throw new Error(`No extension entry point found in ${resolvedPath}`);
  }
  return { extensionPath: firstEntry, extensionDir: resolvedPath };
}

async function loadExtensionModule(extensionPath: string): Promise<any> {
  try {
    // Try dynamic import
    return await import(extensionPath);
  } catch (error) {
    throw new Error(
      `Failed to load extension: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function createExtensionContext(extensionDir: string, cwd: string, path: string, runtime: ExtensionRuntime): ExtensionContext {
  return {
    extensionDir,
    cwd,
    api: createExtensionAPI(runtime),
    log: {
      info: (msg: string) => logger.info(`[${path}] ${msg}`),
      warn: (msg: string) => logger.warn(`[${path}] ${msg}`),
      error: (msg: string) => logger.error(`[${path}] ${msg}`),
    },
  };
}

/**
 * Load extension from factory
 */
export async function loadExtensionFromFactory(
  factory: ExtensionFactory,
  cwd: string,
  _eventBus: any,
  runtime: ExtensionRuntime,
  path: string
): Promise<Extension> {
  const context: ExtensionContext = {
    extensionDir: path,
    cwd,
    api: createExtensionAPI(runtime),
    log: {
      info: (msg: string) => logger.info(`[${path}] ${msg}`),
      warn: (msg: string) => logger.warn(`[${path}] ${msg}`),
      error: (msg: string) => logger.error(`[${path}] ${msg}`),
    },
  };
  
  return factory(context);
}

/**
 * Create extension API.
 *
 * F-19 (AUDIT.md): surface đã khai báo ở ExtensionAPI (types.ts) nhưng chưa
 * implement — trả `{}` khiến extension gọi api.foo(...) crash "foo is not a
 * function" không nói rõ nguyên nhân. Proxy: member CHƯA từng được gán →
 * hàm throw lỗi rõ ràng khi gọi (nêu lý do + điểm phải quyết định); member
 * đã gán (set trap — API thật tương lai / property riêng của extension)
 * → trả nguyên văn (test "extensible plain object" giữ nguyên hành vi).
 * `then` và symbol protocol → undefined (không bị coi là thenable/inspect).
 * API thật = task tiếp theo cần quyết định surface (AUDIT.md F-19).
 */
function createExtensionAPI(_runtime: ExtensionRuntime): any {
  const assigned = new Set<string | symbol>();
  return new Proxy({}, {
    get(_target, prop, receiver) {
      if (assigned.has(prop)) return Reflect.get(_target, prop, receiver);
      if (typeof prop !== "string" || prop === "then") return undefined;
      return () => {
        throw new Error(
          `Extension API "${prop}" is not implemented yet (F-19, AUDIT.md): the ExtensionAPI ` +
          `surface (types.ts) is declared but not wired — this call cannot work. ` +
          `Implement the real API (surface decision pending) or remove the api.${prop} call.`,
        );
      };
    },
    set(_target, prop, value, receiver) {
      assigned.add(prop);
      return Reflect.set(_target, prop, value, receiver);
    },
  });
}

/**
 * Resolve extension entry points from a directory.
 *
 * Checks for:
 * 1. package.json with "pi.extensions" field -> returns declared paths
 * 2. index.ts or index.js -> returns the index file
 *
 * Returns resolved absolute paths or null if no entry points found.
 * Exported because loadExtension() depends on it: discovery and loading must
 * agree on what a directory extension's entry point is.
 */
export function resolveExtensionEntries(dir: string): string[] | null {
  const packageEntries = readPackageJsonEntries(dir);
  if (packageEntries) return packageEntries;

  // Check for index.ts or index.js (prefer .ts for development)
  const indexTs = join(dir, "index.ts");
  const indexJs = join(dir, "index.js");
  if (existsSync(indexTs)) return [indexTs];
  if (existsSync(indexJs)) return [indexJs];
  return null;
}

function readPackageJsonEntries(dir: string): string[] | null {
  const packageJsonPath = join(dir, "package.json");
  if (!existsSync(packageJsonPath)) return null;
  try {
    const content = readFileSync(packageJsonPath, "utf-8");
    const pkg = JSON.parse(content);
    if (!pkg.pi?.extensions?.length) return null;
    return filterExistingEntries(dir, pkg.pi.extensions);
  } catch {
    return null;
  }
}

function filterExistingEntries(dir: string, extPaths: readonly string[]): string[] | null {
  const entries: string[] = [];
  for (const extPath of extPaths) {
    const resolved = resolve(dir, extPath);
    if (existsSync(resolved)) entries.push(resolved);
  }
  return entries.length > 0 ? entries : null;
}

/**
 * Discover and load extensions from standard locations
 */
export async function discoverAndLoadExtensions(options: {
  cwd: string;
  agentDir: string;
  additionalPaths?: string[];
  eventBus?: any;
}): Promise<LoadExtensionsResult> {
  const paths: string[] = [];

  for (const basePath of defaultExtensionPaths(options)) {
    if (!existsSync(basePath)) continue;
    try {
      paths.push(...collectDirPaths(basePath));
    } catch {
      // Ignore errors
    }
  }

  if (options.additionalPaths) {
    for (const additionalPath of options.additionalPaths) {
      paths.push(...collectAdditionalPathPaths(additionalPath, options.cwd));
    }
  }

  return loadExtensions(paths, options.cwd, options.eventBus);
}

function defaultExtensionPaths(options: { cwd: string; agentDir: string }): string[] {
  return [
    join(options.agentDir, "extensions"),
    join(options.cwd, ".pi", "extensions"),
  ];
}

function collectDirPaths(dir: string): string[] {
  const paths: string[] = [];
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      // Resolve extension entry points from directory
      const extEntries = resolveExtensionEntries(join(dir, entry.name));
      if (extEntries) {
        paths.push(...extEntries);
      } else {
        // Fall back: treat directory as extension directly
        paths.push(join(dir, entry.name));
      }
    } else if ((entry.isFile() || entry.isSymbolicLink()) && (entry.name.endsWith('.js') || entry.name.endsWith('.ts'))) {
      // Direct JS/TS file in extensions directory
      paths.push(join(dir, entry.name));
    }
  }
  return paths;
}

function collectAdditionalPathPaths(additionalPath: string, cwd: string): string[] {
  const resolvedPath = resolve(cwd, additionalPath);
  if (!existsSync(resolvedPath)) return [];
  const stats = statSync(resolvedPath);
  if (stats.isDirectory()) {
    const extEntries = resolveExtensionEntries(resolvedPath);
    if (extEntries) return extEntries;
    return collectDirFiles(resolvedPath);
  }
  if (stats.isFile() && (resolvedPath.endsWith('.js') || resolvedPath.endsWith('.ts'))) {
    return [resolvedPath];
  }
  return [];
}

function collectDirFiles(dir: string): string[] {
  const files: string[] = [];
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const file of entries) {
      if ((file.isFile() || file.isSymbolicLink()) && (file.name.endsWith('.js') || file.name.endsWith('.ts'))) {
        files.push(join(dir, file.name));
      }
    }
  } catch {
    // ignore
  }
  return files;
}
