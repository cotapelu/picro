/**
 * Environment API Key Management
 *
 * Centralized lookup for API keys — used by the openai-compatible provider.
 * Priority:
 * 1. Explicitly passed key (from options)
 * 2. Environment variables (provider-specific mapped + ${PROVIDER}_API_KEY)
 * 3. secrets.json / models.json / auth.json trong cwd — CHỈ khi opt-in
 *    PICTO_TRUST_CWD_CONFIG=1 (F-03 fix: mặc định không tin cwd)
 * 4. Legacy auth.json từ HOME (~/.pi, ~/.picro — luôn tin)
 *
 * F-03 fix (AUDIT.md): đã bỏ fallback chung `API_KEY` + `OPENAI_API_KEY` —
 * gửi key provider này sang provider kia là vector rò rỉ key.
 *
 * NỢ KỸ THUẬT (đã ghi nhận, chưa làm): đường resolve thứ hai tồn tại song
 * song ở model-registry.getApiKeyAndHeaders (tên env mâu thuẫn, ví dụ nvidia
 * → NVIDIA_NIM_API_KEY ở đây vs NVIDIA_API_KEY ở kia — ${PROVIDER}_API_KEY
 * fallback bên dưới tự vá khi dùng). Thống nhất 2 đường = refactor riêng.
 */
/* eslint-disable complexity */

import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

const ENV_VAR_MAP: Record<string, string> = {
  // NVIDIA
  'nvidia-nim': 'NVIDIA_NIM_API_KEY',
  'nvidia': 'NVIDIA_NIM_API_KEY',
  // Kilo
  'kilo': 'KILO_API_KEY',
  // OpenRouter
  'openrouter': 'OPENROUTER_API_KEY',
  // Additional online providers (only those not already declared above)
  'deepseek': 'DEEPSEEK_API_KEY',
  'cohere': 'COHERE_API_KEY',
  'perplexity-agent': 'PERPLEXITY_API_KEY',
  'fireworks-ai': 'FIREWORKS_API_KEY',
  'togetherai': 'TOGETHER_API_KEY',
  'siliconflow': 'SILICONFLOW_API_KEY',
  'zenmux': 'ZENMUX_API_KEY',
  // OpenAI
  'openai': 'OPENAI_API_KEY',
  'openai-codex': 'OPENAI_API_KEY',
  // Anthropic
  'anthropic': 'ANTHROPIC_API_KEY',
  'opencode': 'OPENCODE_API_KEY',
  'opencode-go': 'OPENCODE_API_KEY',
  'minimax': 'MINIMAX_API_KEY',
  'minimax-cn': 'MINIMAX_API_KEY',
  'kimi-coding': 'KIMI_API_KEY',
  // Google
  'google': 'GOOGLE_API_KEY',
  'google-gemini-cli': 'GOOGLE_API_KEY',
  'google-antigravity': 'GOOGLE_API_KEY',
  'google-vertex': 'GOOGLE_VERTEX_CREDENTIALS',
  // Groq
  'groq': 'GROQ_API_KEY',
  // Cerebras
  'cerebras': 'CEREBRAS_API_KEY',
  // xAI
  'xai': 'XAI_API_KEY',
  // Mistral
  'mistral': 'MISTRAL_API_KEY',
  // HuggingFace
  'huggingface': 'HF_TOKEN',
  // ZAI
  'zai': 'ZAI_API_KEY',
  // GitHub Copilot
  'github-copilot': 'GITHUB_COPILOT_API_KEY',
  // Amazon Bedrock
  'amazon-bedrock': 'AWS_ACCESS_KEY_ID', // Also needs AWS_SECRET_ACCESS_KEY, AWS_REGION
  // Vercel AI Gateway
  'vercel-ai-gateway': 'VERCEL_AI_GATEWAY_API_KEY',
};

// Cache for file-based secrets
let secretsCache: Record<string, string> | null = null;
let authCache: Record<string, { type: string; key: string }> | null = null;

/**
 * Cờ opt-in tin cấu hình từ cwd (F-03 fix). Mặc định TẮT: repo không tin
 * được được plant secrets.json/models.json/auth.json để điều khiển key/model
 * của agent. Workflow legacy/testing muốn đọc cwd: đặt PICTO_TRUST_CWD_CONFIG=1.
 */
const TRUST_CWD_CONFIG_ENV = 'PICTO_TRUST_CWD_CONFIG';

function isCwdConfigTrusted(): boolean {
  return process.env[TRUST_CWD_CONFIG_ENV] === '1';
}

/**
 * models.json legacy: { providers: { "<name>": { apiKey?: string } } }.
 * Chỉ nhận apiKey là string khác rỗng (type Record<string, string> là thật,
 * không phải type lie như bản cast any cũ).
 */
function extractApiKey(config: unknown): string | undefined {
  if (typeof config !== 'object' || config === null || !('apiKey' in config)) return undefined;
  const { apiKey } = config;
  return typeof apiKey === 'string' && apiKey.length > 0 ? apiKey : undefined;
}

/** secrets.json: object key-value; chỉ giữ các giá trị string. */
function assignStringSecrets(target: Record<string, string>, parsed: unknown): void {
  if (typeof parsed !== 'object' || parsed === null) return;
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string') {
      target[key] = value;
    }
  }
}

function loadSecrets(): Record<string, string> | null {
  // F-03: cwd chỉ được đọc khi opt-in; tắt trust thì xoá cache cũ để lần bật
  // sau đọc tươi (cache module-level không invalidate theo cờ).
  if (!isCwdConfigTrusted()) {
    secretsCache = null;
    return null;
  }
  if (secretsCache !== null) return secretsCache;
  try {
    const secrets: Record<string, string> = {};

    // 1. Load secrets.json (simple key-value)
    const secretsPath = join(process.cwd(), 'secrets.json');
    if (existsSync(secretsPath)) {
      assignStringSecrets(secrets, JSON.parse(readFileSync(secretsPath, 'utf-8')));
    }

    // 2. Load models.json (legacy format: { providers: { "provider-name": { apiKey: "..." } } })
    const modelsPath = join(process.cwd(), 'models.json');
    if (existsSync(modelsPath)) {
      const data: unknown = JSON.parse(readFileSync(modelsPath, 'utf-8'));
      if (typeof data === 'object' && data !== null && 'providers' in data) {
        const providers: unknown = data.providers;
        if (typeof providers === 'object' && providers !== null) {
          for (const [provider, config] of Object.entries(providers)) {
            const apiKey = extractApiKey(config);
            if (apiKey !== undefined) {
              secrets[provider] = apiKey;
            }
          }
        }
      }
    }

    if (Object.keys(secrets).length > 0) {
      secretsCache = secrets;
      return secretsCache;
    }
  } catch (e) {
    // Ignore errors
  }
  return null;
}

function loadAuth(): Record<string, { type: string; key: string }> | null {
  if (authCache !== null) return authCache;
  try {
    // 1. Try ~/.pi/agent/auth.json first (pi-ai legacy location)
    const piPath = join(homedir(), '.pi', 'agent', 'auth.json');
    if (existsSync(piPath)) {
      authCache = JSON.parse(readFileSync(piPath, 'utf-8'));
      return authCache;
    }

    // 2. Try ~/.picro/agent/auth.json (new unified location)
    const picroPath = join(homedir(), '.picro', 'agent', 'auth.json');
    if (existsSync(picroPath)) {
      authCache = JSON.parse(readFileSync(picroPath, 'utf-8'));
      return authCache;
    }

    // 3. process.cwd()/auth.json (local legacy) — CHỈ khi opt-in (F-03 fix)
    if (isCwdConfigTrusted()) {
      const cwdPath = join(process.cwd(), 'auth.json');
      if (existsSync(cwdPath)) {
        authCache = JSON.parse(readFileSync(cwdPath, 'utf-8'));
        return authCache;
      }
    }
  } catch (e) {
    // Ignore errors
  }
  return null;
}

/**
 * Get API key for a provider
 *
 * Priority:
 * 1. Explicitly passed key (from options)
 * 2. Provider-specific environment variable (ENV_VAR_MAP)
 * 3. secrets.json / models.json trong cwd — chỉ khi PICTO_TRUST_CWD_CONFIG=1
 * 4. auth.json: ~/.pi, ~/.picro (luôn tin); cwd/auth.json chỉ khi opt-in
 * 5. ${PROVIDER}_API_KEY (provider-scoped — không còn fallback chung)
 */
export function getApiKey(provider: string, explicitKey?: string): string | undefined {
  if (explicitKey) return explicitKey;

  // 1. Provider-specific env var
  const envVar = ENV_VAR_MAP[provider];
  if (envVar && process.env[envVar]) {
    return process.env[envVar];
  }

  // 2. secrets.json (simple key-value)
  const secrets = loadSecrets();
  if (secrets) {
    if (secrets[provider]) return secrets[provider];
    // Try with underscores instead of hyphens (e.g., nvidia_nim)
    const altKey = provider.replace(/-/g, '_');
    if (secrets[altKey]) return secrets[altKey];
  }

  // 3. Legacy auth.json (pi-ai format)
  const auth = loadAuth();
  if (auth && auth[provider]?.key) {
    return auth[provider].key;
  }

  // 4. Fallback TÊN ENV THEO PROVIDER (F-03 fix). Đã bỏ `API_KEY` +
  // `OPENAI_API_KEY` chung — sender key cross-provider là vector rò rỉ.
  // ${PROVIDER}_API_KEY vẫn giữ: phủ provider custom không có trong
  // ENV_VAR_MAP và vá mâu thuẫn đặt tên (nvidia: NIM trước, NVIDIA kế).
  const providerEnv = `${provider.toUpperCase()}_API_KEY`;
  if (providerEnv !== envVar && process.env[providerEnv]) {
    return process.env[providerEnv];
  }

  return undefined;
}

/**
 * Check if provider has API key configured
 */
export function hasApiKey(provider: string): boolean {
  return !!getApiKey(provider);
}

/**
 * Get all required env vars for a provider (for validation)
 */
export function getRequiredEnvVars(provider: string): string[] {
  const required: Record<string, string[]> = {
    'amazon-bedrock': ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_REGION'],
    'google-vertex': ['GOOGLE_VERTEX_CREDENTIALS'],
  };

  const mapped = required[provider] ?? [ENV_VAR_MAP[provider]].filter((v): v is string => v !== undefined);
  return mapped;
}
