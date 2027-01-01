// SPDX-License-Identifier: Apache-2.0

/**
 * AgentSession - Core abstraction for agent lifecycle and session management.
 *
 * Thin subclass over AgentSessionBase (agent-session-base.ts). Kept as separate
 * class for backward-compatible `export { AgentSession }`.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { AgentSessionBase, parseSkillBlock } from "./agent-session-base.js";

// Re-export for backward compatibility (index.ts imports from './agent-session.js')
export { AgentSessionBase, parseSkillBlock };

/**
 * Core abstraction for agent lifecycle and session management.
 *
 * This class provides:
 * - Session lifecycle (create, resume, export, share)
 * - Agent execution delegation to AgentLoop
 * - Tool execution coordination
 * - Event emission for UI integration
 * - Persistence via session-manager
 */
export class AgentSession extends AgentSessionBase {}
