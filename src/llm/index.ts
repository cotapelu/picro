// SPDX-License-Identifier: Apache-2.0
/**
 * @picro/llm - OpenAI-Compatible LLM Extension
 * 
 * Export all types and functions needed by agent package
 */


// Models and lookup functions
export { MODELS, getModel, getProviders, getModels, getModelPromptCacheConfig, getModelPromptCacheRetention, calculateCost } from './models.js';
import type { Model } from './types.js';

// Re-export from types
export type { 
  Model,
  ModelPromptCache,
  ModelCostTier,
  ModelImageResizeOptions,
  ModelImageInputLimits,
  ModelInputLimits,
  ChatTemplateThinkingKwarg,
  OpenRouterRouting,
  ThinkingBudgetField,
  SessionAffinityFormat,
  Context, 
  Message, 
  UserMessage, 
  AssistantMessage, 
  ToolResultMessage, 
  Tool, 
  TextContent, 
  ImageContent, 
  ThinkingContent,
  MessageContent,
  ToolCall,
  StopReason, 
  Usage, 
  StreamOptions,
  AssistantMessageEvent
} from './types.js';

// Provider APIs  
export { stream, complete } from './providers/openai-compatible.js';

// Transcript tool-state helpers
export { getCurrentTools, getToolStateChanges, toToolDeclaration, declarationsEqual } from './transcript.js';
export type { ToolStateMessage, ToolReference, ToolStateChanges } from './transcript.js';

// Utilities
export { transformMessages, transformAssistantMessages } from './transform-messages.js';
export { estimateContextTokens, truncateContext, smartTruncate } from './overflow.js';

// Stream optimization
export { StreamBuffer, getProviderBufferConfig, createStreamBuffer, providerBufferConfigs } from './utils/stream-buffer.js';
export type { BufferConfig } from './utils/stream-buffer.js';

// Validation
export { validateModel, validateAllModels } from './model-schema.js';
export type { ValidationResult, ValidationError } from './model-schema.js';

// Cache Warming
export { CacheWarmer, createCacheWarmer } from './cache-warming.js';
export type { CacheWarmingStatus, CacheWarmingOptions } from './cache-warming.js';

// Compatibility Schema
export { getThinkingBudgetField, getSessionAffinityFormat, mapEffortToTokens, getChatTemplateThinkingKwargs, getOpenRouterRouting } from './compat-schema.js';

// Model Catalog
export { ModelCatalog, createModelCatalog } from './model-catalog.js';
export type { ModelCatalogOptions, ModelsStoreEntry, ModelCatalogEntry, RemoteCatalogConfig } from './model-catalog.js';

// Api type - simple alias for provider API object
export type Api = "openai" | "anthropic" | "google" | "custom";

// Simple model lookup - returns Model from MODELS
export function getModelById(modelId: string): Model | undefined {
  return getModel("any", modelId);
}

// Default export
import { MODELS, getModel, getProviders, getModels } from './models.js';
import { stream, complete } from './providers/openai-compatible.js';

export default {
  MODELS,
  getModel,
  getProviders,
  getModels,
  stream,
  complete,
  getModelById,
};