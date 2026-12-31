
/**
 * Cấu hình tương thích cho OpenAI-compatible providers.
 */
export interface CompatSettings {
  supportsStore: boolean;
  supportsDeveloperRole: boolean;
  supportsReasoningEffort: boolean;
  reasoningEffortMap: Record<string, string>;
  reportUsageInStream: boolean;
  maxTokensParam: 'max_tokens' | 'max_completion_tokens';
  strictModeAvailable: boolean;
  needToolResultName: boolean;
  insertAssistantBetweenToolAndUser: boolean;
  requiresThinkingAsText: boolean;
  thinkingFormat: 'openai' | 'zai' | 'qwen' | 'openrouter';
  enableToolStreaming: boolean;
  openRouterSettings: Record<string, any>;
  vercelGatewaySettings: { allowed?: string[]; preferredOrder?: string[] };
}

function isZaiProvider(normalizedProvider: string, normalizedUrl: string): boolean {
  return normalizedProvider === 'zai' || normalizedUrl.includes('api.z.ai');
}

function isNonStandardEndpoint(normalizedProvider: string, normalizedUrl: string): boolean {
  const domains = ['cerebras.ai', 'api.x.ai', 'chutes.ai', 'deepseek.com', 'opencode.ai'];
  const providers = ['cerebras', 'xai', 'opencode'];
  return domains.some(domain => normalizedUrl.includes(domain)) || providers.includes(normalizedProvider);
}

function isChutesEndpoint(normalizedUrl: string): boolean {
  return normalizedUrl.includes('chutes.ai');
}

function isGrokProvider(normalizedProvider: string, normalizedUrl: string): boolean {
  return normalizedProvider === 'xai' || normalizedUrl.includes('api.x.ai');
}

function isGroqProvider(normalizedProvider: string, normalizedUrl: string): boolean {
  return normalizedProvider === 'groq' || normalizedUrl.includes('groq.com');
}

function isOpenRouter(normalizedUrl: string): boolean {
  return normalizedUrl.includes('openrouter.ai');
}

function isNvidiaProvider(normalizedProvider: string, normalizedUrl: string): boolean {
  return normalizedProvider === 'nvidia' || normalizedUrl.includes('api.nvidia.com');
}

function getReasoningEffortMap(isQwenOnGroq: boolean): Record<string, string> {
  if (isQwenOnGroq) {
    return { minimal: 'default', low: 'default', medium: 'default', high: 'default', xhigh: 'default' };
  }
  return {};
}

function getThinkingFormat(isZaiProvider: boolean, isOpenRouter: boolean): 'openai' | 'zai' | 'qwen' | 'openrouter' {
  if (isZaiProvider) return 'zai';
  if (isOpenRouter) return 'openrouter';
  return 'openai';
}

/**
 * Tự động nhận diện cấu hình tương thích dựa trên provider và base URL.
 */
export function detectCompat(
  provider: string,
  apiBaseUrl: string,
  modelId?: string
): Required<CompatSettings> {
  const normalizedUrl = apiBaseUrl.toLowerCase();
  const normalizedProvider = provider.toLowerCase();

  const zai = isZaiProvider(normalizedProvider, normalizedUrl);
  const nonStandard = isNonStandardEndpoint(normalizedProvider, normalizedUrl);
  const chutes = isChutesEndpoint(normalizedUrl);
  const grok = isGrokProvider(normalizedProvider, normalizedUrl);
  const groq = isGroqProvider(normalizedProvider, normalizedUrl);
  const openRouter = isOpenRouter(normalizedUrl);
  const nvidia = isNvidiaProvider(normalizedProvider, normalizedUrl);
  const qwenOnGroq = groq && Boolean(modelId?.includes('qwen'));

  return {
    supportsStore: !nonStandard && !nvidia,
    supportsDeveloperRole: !nonStandard && !nvidia,
    supportsReasoningEffort: !grok && !zai,
    reasoningEffortMap: getReasoningEffortMap(qwenOnGroq),
    reportUsageInStream: true,
    maxTokensParam: (chutes || nvidia) ? 'max_tokens' : 'max_completion_tokens',
    needToolResultName: false,
    insertAssistantBetweenToolAndUser: false,
    requiresThinkingAsText: false,
    thinkingFormat: getThinkingFormat(zai, openRouter),
    enableToolStreaming: false,
    openRouterSettings: {},
    vercelGatewaySettings: {},
    strictModeAvailable: true,
  };
}

/**
 * Gộp cấu hình người dùng với cấu hình tự động nhận diện.
 */
export function mergeCompat(
  detected: Required<CompatSettings>,
  userProvided?: Partial<CompatSettings>
): Required<CompatSettings> {
  if (!userProvided) return detected;

  return {
    supportsStore: pick(userProvided.supportsStore, detected.supportsStore),
    supportsDeveloperRole: pick(userProvided.supportsDeveloperRole, detected.supportsDeveloperRole),
    supportsReasoningEffort: pick(userProvided.supportsReasoningEffort, detected.supportsReasoningEffort),
    reasoningEffortMap: { ...detected.reasoningEffortMap, ...userProvided.reasoningEffortMap },
    reportUsageInStream: pick(userProvided.reportUsageInStream, detected.reportUsageInStream),
    maxTokensParam: pick(userProvided.maxTokensParam, detected.maxTokensParam),
    needToolResultName: pick(userProvided.needToolResultName, detected.needToolResultName),
    insertAssistantBetweenToolAndUser: pick(userProvided.insertAssistantBetweenToolAndUser, detected.insertAssistantBetweenToolAndUser),
    requiresThinkingAsText: pick(userProvided.requiresThinkingAsText, detected.requiresThinkingAsText),
    thinkingFormat: pick(userProvided.thinkingFormat, detected.thinkingFormat),
    enableToolStreaming: pick(userProvided.enableToolStreaming, detected.enableToolStreaming),
    openRouterSettings: { ...detected.openRouterSettings, ...userProvided.openRouterSettings },
    vercelGatewaySettings: { ...detected.vercelGatewaySettings, ...userProvided.vercelGatewaySettings },
    strictModeAvailable: pick(userProvided.strictModeAvailable, detected.strictModeAvailable),
  };
}

/** Return the user override when present, otherwise the detected value. */
function pick<T>(userValue: T | undefined, detectedValue: T): T {
  return userValue ?? detectedValue;
}
