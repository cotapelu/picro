// SPDX-License-Identifier: Apache-2.0
/** Types specific to OpenAI-compatible provider. No `any`, no `null`. */

import type { Model, StopReason, Message } from '../types.js';

export interface FinishReasonResult {
  readonly stopReason: StopReason;
  readonly errorMessage: string | undefined;
}

export interface RawProviderInfo {
  readonly rawStopReason: string | undefined;
  readonly nativeFinishReason: string | undefined;
}

export interface BuildParamsInput {
  readonly model: Model;
  readonly contextMessages: readonly Message[];
  readonly tools: readonly unknown[];
  readonly compat: Required<CompatSettings>;
  readonly maxTokensToUse: number;
  readonly options: OpenAICompatOptions;
}

export interface BuildParamsOutput {
  readonly params: Record<string, unknown>;
  readonly headers: Record<string, string> | undefined;
}

export interface CompatSettings {
  readonly supportsStore: boolean;
  readonly supportsDeveloperRole: boolean;
  readonly supportsReasoningEffort: boolean;
  readonly reasoningEffortMap: Record<string, string>;
  readonly reportUsageInStream: boolean;
  readonly maxTokensParam: 'max_tokens' | 'max_completion_tokens';
  readonly strictModeAvailable: boolean;
  readonly needToolResultName: boolean;
  readonly insertAssistantBetweenToolAndUser: boolean;
  readonly requiresThinkingAsText: boolean;
  readonly thinkingFormat: 'openai' | 'zai' | 'qwen' | 'openrouter';
  readonly enableToolStreaming: boolean;
  readonly openRouterSettings: Record<string, unknown>;
  readonly vercelGatewaySettings: { readonly allowed?: string[]; readonly preferredOrder?: string[] };
}

export interface OpenAICompatOptions {
  readonly toolChoice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };
  readonly reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  readonly signal?: AbortSignal;
  readonly apiKey?: string;
  readonly headers?: Record<string, string>;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  readonly onPayload?: (params: Record<string, unknown>, model: Model) => Record<string, unknown> | undefined;
}

export interface TextBlock {
  readonly type: 'text';
  readonly text: string;
}

export interface ThinkingBlock {
  readonly type: 'thinking';
  readonly thinking: string;
  readonly thinkingSignature?: string;
}

export interface ToolCallBlock {
  readonly type: 'toolCall';
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly partialArgs?: string;
}

export type ContentBlock = TextBlock | ThinkingBlock | ToolCallBlock;

export interface ToolCallState {
  readonly toolCallId: string;
  readonly name: string;
  readonly streamIndex: number | undefined;
  readonly finished: boolean;
}

export interface StreamingOutputSnapshot {
  readonly model: string;
  readonly provider: string;
  readonly api: string;
  readonly stopReason: StopReason;
  readonly errorMessage: string | undefined;
  readonly blocks: readonly ContentBlock[];
  readonly hasFinishReason: boolean;
  readonly rawStopReason: string | undefined;
  readonly timestamp: number;
}

export function isContentBlock(value: unknown): value is ContentBlock {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    (value.type === 'text' || value.type === 'thinking' || value.type === 'toolCall')
  );
}

export function isToolCallBlock(value: unknown): value is ToolCallBlock {
  return isContentBlock(value) && value.type === 'toolCall';
}

export function isThinkingBlock(value: unknown): value is ThinkingBlock {
  return isContentBlock(value) && value.type === 'thinking';
}

export function isTextBlock(value: unknown): value is TextBlock {
  return isContentBlock(value) && value.type === 'text';
}

export type ReasoningCollectorType = {
  encodeSignature(): ThinkingSignature;
  addField(field: string): void;
};

export interface ThinkingSignature {
  readonly kind: 'field' | 'details' | 'opaque';
  readonly field?: string;
  readonly details?: readonly unknown[];
  readonly opaque?: string;
}
