// SPDX-License-Identifier: Apache-2.0

/**
 * Prompt execution extracted from agent-session-base.ts
 * (iteration 130g slice 4d-2 — God Object split, pattern iter 128/129).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors (seam rule:
 * cross-boundary calls go through the instance — flushPendingBashMessages/
 * waitForRetry/queueSteer/queueFollowUp are callbacks trỏ về instance).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { randomUUID } from "node:crypto";
import type { ConversationTurn } from "../agent/types.js";
import type { Model } from "../llm/index.js";
import type { ModelRegistry } from "./model-registry.js";
import type { Agent } from "../agent/agent.js";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "../runtime/auth-guidance.js";

export interface PromptDeps {
  isStreaming: () => boolean;
  flushPendingBashMessages: () => void;
  setPromptRunning: (v: boolean) => void;
  waitForRetry: () => Promise<void>;
  queueSteer: (text: string, images?: any[]) => Promise<void>;
  queueFollowUp: (text: string, images?: any[]) => Promise<void>;
  getModel: () => Model | undefined;
  modelRegistry: ModelRegistry;
  drainPendingNextTurnMessages: () => any[];
  getAgentState: () => any;
  agent: Agent;
}

/** Body của AgentSessionBase.prompt (phần orchestration; delegate giữ signature public). */
export async function runPrompt(
  deps: PromptDeps,
  text: string,
  options?: {
    expandPromptTemplates?: boolean;
    images?: any[];
    streamingBehavior?: "steer" | "followUp";
  },
): Promise<void> {
  // If streaming, queue and return early
  if (deps.isStreaming()) {
    await handleStreamingPrompt(deps, text, options);
    return;
  }

  validatePromptPrerequisites(deps);
  const userTurn = buildUserTurn(text, options?.images);
  const initialTurns = prepareInitialTurns(deps, userTurn);
  deps.flushPendingBashMessages();

  deps.setPromptRunning(true);
  try {
    await executeAgentRun(deps, initialTurns);
  } finally {
    deps.setPromptRunning(false);
  }
  await deps.waitForRetry();
}

/** Body của AgentSessionBase._handleStreamingPrompt — queue khi đang streaming. */
export async function handleStreamingPrompt(
  deps: PromptDeps,
  text: string,
  options?: { expandPromptTemplates?: boolean; images?: any[]; streamingBehavior?: "steer" | "followUp" },
): Promise<void> {
  if (!options?.streamingBehavior) {
    throw new Error(
      "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message."
    );
  }
  if (options.streamingBehavior === "followUp") {
    await deps.queueFollowUp(text, options?.images);
  } else {
    await deps.queueSteer(text, options?.images);
  }
}

/** Body của AgentSessionBase._validatePromptPrerequisites. */
export function validatePromptPrerequisites(deps: PromptDeps): void {
  const model = deps.getModel();
  if (!model) {
    throw new Error(formatNoModelSelectedMessage());
  }
  if (!deps.modelRegistry.hasConfiguredAuth(model)) {
    throw new Error(formatNoApiKeyFoundMessage(model.provider));
  }
}

/** Body của AgentSessionBase._buildUserTurn (pure). */
export function buildUserTurn(text: string, images?: any[]): ConversationTurn {
  const userContent: any[] = [{ type: "text", text }];
  if (images) {
    userContent.push(...images);
  }
  return {
    id: randomUUID(),
    role: "user",
    content: userContent,
    timestamp: Date.now(),
  };
}

/** Body của AgentSessionBase._prepareInitialTurns (pending next-turn được drain). */
export function prepareInitialTurns(deps: PromptDeps, userTurn: ConversationTurn): ConversationTurn[] {
  const initialTurns: ConversationTurn[] = [userTurn];
  for (const msg of deps.drainPendingNextTurnMessages()) {
    initialTurns.push(msg as ConversationTurn);
  }
  return initialTurns;
}

/**
 * Body của AgentSessionBase._executeAgentRun (STREAMING path — xem JSDoc gốc:
 * agent.run()/resume() non-streaming làm thinking block vô hình với UI).
 */
export async function executeAgentRun(deps: PromptDeps, initialTurns: ConversationTurn[]): Promise<void> {
  const hasHistory = deps.getAgentState()?.history?.length > 0;
  // Streaming is required for thinking/text to reach the UI incrementally, but
  // it needs a stream provider. Legacy callers that injected only a
  // non-streaming provider via setLLMProvider() cannot stream, so fall back
  // rather than throwing "LLM stream provider not set".
  const canStream = typeof deps.agent.canStream === 'function'
    ? deps.agent.canStream()
    : true;

  if (hasHistory) {
    for (const turn of initialTurns) {
      deps.agent.steer(turn);
    }
    if (canStream) {
      for await (const _event of deps.agent.resumeStream()) {
        /* events reach the UI via the emitter */
      }
    } else {
      await deps.agent.resume();
    }
  } else if (canStream) {
    for await (const _event of deps.agent.runStream(initialTurns)) {
      /* events reach the UI via the emitter */
    }
  } else {
    await deps.agent.run(initialTurns);
  }
}