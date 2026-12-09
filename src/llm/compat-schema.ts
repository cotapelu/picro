/**
 * Compatibility Schema
 * 
 * Schema definitions for provider-specific compatibility settings.
 * Reference: pi-ai providers/compat-schema.ts
 * Self-implemented, no code copying.
 */

import type { OpenRouterRouting, ThinkingBudgetField, SessionAffinityFormat, ChatTemplateThinkingKwarg } from './types.js';

export type { ThinkingBudgetField, SessionAffinityFormat, ChatTemplateThinkingKwarg, OpenRouterRouting } from './types.js';

/**
 * Get the thinking budget field name for a model
 */
export function getThinkingBudgetField(model: { thinkingBudgetField?: ThinkingBudgetField }): ThinkingBudgetField {
  const field = model.thinkingBudgetField;
  if (field === "thinking_token_budget" || field === "thinking_budget" || field === "thinking_budget_tokens") {
    return field;
  }
  return "thinking_budget_tokens";
}

/**
 * Get the session affinity format for a model
 */
export function getSessionAffinityFormat(model: { sessionAffinityFormat?: SessionAffinityFormat }): SessionAffinityFormat {
  const format = model.sessionAffinityFormat;
  if (format === "openai" || format === "openai-nosession" || format === "openrouter") {
    return format;
  }
  return "openai";
}

/**
 * Share of the model's maxTokens granted to each reasoning effort level.
 * Values are relative (not absolute), so the actual budget always scales with
 * the model instead of an arbitrary constant.
 */
const EFFORT_SHARE: Record<string, number> = {
  minimal: 0.05,
  low: 0.1,
  medium: 0.2,
  high: 0.4,
  xhigh: 0.6,
};

/**
 * Map reasoning effort to a token budget.
 *
 * An explicit model.thinkingLevelMap (when the model declares one) wins.
 * Otherwise the budget is a share of the model's own maxTokens, so a model
 * with maxTokens=4096 gets a proportionally smaller budget than a 128k one —
 * no hardcoded absolute numbers.
 */
export function mapEffortToTokens(
  effort: "minimal" | "low" | "medium" | "high" | "xhigh",
  model?: { maxTokens?: number; thinkingLevelMap?: Record<string, any> },
): number {
  const declared = model?.thinkingLevelMap?.[effort];
  if (typeof declared === "number" && declared > 0) {
    return declared;
  }
  const maxTokens = model?.maxTokens;
  if (typeof maxTokens !== "number" || maxTokens <= 0) {
    // No model-derived bound available: nothing sensible to derive.
    return 0;
  }
  const share = EFFORT_SHARE[effort];
  if (share === undefined) return 0;
  return Math.floor(maxTokens * share);
}

/**
 * Get chat template thinking kwargs for a model
 */
export function getChatTemplateThinkingKwargs(model: { chatTemplateThinking?: ChatTemplateThinkingKwarg }): ChatTemplateThinkingKwarg | undefined {
  return model.chatTemplateThinking;
}

/**
 * Get OpenRouter routing config for a model
 */
export function getOpenRouterRouting(model: { openRouterRouting?: OpenRouterRouting }): Record<string, unknown> | undefined {
  return model.openRouterRouting as Record<string, unknown> | undefined;
}