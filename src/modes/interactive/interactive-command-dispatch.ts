// SPDX-License-Identifier: Apache-2.0

/**
 * Command dispatch table builder — extracted from interactive-controller-base.ts
 * (iteration 131 slice 6b — God Object split). The table maps slash-command ids
 * to the handler functions in interactive-commands-{session,config,io}.ts. Base
 * assigns `this.commandDispatch = buildCommandDispatch(this._cmdDeps)` in the
 * ctor (after the _cmdDeps bag is wired); runCommand looks up + invokes it.
 */
import type { CommandDeps } from './interactive-commands-deps.js';
import {
  handleTree, handleFork, handleTrust, handleResume, handleNew, handleDelete,
  handleSessions, handleCompactCommand, handleReloadCommand,
} from './interactive-commands-session.js';
import {
  handleThinking, handleScopedModels, handleChangelog, handleSettings, handleModel,
  handleTheme, handleTools, handleNameCommand,
} from './interactive-commands-config.js';
import {
  handleQuitExit, handleLoginLogout, handleHelp, handleCopy, handleClone, handleClear,
  handleHistory, showHotkeys, showDebugInfo, handleExportCommand, handleImportCommand,
  handleBugReportCommand, handleShareCommand,
} from './interactive-commands-io.js';

export type CommandDispatchTable = Record<string, (args?: string) => Promise<void> | void>;

export function buildCommandDispatch(deps: CommandDeps): CommandDispatchTable {
  return {
    quit: () => handleQuitExit(deps),
    exit: () => handleQuitExit(deps),
    tree: () => handleTree(deps),
    fork: () => handleFork(deps),
    trust: () => handleTrust(deps),
    login: () => handleLoginLogout(deps, 'login'),
    logout: () => handleLoginLogout(deps, 'logout'),
    name: (args) => handleNameCommand(deps, args),
    session: (args) => handleNameCommand(deps, args),
    hotkeys: () => showHotkeys(deps),
    debug: () => showDebugInfo(deps),
    export: (args) => handleExportCommand(deps, args),
    import: (args) => handleImportCommand(deps, args),
    compact: (args) => handleCompactCommand(deps, args),
    reload: () => handleReloadCommand(deps),
    thinking: (args) => handleThinking(deps, args),
    help: () => handleHelp(deps),
    copy: (args) => handleCopy(deps, args),
    clone: () => handleClone(deps),
    delete: () => handleDelete(deps),
    share: () => handleShareCommand(deps),
    bug: (args) => handleBugReportCommand(deps, args),
    'scoped-models': () => handleScopedModels(deps),
    changelog: () => handleChangelog(deps),
    resume: () => handleResume(deps),
    new: () => handleNew(deps),
    settings: () => handleSettings(deps),
    model: (args) => handleModel(deps, args),
    sessions: (args) => handleSessions(deps, args),
    clear: () => handleClear(deps),
    history: () => handleHistory(deps),
    theme: (args) => handleTheme(deps, args),
    tools: (args) => handleTools(deps, args),
  };
}
