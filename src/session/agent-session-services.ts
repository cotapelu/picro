// SPDX-License-Identifier: Apache-2.0

/**
 * AgentSessionServices - Cwd-bound runtime services
 *
 * Provides all cwd-bound services needed by AgentSession
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

import { AuthStorage } from "./auth-storage.js";
import { SettingsManager } from "../runtime/settings-manager.js";
import { DefaultModelRegistry } from "./model-registry.js";
import { DefaultResourceLoader, type LoadExtensionsResult } from "../runtime/resource-loader.js";
import { SessionManager } from "../session/session-manager.js";
import { Agent } from "../agent/agent.js";
import { AgentSession } from "../session/agent-session.js";
import { DEFAULT_TOOL_TIMEOUT } from "./defaults.js";
import { ExtensionRunner, createExtensionRuntime } from "../extensions/runner.js";
import type { ToolDefinition, ToolContext } from "../agent/types.js";

import {
  createBashToolDefinition,
} from "../tools/bash-tool.js";
import { createReadToolDefinition } from "../tools/read.js";
import { createWriteToolDefinition } from "../tools/write.js";
import { createEditToolDefinition } from "../tools/edit.js";
import { createLsToolDefinition } from "../tools/ls.js";
import { createGrepToolDefinition } from "../tools/grep-tool.js";
import { createFindToolDefinition } from "../tools/find-tool.js";

import type { Model } from "../llm/index.js";
import { getLogger } from '../observability/logger.js';
const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 30000;
const logger = getLogger('picro');

/**
 * Session start event metadata
 */
export interface SessionStartEvent {
  type: "session_start";
  reason: "startup" | "new" | "resume" | "fork";
  previousSessionFile?: string;
}

/**
 * Non-fatal issues collected while creating services or sessions
 */
export interface AgentSessionRuntimeDiagnostic {
  type: "info" | "warning" | "error";
  message: string;
}

/**
 * Inputs for creating cwd-bound runtime services
 */
export interface CreateAgentSessionServicesOptions {
  cwd: string;
  agentDir?: string;
  authStorage?: AuthStorage;
  settingsManager?: SettingsManager;
  modelRegistry?: DefaultModelRegistry;
  extensionFlagValues?: Map<string, boolean | string>;
  resourceLoader?: DefaultResourceLoader;
  resourceLoaderOptions?: {
    additionalExtensionPaths?: string[];
    additionalSkillPaths?: string[];
    additionalPromptTemplatePaths?: string[];
    additionalThemePaths?: string[];
    noExtensions?: boolean;
    noSkills?: boolean;
    noPromptTemplates?: boolean;
    noThemes?: boolean;
    noContextFiles?: boolean;
    systemPrompt?: string;
    appendSystemPrompt?: string[];
  };
}

/**
 * Inputs for creating an AgentSession from already-created services
 */
export interface CreateAgentSessionFromServicesOptions {
  services: AgentSessionServices;
  sessionManager: SessionManager;
  sessionStartEvent?: SessionStartEvent;
  model?: Model;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  scopedModels?: Array<{ model: Model; thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" }>;
  tools?: string[];
  noTools?: "all" | "builtin";
  /** Exclude only the built-in tools, keeping extension-provided ones. */
  noBuiltinTools?: boolean;
  customTools?: ToolDefinition[];
}

/**
 * Coherent cwd-bound runtime services for one effective session cwd
 */
export interface AgentSessionServices {
  cwd: string;
  agentDir: string;
  sessionDir: string;
  authStorage: AuthStorage;
  settingsManager: SettingsManager;
  modelRegistry: DefaultModelRegistry;
  resourceLoader: DefaultResourceLoader;
  diagnostics: AgentSessionRuntimeDiagnostic[];
  extensionRunner?: any;
}

/** Ensure a directory exists (recursive). */
function ensureDirectory(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

/** Patch missing methods for pi-coding-agent compatibility (backwards compat). */
function patchSettingsCompatMethods(settingsManager: SettingsManager): void {
  const smAny = settingsManager as any;
  // Compat no-op setter: các setting này không có state tương ứng trong
  // SettingsManager hiện tại — giữ nguyên API để code cũ gọi không crash.
  const compatNoop = (): void => { /* intentional no-op setter (backwards compat) */ };
  smAny.getShowHardwareCursor = smAny.getShowHardwareCursor ?? (() => false);
  smAny.setShowHardwareCursor = smAny.setShowHardwareCursor ?? compatNoop;
  smAny.getClearOnShrink = smAny.getClearOnShrink ?? (() => false);
  smAny.setClearOnShrink = smAny.setClearOnShrink ?? compatNoop;
  // Ensure pi-coding-agent settings methods exist (backwards compat)
  smAny.getEditorPaddingX = smAny.getEditorPaddingX ?? (() => 0);
  smAny.setEditorPaddingX = smAny.setEditorPaddingX ?? compatNoop;
  smAny.getAutocompleteMaxVisible = smAny.getAutocompleteMaxVisible ?? (() => 10);
  smAny.setAutocompleteMaxVisible = smAny.setAutocompleteMaxVisible ?? compatNoop;
  smAny.getAutocompleteProvider = smAny.getAutocompleteProvider ?? (() => ({ getOptions: () => [] }));
  smAny.setAutocompleteProvider = smAny.setAutocompleteProvider ?? compatNoop;
  smAny.getAutocompleteSource = smAny.getAutocompleteSource ?? (() => ['builtin']);
  smAny.setAutocompleteSource = smAny.setAutocompleteSource ?? compatNoop;
  smAny.getHttpIdleTimeoutMs = smAny.getHttpIdleTimeoutMs ?? (() => DEFAULT_HTTP_IDLE_TIMEOUT_MS);
  smAny.setHttpIdleTimeoutMs = smAny.setHttpIdleTimeoutMs ?? compatNoop
}

/** Determine session directory + ensure it exists. */
function ensureSessionDir(settingsManager: SettingsManager, agentDir: string): string {
  const sessionDir = settingsManager.getSessionDir() ?? join(agentDir, "sessions");
  if (!existsSync(sessionDir)) {
    mkdirSync(sessionDir, { recursive: true });
  }
  return sessionDir;
}

/**
 * Reload resources + load extensions + register providers/flags.
 * Extensions are optional — mọi lỗi đều degrade về runner rỗng (hành vi cũ).
 */
async function setupExtensionRunner(
  resourceLoader: DefaultResourceLoader,
  modelRegistry: DefaultModelRegistry,
  extensionFlagValues: Map<string, boolean | string> | undefined,
  diagnostics: AgentSessionRuntimeDiagnostic[],
): Promise<any> {
  try {
    await resourceLoader.reload();
    const extensionsResult = resourceLoader.getExtensions();
    const extensionRunner = new ExtensionRunner(extensionsResult.runtime);
    extensionRunner.loadExtensions(extensionsResult);
    registerExtensionProviders(extensionsResult, modelRegistry, diagnostics);
    applyExtensionFlagValues(extensionsResult, extensionFlagValues, diagnostics);
    return extensionRunner;
  } catch (error) {
    // Extensions are optional, so ignore errors
    return new ExtensionRunner(createExtensionRuntime());
  }
}

/** Register providers from extensions; lỗi từng provider → diagnostics, không throw. */
function registerExtensionProviders(
  extensionsResult: LoadExtensionsResult,
  modelRegistry: DefaultModelRegistry,
  diagnostics: AgentSessionRuntimeDiagnostic[],
): void {
  for (const { name, config, extensionPath } of extensionsResult.runtime.pendingProviderRegistrations) {
    try {
      modelRegistry.registerProvider(name, config);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      diagnostics.push({
        type: "error",
        message: `Extension "${extensionPath}" error: ${message}`,
      });
    }
  }
  extensionsResult.runtime.pendingProviderRegistrations = [];
}

/** Apply extension flag values if provided; unknown flags → diagnostics. */
function applyExtensionFlagValues(
  extensionsResult: LoadExtensionsResult,
  extensionFlagValues: Map<string, boolean | string> | undefined,
  diagnostics: AgentSessionRuntimeDiagnostic[],
): void {
  if (!extensionFlagValues) return;
  const registeredFlags = new Map<string, { type: "boolean" | "string" }>();
  for (const ext of extensionsResult.extensions) {
    for (const [name, flag] of ext.flags) {
      registeredFlags.set(name, { type: flag.type });
    }
  }
  for (const [name, value] of extensionFlagValues) {
    const flag = registeredFlags.get(name);
    if (!flag) {
      diagnostics.push({ type: "error", message: `Unknown option: --${name}` });
      continue;
    }
    if (flag.type === "boolean") {
      extensionsResult.runtime.flagValues.set(name, true);
    } else {
      if (typeof value === "string") {
        extensionsResult.runtime.flagValues.set(name, value);
      } else {
        diagnostics.push({ type: "error", message: `Extension flag "--${name}" requires a value` });
      }
    }
  }
}

/** Create resource loader with options (or use the provided one). */
function createResourceLoader(
  options: CreateAgentSessionServicesOptions,
  cwd: string,
  agentDir: string,
  settingsManager: SettingsManager,
): DefaultResourceLoader {
  return options.resourceLoader ?? new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    ...options.resourceLoaderOptions,
  });
}

/**
 * Create cwd-bound runtime services
 */
export async function createAgentSessionServices(
  options: CreateAgentSessionServicesOptions
): Promise<AgentSessionServices> {
  const cwd = options.cwd;
  const agentDir = options.agentDir ?? join(homedir(), ".pi", "agent");

  // Ensure directories exist
  ensureDirectory(agentDir);

  // Create auth storage
  const authStorage = options.authStorage ?? AuthStorage.create(join(agentDir, "auth.json"));

  // Create settings manager + patch compat methods
  const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);
  patchSettingsCompatMethods(settingsManager);

  // Determine session directory
  const sessionDir = ensureSessionDir(settingsManager, agentDir);

  // Create model registry
  const modelRegistry = options.modelRegistry ?? new DefaultModelRegistry(authStorage);

  // Create resource loader
  const resourceLoader = createResourceLoader(options, cwd, agentDir, settingsManager);

  const diagnostics: AgentSessionRuntimeDiagnostic[] = [];

  // Reload resources and set up extensions
  const extensionRunner = await setupExtensionRunner(
    resourceLoader,
    modelRegistry,
    options.extensionFlagValues,
    diagnostics,
  );

  return {
    cwd,
    agentDir,
    sessionDir,
    authStorage,
    settingsManager,
    modelRegistry,
    resourceLoader,
    diagnostics,
    extensionRunner,
  };
}

/**
 * Wrap built-in tool's execute method as handler
 */
function wrapBuiltinTool(tool: any): ToolDefinition {
  // Tools may expose their JSON schema as `parameters` (current convention) or
  // `schema` (older tools). Normalising here keeps both working; without it a
  // tool that only has `schema` would advertise `parameters: {}` to the model.
  const parameters = tool.parameters ?? tool.schema;
  // Determine handler: use tool.handler if present, else if tool.execute exists, wrap it.
  let handler;
  if (tool.handler) {
    handler = tool.handler;
  } else if (tool.execute) {
    handler = async (args: Record<string, unknown>, context: ToolContext) => {
      const result = await tool.execute(args, context.signal);
      // Unwrap Result<T, E> returned by tools built under AGENTS.md discipline.
      // Non-Result tools (e.g. read) pass through unchanged.
      if (result && typeof result === 'object' && 'ok' in result) {
        if (!result.ok) {
          throw new Error((result as any).error?.message ?? 'Tool execution failed');
        }
        return (result as any).value;
      }
      return result;
    };
  } else {
    throw new Error(`Tool ${tool.name} has no handler or execute method`);
  }

  const def: ToolDefinition = {
    name: tool.name,
    description: tool.description,
    parameters,
    handler,
  };
  // Preserve optional fields if present
  if (tool.promptSnippet) def.promptSnippet = tool.promptSnippet;
  if (tool.promptGuides) def.promptGuides = tool.promptGuides;
  if (tool.label) def.label = tool.label;
  if (tool.executionMode) def.executionMode = tool.executionMode;
  if (tool.readOnly !== undefined) def.readOnly = tool.readOnly;
  return def;
}

/** Default model từ settings (undefined nếu chưa cấu hình — không throw). */
function resolveDefaultModel(services: AgentSessionServices): Model | undefined {
  const defaultProvider = services.settingsManager.getDefaultProvider();
  const defaultModelId = services.settingsManager.getDefaultModel();
  if (!defaultProvider || !defaultModelId) return undefined;
  return services.modelRegistry.find(defaultProvider, defaultModelId);
}

/**
 * Built-in tools wrapped as ToolDefinition.
 * "--no-builtin-tools" used to be parsed and then ignored, so the flag looked
 * like it worked while the agent still ran with every built-in tool enabled.
 */
function buildBuiltinToolDefinitions(cwd: string, skipBuiltins: boolean): ToolDefinition[] {
  if (skipBuiltins) return [];
  return [
    wrapBuiltinTool(createBashToolDefinition(cwd)),
    wrapBuiltinTool(createReadToolDefinition(cwd)),
    wrapBuiltinTool(createWriteToolDefinition(cwd)),
    wrapBuiltinTool(createEditToolDefinition(cwd)),
    wrapBuiltinTool(createLsToolDefinition(cwd)),
    // grep/find were ported but never registered (their functions take
    // (input, cwd) while the agent expects createXToolDefinition(cwd)), so
    // the built-in tool list advertised two tools the model could not call.
    wrapBuiltinTool(createGrepToolDefinition(cwd)),
    wrapBuiltinTool(createFindToolDefinition(cwd)),
  ];
}

/** Agent cấu hình mặc định (model có thể undefined; customTools đăng ký sau). */
function createConfiguredAgent(builtInTools: ToolDefinition[]): Agent {
  return new Agent(undefined, builtInTools, {
    maxRounds: 10000, // Effectively unlimited - LLM decides when to stop
    verbose: false,
    toolTimeout: DEFAULT_TOOL_TIMEOUT,
    cacheResults: true,
    toolExecutionStrategy: "parallel",
    loopStrategy: 'simple', // Use simple strategy: no ReAct prompting, direct tool calls
    // contextBuilder limits are intentionally omitted: they must come from the
    // model (contextWindow / maxTokens) via Agent.setModel(), not a hardcode.
    contextBuilder: {
      minMessages: 5,
    },
    executor: {
      timeout: DEFAULT_TOOL_TIMEOUT,
      cacheEnabled: true,
      toolExecutionStrategy: "parallel",
    },
    debug: false,
  });
}

/** Restore existing session messages into agent state for continuity. */
function restoreSessionHistory(session: AgentSession, sessionManager: SessionManager): void {
  const sessionContext = sessionManager.buildSessionContext();
  if (sessionContext.messages.length > 0) {
    // Set agent runner's history to the existing messages
    (session.agent as any).runner.state.history = sessionContext.messages;
  }
}

/** Set initial model; auth errors are tolerated (interactive mode sets model later). */
async function applyInitialModel(session: AgentSession, resolvedModel: Model): Promise<void> {
  try {
    await session.setModel(resolvedModel);
  } catch (error) {
    // If model auth not configured, that's ok for interactive mode
    // The user can set model later after logging in
    logger.warn(`Warning: Could not set initial model ${resolvedModel.provider}/${resolvedModel.id}:`, { error: error instanceof Error ? error.message : error });
  }
}

/**
 * Create an AgentSession from previously created services
 */
export async function createAgentSessionFromServices(
  options: CreateAgentSessionFromServicesOptions
): Promise<AgentSession> {
  const { services, sessionManager, model, scopedModels, noTools, noBuiltinTools, customTools } = options;
  const cwd = sessionManager.getCwd();

  // Determine model to use (can be undefined for interactive mode)
  const resolvedModel = model ?? resolveDefaultModel(services);

  // Build tool definitions - convert built-in tools to ToolDefinition format
  const skipBuiltins = noTools === "all" || noBuiltinTools === true;
  const builtInTools = buildBuiltinToolDefinitions(cwd, skipBuiltins);

  // Create Agent with built-in tools only (model can be undefined)
  // AgentSession will register customTools separately
  const agent = createConfiguredAgent(builtInTools);

  // Create AgentSession - it will add customTools to agent via _registerTools
  const session = new AgentSession({
    agent,
    sessionManager,
    settingsManager: services.settingsManager,
    cwd: services.cwd,
    resourceLoader: services.resourceLoader,
    modelRegistry: services.modelRegistry,
    scopedModels,
    customTools,
    extensionRunner: services.extensionRunner,
  });

  // Set initial model only if we have one
  if (resolvedModel) {
    await applyInitialModel(session, resolvedModel);
  }

  // Set default thinking level from settings
  const defaultThinkingLevel = services.settingsManager.getDefaultThinkingLevel();
  if (defaultThinkingLevel) {
    session.setThinkingLevel(defaultThinkingLevel);
  }

  // Restore existing session messages into agent state for continuity
  restoreSessionHistory(session, sessionManager);

  return session;
}
