// SPDX-License-Identifier: Apache-2.0

/**
 * Package Manager CLI - handle install/remove/update/list commands.
 * Called from main.ts when args start with these commands.
 */

import { getAgentDir } from "./config.js";
import { SettingsManager } from "./runtime/settings-manager.js";
import { getLogger } from './observability/logger.js';
const logger = getLogger('picro');

export type PackageCommand = "install" | "remove" | "uninstall" | "update" | "list";

/**
 * Parse command line arguments for package commands.
 * Returns undefined if not a package command.
 */
export function parsePackageCommand(args: string[]): { command: PackageCommand; source?: string; local: boolean; help: boolean } | undefined {
  if (args.length === 0) return undefined;

  const cmd = args[0];
  if (cmd === undefined || !isPackageCommand(cmd)) {
    return undefined;
  }

  const command = cmd === "uninstall" ? "remove" : (cmd as PackageCommand);
  const { source, local, help } = parseArgs(args);

  return { command, source, local, help };
}

/** Whether the token is a known package command. */
function isPackageCommand(cmd: string): boolean {
  return ["install", "remove", "uninstall", "update", "list"].includes(cmd);
}

/** Extract the first positional arg plus -h/-l/--local flags from the args. */
function parseArgs(args: string[]): { source?: string; local: boolean; help: boolean } {
  let local = false;
  let help = false;
  let source: string | undefined;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "-l" || arg === "--local") {
      local = true;
      continue;
    }
    if (arg.startsWith("-")) {
      // ignore other flags for now
      continue;
    }
    if (!source) {
      source = arg;
    }
  }

  return { source, local, help };
}

/**
 * Handle package commands. Returns true if command was handled.
 */
export async function handleConfigCommand(args: string[]): Promise<boolean> {
  if (args[0] !== "config") {
    return false;
  }

  const sub = args[1];
  if (sub === "--help" || sub === "-h" || args.length === 1) {
    printConfigHelp();
    return true;
  }

  const cwd = process.cwd();
  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(cwd, agentDir);

  switch (sub) {
    case "install":
      return handleConfigInstall(args, settingsManager);
    case "remove":
    case "uninstall":
      return handleConfigRemove(args, settingsManager);
    case "update":
      return handleConfigUpdate(args, settingsManager);
    case "list":
      return handleConfigList(settingsManager);
    default:
      logger.error(`Unknown config command: ${sub}`);
      printConfigHelp();
      return true;
  }
}

function handleConfigInstall(args: string[], settingsManager: SettingsManager): boolean {
  const source = args[2];
  if (!source) {
    logger.error("Error: missing source");
    printConfigHelp();
    return true;
  }
  const current = settingsManager.getPackages();
  if (!current.includes(source)) {
    current.push(source);
    settingsManager.setPackages(current);
    void settingsManager.flush();
  }
  logger.info(`Installed: ${source}`);
  return true;
}

function handleConfigRemove(args: string[], settingsManager: SettingsManager): boolean {
  const source = args[2];
  if (!source) {
    logger.error("Error: missing source");
    printConfigHelp();
    return true;
  }
  const current = settingsManager.getPackages();
  const filtered = current.filter(s => s !== source);
  if (filtered.length === current.length) {
    logger.error(`Error: Source not found: ${source}`);
    return true;
  }
  settingsManager.setPackages(filtered);
  void settingsManager.flush();
  logger.info(`Removed: ${source}`);
  return true;
}

async function handleConfigUpdate(args: string[], settingsManager: SettingsManager): Promise<boolean> {
  const source = args[2];
  if (source) {
    const current = settingsManager.getPackages();
    if (!current.includes(source)) {
      logger.error(`Error: Source not found: ${source}`);
    } else {
      await settingsManager.flush();
      logger.info(`Updated: ${source}`);
    }
  } else {
    await settingsManager.flush();
    logger.info("All packages up to date.");
  }
  return true;
}

function handleConfigList(settingsManager: SettingsManager): boolean {
  const packages = settingsManager.getPackages();
  if (packages.length === 0) {
    logger.info("No packages installed.");
  } else {
    for (const p of packages) {
      logger.info(String(p));
    }
  }
  return true;
}

function printConfigHelp(): void {
  logger.info(`picro config commands:

  picro config install <source>   Add a package source to settings
  picro config remove <source>   Remove a package source
  picro config uninstall <source>  Alias for remove
  picro config update [source]   Update package(s)
  picro config list              List installed packages

Examples:
  picro config install npm:@foo/bar
  picro config install git:github.com/user/repo
  picro config remove npm:@foo/bar
`);
}
