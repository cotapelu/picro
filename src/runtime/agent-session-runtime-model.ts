// SPDX-License-Identifier: Apache-2.0
/**
 * Model resolution cho createAgentSessionRuntime
 * (tách từ agent-session-runtime.ts — Iteration 93, max-lines-per-function).
 * Pure-ish: chỉ đọc services/sessionManager, không mutate.
 */
import type { AgentSessionServices } from "../session/agent-session-services.js";
import type { SessionManager } from "../session/session-manager.js";
import type { Model } from "../llm/index.js";

/**
 * Resolve model từ options:
 * - string → tra registry (default provider trước, rồi mọi provider)
 * - object → dùng trực tiếp
 * - không có → restore từ session đang resume, fallback settings default
 */
export function resolveRuntimeModel(
  services: AgentSessionServices,
  sessionManager: SessionManager,
  modelOption: Model | string | undefined,
): Model | undefined {
  if (modelOption) {
    if (typeof modelOption === "string") {
      return findModelByStringRef(services, modelOption);
    }
    return modelOption;
  }
  // Try to get model from existing session (resuming)
  const restored = restoreModelFromSessionContext(services, sessionManager);
  if (restored) return restored;
  // Fallback to settings default if not found
  return resolveDefaultModelFromSettings(services);
}

/**
 * Tìm model theo string: thử default provider từ settings trước,
 * nếu không thấy thì duyệt mọi provider.
 */
export function findModelByStringRef(
  services: AgentSessionServices,
  modelRef: string,
): Model | undefined {
  const defaultProvider = services.settingsManager.getDefaultProvider();
  if (defaultProvider) {
    const model = services.modelRegistry.find(defaultProvider, modelRef);
    if (model) return model;
  }
  const providers = services.modelRegistry.getProviders();
  for (const provider of providers) {
    const model = services.modelRegistry.find(provider, modelRef);
    if (model) return model;
  }
  return undefined;
}

/** Restore model từ session context (chỉ khi auth đã cấu hình). */
export function restoreModelFromSessionContext(
  services: AgentSessionServices,
  sessionManager: SessionManager,
): Model | undefined {
  const sessionContext = sessionManager.buildSessionContext();
  if (!sessionContext.model) return undefined;
  const restored = services.modelRegistry.find(
    sessionContext.model.provider,
    sessionContext.model.modelId,
  );
  if (restored && services.modelRegistry.hasConfiguredAuth(restored)) {
    return restored;
  }
  return undefined;
}

/** Fallback: default provider + default model từ settings. */
export function resolveDefaultModelFromSettings(
  services: AgentSessionServices,
): Model | undefined {
  const defaultProvider = services.settingsManager.getDefaultProvider();
  const defaultModelId = services.settingsManager.getDefaultModel();
  if (!defaultProvider || !defaultModelId) return undefined;
  return services.modelRegistry.find(defaultProvider, defaultModelId);
}