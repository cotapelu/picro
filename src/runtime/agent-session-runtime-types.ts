// SPDX-License-Identifier: Apache-2.0
/**
 * AgentSessionRuntime types (tách từ agent-session-runtime.ts — Iteration 93,
 * file-level max-lines). Public API giữ nguyên qua re-export.
 */
import type { AgentSession } from "../session/agent-session.js";
import type { AgentSessionServices } from "../session/agent-session-services.js";
import type { SessionManager } from "../session/session-manager.js";
import type { Model } from "../llm/types.js";

/**
 * AgentSessionRuntimeDiagnostic - Non-fatal issues collected during runtime creation
 */
export interface AgentSessionRuntimeDiagnostic {
  type: "info" | "warning" | "error";
  message: string;
}

/**
 * CreateAgentSessionRuntimeFactory - Factory for creating runtime
 */
export type CreateAgentSessionRuntimeFactory = (options: {
  cwd: string;
  agentDir: string;
  sessionManager: SessionManager;
  sessionStartEvent?: SessionStartEvent;
}) => Promise<CreateAgentSessionRuntimeResult>;

/**
 * Result returned by runtime creation
 */
export interface CreateAgentSessionRuntimeResult {
  session: AgentSession;
  services: AgentSessionServices;
  diagnostics: AgentSessionRuntimeDiagnostic[];
  modelFallbackMessage?: string;
}

/**
 * Session start event metadata
 */
export interface SessionStartEvent {
  type: "session_start";
  reason: "startup" | "new" | "resume" | "fork";
  previousSessionFile?: string;
}

/**
 * Options cho createAgentSessionRuntime (tách từ inline signature — Iteration 93).
 */
export interface CreateAgentSessionRuntimeOptions {
  cwd: string;
  agentDir: string;
  sessionManager?: SessionManager;
  sessionStartEvent?: SessionStartEvent;
  /** Model object hoặc string reference (được resolve qua registry). */
  model?: Model | string;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  scopedModels?: Array<{ model: Model; thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" }>;
  tools?: string[];
  noTools?: "all" | "builtin";
  customTools?: import("../agent/types.js").ToolDefinition[];
}