// SPDX-License-Identifier: Apache-2.0

/**
 * AgentSessionRuntime - Owns the current AgentSession plus its cwd-bound services
 *
 * This is the highest-level API for creating and managing agent sessions.
 * It serves as the composition root for the entire agent system.
 */
/* eslint-disable complexity */

import * as fs from "node:fs";

import { AgentSession } from "../session/agent-session.js";
import { createAgentSessionServices, createAgentSessionFromServices, type AgentSessionServices } from "../session/agent-session-services.js";
import { SessionManager, type SessionTreeNode } from "../session/session-manager.js";
import type { Agent } from "../agent/agent.js";
import type { ToolDefinition, ThinkingLevel } from "../agent/types.js";
import type { Model } from "../llm/types.js";
import type { SessionStats, AgentSessionEvent } from "../session/agent-session-types.js";
import type { AuthStorage } from "../session/auth-storage.js";
import type { SettingsManager } from "./settings-manager.js";
import { computeContextUsage, type ContextUsage } from "../utils/context-usage.js";
import { resolveRuntimeModel } from "./agent-session-runtime-model.js";
import { copyTextToClipboard } from "./agent-session-runtime-clipboard.js";
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

import type {
  AgentSessionRuntimeDiagnostic,
  CreateAgentSessionRuntimeFactory,
  CreateAgentSessionRuntimeOptions,
  SessionStartEvent,
} from "./agent-session-runtime-types.js";
export type {
  AgentSessionRuntimeDiagnostic,
  CreateAgentSessionRuntimeFactory,
  CreateAgentSessionRuntimeResult,
  SessionStartEvent,
} from "./agent-session-runtime-types.js";

/**
 * AgentSessionRuntime - The top-level runtime that owns everything
 */
export class AgentSessionRuntime {
  private _agent: Agent;
  private _session: AgentSession;
  private _services: AgentSessionServices;
  private _cwd: string;
  private _disposed = false;
  private _beforeSessionInvalidate?: () => void;
  private _rebindSession?: (sessionPath?: string) => Promise<void>;

  constructor(
    agent: Agent,
    session: AgentSession,
    services: AgentSessionServices
  ) {
    this._agent = agent;
    this._session = session;
    this._services = services;
    this._cwd = services.cwd;
  }

  /**
   * Get the current session (for internal use only)
   */
  get session(): AgentSession { return this._session; }
  /**
   * Get the current services
   */
  get services(): AgentSessionServices { return this._services; }
  /**
   * Get the current working directory
   */
  get cwd(): string { return this._cwd; }
  /**
   * Get current thinking level
   */
  get thinkingLevel(): "off" | "minimal" | "low" | "medium" | "high" | "xhigh" { return this._session.thinkingLevel; }
  /**
   * Set thinking level
   */
  setThinkingLevel(level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh"): void { this._session.setThinkingLevel(level);}
  /**
   * Get current model (may be undefined if not configured)
   */
  get model(): Model | undefined { return this._session.model; }
  /**
   * Get auth storage
   */
  get authStorage(): AuthStorage { return this._services.authStorage; }
  /**
   * Get settings manager
   */
  get settings(): SettingsManager { return this._services.settingsManager; }
  /**
   * Prompt the agent (high-level API)
   */
  async prompt(text: string, options?: { images?: unknown[] }): Promise<void> { return this._session.prompt(text, options); }
  /**
   * Copy text to clipboard
   */
  async copyToClipboard(text: string): Promise<void> { await copyTextToClipboard(text);}
  /**
   * Get diagnostics collected during setup
   */
  get diagnostics(): readonly AgentSessionRuntimeDiagnostic[] { return this._services.diagnostics; }
  /**
   * Get model fallback message if any
   */
  get modelFallbackMessage(): string | undefined { return undefined; }
  // === Delegate session methods ===
  get messages(): Array<{ role: string; content: unknown[] }> { return this._session.messages;}
  get isStreaming(): boolean { return this._session.isStreaming; }
  subscribe(listener: (event: AgentSessionEvent) => void): () => void { return this._session.subscribe(listener);}
  abort(): void { this._session.abort();}
  getSteeringMessages(): readonly string[] { return this._session.getSteeringMessages(); }
  getFollowUpMessages(): readonly string[] { return this._session.getFollowUpMessages(); }
  clearQueue(): { steering: string[]; followUp: string[] } { return this._session.clearQueue();}
  getToolDefinition(name: string): ToolDefinition | undefined { return this._session.getToolDefinition(name); }
  getTools(): Array<{ name: string; description: string; parameters: unknown }> { return this._session.getTools();}
  getActiveTools(): string[] { return this._session.getActiveTools(); }
  setActiveTools(names: string[]): void { this._session.setActiveTools(names);}
  async cycleModel(direction?: "forward" | "backward"): Promise<{ model: Model; thinkingLevel: ThinkingLevel; isScoped: boolean } | undefined> {
    return this._session.cycleModel(direction);
  }

  async setModel(model: Model): Promise<void> { await this._session.setModel(model);}
  setAutoCompactionEnabled(enabled: boolean): void { this._session.setAutoCompactionEnabled(enabled);}
  getContextUsage(): { tokens: number; contextWindow: number; percent: number } | undefined {
    return this._session.getContextUsage();
  }

  /**
   * Context occupancy of the last LLM request. Prefers the token count the
   * provider actually reported (usage.totalTokens); falls back to the
   * ContextBuilder's truncation-aware estimate when the provider does not report
   * usage. Either way this is the last request, NOT a whole-history estimate —
   * see getContextUsage() for the latter.
   */
  getActualContextUsage(): ContextUsage | undefined {
    const contextWindow = this._session.model?.contextWindow ?? 0;
    const agent = this._agent;
    const state = agent?.getRunner?.()?.getState?.();
    // Prefer provider-reported usage; it is the number the request really cost.
    const actual = state?.lastActualTokens;
    if (actual && actual > 0) return computeContextUsage(actual, contextWindow);
    const estimate = state?.lastTokenCount;
    return computeContextUsage(estimate, contextWindow);
  }

  /**
   * Performance tracking statistics (if enabled). Returns null when tracker
   * is not running.
   */
  getPerformanceStats?(): {
    sampleCount: number;
    timeSpanMS: number;
    avgCpuUserMS: number;
    avgCpuSystemMS: number;
    avgRSSMB: number;
    avgHeapUsedMB: number;
    peakRSSMB: number;
    peakHeapUsedMB: number;
  } | null {
    return this._session.getPerformanceStats();
  }

  getTree(): SessionTreeNode[] { return this._session.getTree(); }
  getLeafId(): string | null { return this._session.getLeafId(); }
  async navigateTree(branchId: string, options?: { summarize?: boolean; customInstructions?: string }): Promise<{ cancelled: boolean; selectedText?: string }> {
    return this._session.navigateTree(branchId, options);
  }

  getSessionStats(): SessionStats { return this._session.getSessionStats(); }
  getUserMessagesForForking(): Array<{ entryId: string; text: string }> { return this._session.getUserMessagesForForking();}
  getLastAssistantText(): string | undefined { return this._session.getLastAssistantText(); }
  async compact(): Promise<void> { await this._session.compact();}
  abortCompaction(): void { this._session.abortCompaction();}
  abortRetry(): void { this._session.abortRetry();}
  recordBashResult(command: string, output: string, exitCode: number, cancelled: boolean, truncated: boolean, fullOutputPath?: string, options?: { excludeFromContext?: boolean }): void {
    this._session.recordBashResult(command, output, exitCode, cancelled, truncated, fullOutputPath, options);
  }

  abortBash(): void { this._session.abortBash();}
  get sessionManager(): SessionManager { return this._session.sessionManager; }
  /**
   * Switch to a different session file
   */
  async switchSession(
    sessionPath: string,
    options?: { cwdOverride?: string; withSession?: boolean }
  ): Promise<{ cancelled: boolean }> {
    if (this._disposed) {
      return { cancelled: true };
    }

    if (!fs.existsSync(sessionPath)) {
      logger.error(`Session file not found: ${sessionPath}`);
      return { cancelled: true };
    }

    try {
      // Call rebind handler if set
      if (this._rebindSession) {
        await this._rebindSession(sessionPath);
      }

      const cwd = options?.cwdOverride ?? this._cwd;
      const newSessionManager = SessionManager.open(sessionPath, this._services.sessionDir, cwd);
      
      // Dispose the previous session first: replacing _session without
      // disposing leaked its listeners/subscriptions and left its abort
      // controllers live after every switch.
      this._disposeCurrentSession();
      this._session = await createAgentSessionFromServices({
        services: this._services,
        sessionManager: newSessionManager,
      });

      return { cancelled: false };
    } catch (error) {
      logger.error("Failed to switch session:", { error: error });
      return { cancelled: true };
    }
  }

  /**
   * Create a new session
   */
  async newSession(options?: {
    parentSession?: string;
    setup?: (sessionManager: SessionManager) => Promise<void>;
  }): Promise<{ cancelled: boolean }> {
    if (this._disposed) {
      return { cancelled: true };
    }

    try {
      // Call before invalidate handler if set
      if (this._beforeSessionInvalidate) {
        this._beforeSessionInvalidate();
      }

      const newSessionManager = SessionManager.continueRecent(this._cwd, this._services.sessionDir);
      newSessionManager.newSession({ parentSession: options?.parentSession });

      if (options?.setup) {
        await options.setup(newSessionManager);
      }

      // Dispose the previous session first (see switchSession).
      this._disposeCurrentSession();
      this._session = await createAgentSessionFromServices({
        services: this._services,
        sessionManager: newSessionManager,
      });

      return { cancelled: false };
    } catch (error) {
      logger.error("Failed to create new session:", { error: error });
      return { cancelled: true };
    }
  }

  /**
   * Fork the current session at a specific entry
   */
  async fork(
    entryId: string,
    options?: { position?: "before" | "at" }
  ): Promise<{ cancelled: boolean; selectedText?: string }> {
    if (this._disposed) {
      return { cancelled: true };
    }

    try {
      const position = options?.position ?? "at";
      // Validate entry exists
      const selectedEntry = this._session.sessionManager.getEntry(entryId);
      if (!selectedEntry) {
        throw new Error("Invalid entry ID for forking");
      }
      const branchFromId = position === "before"
        ? selectedEntry.parentId ?? null
        : selectedEntry.id;

      // Create branch summary
      const branchSummaryEntryId = this._session.sessionManager.branchWithSummary(
        branchFromId,
        `Forked from entry ${entryId}`
      );

      // branchWithSummary() returns the new entry's id (a string). Reading a
      // `.selectedText` property off that string always yielded undefined, so
      // callers never learned which entry the fork landed on.
      return { 
        cancelled: false,
        selectedText: branchSummaryEntryId
      };
    } catch (error) {
      logger.error("Failed to fork session:", { error: error });
      return { cancelled: true };
    }
  }

  /**
   * List all sessions (local and global)
   */
  async listSessions(): Promise<Array<{ id: string; path: string; cwd: string }>> {
    if (this._disposed) return [];
    // List all sessions accessible to this cwd
    const local = await SessionManager.list(this._cwd, this._services.sessionDir);
    const global = await SessionManager.listAll();
    // Combine and dedupe by path
    const all = new Map<string, { id: string; path: string; cwd: string }>();
    for (const s of local) {
      all.set(s.path, { id: s.id, path: s.path, cwd: s.cwd });
    }
    for (const s of global) {
      if (!all.has(s.path)) {
        all.set(s.path, { id: s.id, path: s.path, cwd: s.cwd });
      }
    }
    return Array.from(all.values());
  }

  /**
   * Import a session from JSONL file
   */
  async importFromJsonl(
    inputPath: string,
    cwdOverride?: string
  ): Promise<{ cancelled: boolean }> {
    if (this._disposed) {
      return { cancelled: true };
    }

    try {
      if (!fs.existsSync(inputPath)) {
        logger.error(`Session file not found: ${inputPath}`);
        return { cancelled: true };
      }

      const content = fs.readFileSync(inputPath, "utf-8");
      const cwd = cwdOverride ?? this._cwd;
      const sessionDir = this._services.sessionDir;

      const newSessionManager = SessionManager.importSession(
        cwd,
        sessionDir,
        content
      );

      // Dispose the previous session first (see switchSession).
      this._disposeCurrentSession();
      this._session = await createAgentSessionFromServices({
        services: this._services,
        sessionManager: newSessionManager,
      });

      return { cancelled: false };
    } catch (error) {
      logger.error("Failed to import session:", { error: error });
      return { cancelled: true };
    }
  }

  /**
   * Dispose the runtime
   */
  async dispose(): Promise<void> {
    if (this._disposed) return;

    // Call before invalidate handler
    if (this._beforeSessionInvalidate) {
      this._beforeSessionInvalidate();
    }

    this._disposeCurrentSession();
    this._disposed = true;
  }

  /** Best-effort dispose of the current session (used before replacement and on shutdown). */
  private _disposeCurrentSession(): void {
    try {
      this._session?.dispose();
    } catch {
      // dispose is best-effort; a broken old session must not block the switch
    }
  }

  /**
   * Set a handler that's called before a session is invalidated (new/fork/resume).
   * Used by UI to clean up extension state.
   */
  setBeforeSessionInvalidate(handler: () => void): void { this._beforeSessionInvalidate = handler;}
  /**
   * Set a handler that's called to rebind extensions when switching sessions.
   */
  setRebindSession(handler: (sessionPath?: string) => Promise<void>): void { this._rebindSession = handler;}
}

/**
 * Create initial runtime
 *
 * This is the main entry point for creating an AgentSessionRuntime.
 * It sets up all services and creates the initial session.
 */
export async function createAgentSessionRuntime(
  createRuntime: CreateAgentSessionRuntimeFactory | undefined,
  options: CreateAgentSessionRuntimeOptions,
): Promise<AgentSessionRuntime> {
  ensureAgentDir(options.agentDir);

  // Create services
  const services = await createAgentSessionServices({
    cwd: options.cwd,
    agentDir: options.agentDir,
  });

  // Get or create session manager (continue recent, or brand new)
  const sessionManager = options.sessionManager ?? SessionManager.continueRecent(options.cwd, services.sessionDir);

  // Resolve model string to Model object if necessary
  const resolvedModel = resolveRuntimeModel(services, sessionManager, options.model);

  // Create session from services
  const session = await createAgentSessionFromServices({
    services,
    sessionManager,
    sessionStartEvent: options.sessionStartEvent,
    model: resolvedModel,
    thinkingLevel: options.thinkingLevel,
    scopedModels: options.scopedModels,
    tools: options.tools,
    noTools: options.noTools,
    customTools: options.customTools,
  });

  // Extract agent from session (it's created inside)
  const agent = session['agent']; // Access private property for now

  // Create runtime
  const runtime = new AgentSessionRuntime(agent, session, services);

  // Call custom factory if provided (for extensions) + merge diagnostics
  await applyCustomFactoryDiagnostics(createRuntime, services, {
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionManager,
    sessionStartEvent: options.sessionStartEvent,
  });

  return runtime;
}

/** Ensure agent directory exists. */
function ensureAgentDir(agentDir: string): void {
  if (!fs.existsSync(agentDir)) {
    fs.mkdirSync(agentDir, { recursive: true });
  }
}

/** Gọi custom factory (extensions) và merge diagnostics vào services. */
async function applyCustomFactoryDiagnostics(
  createRuntime: CreateAgentSessionRuntimeFactory | undefined,
  services: AgentSessionServices,
  event: { cwd: string; agentDir: string; sessionManager: SessionManager; sessionStartEvent?: SessionStartEvent },
): Promise<void> {
  if (!createRuntime) return;
  const result = await createRuntime(event);
  // Merge diagnostics
  if (result.diagnostics) {
    services.diagnostics.push(...result.diagnostics);
  }
}
