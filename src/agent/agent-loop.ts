// SPDX-License-Identifier: Apache-2.0

/**
 * AgentLoop: core loop execution.
 * Different from pi-agent-legacy: class-based, simpler flow.
 *
 * Thin subclass over AgentLoopBase (agent-loop-base.ts). Kept as separate class
 * for backward-compatible `export { AgentLoop }`.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */

import { AgentLoopBase } from "./agent-loop-base.js";

// Re-export for backward compatibility (index.ts imports from './agent-loop.js')
export { AgentLoopBase };

/**
 * Manages the agent execution loop.
 * Separated from Agent class for cleaner architecture.
 */
export class AgentLoop extends AgentLoopBase {}
