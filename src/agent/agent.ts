// SPDX-License-Identifier: Apache-2.0

/**
 * Agent: main public API.
 * Different design: separates concerns with AgentLoop.
 *
 * Thin subclass over AgentBase (agent-base.ts). Kept as separate class for
 * backward-compatible `export { Agent }`.
 */
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { AgentBase } from "./agent-base.js";

// Re-export for backward compatibility (index.ts imports from './agent.js')
export { AgentBase };

/**
 * Agent orchestrates AI interactions with tools.
 */
export class Agent extends AgentBase {}
