// SPDX-License-Identifier: Apache-2.0
/**
 * Auth Storage - Quản lý API keys và OAuth credentials
 * Moved from agent/ to session/ because it's session-specific.
 */
/* eslint-disable complexity */

import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const AUTH_FILE_MODE = 0o600;
// ============================================================================
// Types
// ============================================================================

export interface OAuthCredentials {
  accessToken: string;
  refreshToken: string;
  expires: number;
  expiresAt?: number;
}

export type ApiKeyCredential = {
  type: "api_key";
  key: string;
};

export type OAuthCredential = {
  type: "oauth";
} & OAuthCredentials;

export type AuthCredential = ApiKeyCredential | OAuthCredential;

export type AuthStorageData = Record<string, AuthCredential>;

export type AuthStatus = {
  configured: boolean;
  source?: "stored" | "runtime" | "environment" | "fallback";
  label?: string;
};

// ============================================================================
// Storage Backend
// ============================================================================

export interface AuthStorageBackend {
  withLock<T>(fn: (current: string | undefined) => { result: T; next?: string }): T;
}

class FileAuthStorageBackend implements AuthStorageBackend {
  constructor(private authPath: string = join(homedir(), ".pi", "agent", "auth.json")) {}

  private ensureParentDir(): void {
    const dir = dirname(this.authPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  private ensureFileExists(): void {
    if (!existsSync(this.authPath)) {
      writeFileSync(this.authPath, "{}", "utf-8");
      chmodSync(this.authPath, AUTH_FILE_MODE);
    }
  }

  withLock<T>(fn: (current: string | undefined) => { result: T; next?: string }): T {
    this.ensureParentDir();
    this.ensureFileExists();

    // Only READ failures fall back to the empty view. The old catch wrapped
    // EVERYTHING: an exception from fn() (or a failed write) silently re-ran
    // fn(undefined), double-invoking side effects and hiding write errors.
    let current: string | undefined;
    try {
      current = existsSync(this.authPath) ? readFileSync(this.authPath, "utf-8") : undefined;
    } catch {
      return fn(undefined).result;
    }

    const { result, next } = fn(current);
    if (next !== undefined) {
      writeFileSync(this.authPath, next, "utf-8");
      chmodSync(this.authPath, AUTH_FILE_MODE);
    }
    return result;
  }
}

class InMemoryAuthStorageBackend implements AuthStorageBackend {
  private value: string | undefined;

  withLock<T>(fn: (current: string | undefined) => { result: T; next?: string }): T {
    const { result, next } = fn(this.value);
    if (next !== undefined) {
      this.value = next;
    }
    return result;
  }
}

// ============================================================================
// AuthStorage Class
// ============================================================================

/** Provider → env var name for API keys (single source of truth for lookup AND status labels). */
const PROVIDER_ENV_VARS: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  xai: "XAI_API_KEY",
  fireworks: "FIREWORKS_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  mistral: "MISTRAL_API_KEY",
  minimax: "MINIMAX_API_KEY",
  opencode: "OPENCODE_API_KEY",
  kimi: "KIMI_API_KEY",
  azure: "AZURE_OPENAI_API_KEY",
};

export class AuthStorage {
  private data: AuthStorageData = {};
  private runtimeOverrides: Map<string, string> = new Map();
  private fallbackResolver?: (provider: string) => string | undefined;
  private loadError: Error | null = null;
  private errors: Error[] = [];

  private constructor(private storage: AuthStorageBackend) {
    this.reload();
  }

  static create(authPath?: string): AuthStorage {
    return new AuthStorage(new FileAuthStorageBackend(authPath));
  }

  static fromStorage(storage: AuthStorageBackend): AuthStorage {
    return new AuthStorage(storage);
  }

  static inMemory(data: AuthStorageData = {}): AuthStorage {
    const storage = new InMemoryAuthStorageBackend();
    storage.withLock(() => ({ result: undefined, next: JSON.stringify(data, null, 2) }));
    return AuthStorage.fromStorage(storage);
  }

  setRuntimeApiKey(provider: string, apiKey: string): void {
    this.runtimeOverrides.set(provider, apiKey);
  }

  removeRuntimeApiKey(provider: string): void {
    this.runtimeOverrides.delete(provider);
  }

  /**
   * Set API key for a provider and persist to storage.
   *
   * The on-disk file is the source of truth: the previous implementation wrote
   * back the in-memory snapshot and, when that snapshot was empty (unreadable
   * file, load error), wiped every other provider's credential. The
   * `instanceof ... ? undefined : undefined` branch it guarded was dead code.
   */
  setApiKey(provider: string, apiKey: string): void {
    this.set(provider, { type: "api_key", key: apiKey });
  }

  /**
   * Xoá API key của provider (alias của `remove` theo contract UI).
   * Trước đây method này tồn tại trên contract (AgentSessionRuntimeInterface)
   * nhưng không có trên class → luồng xoá key thật throw TypeError lúc runtime
   * và chỉ chạy được trong test nhờ mock. Giờ class thoả thật contract.
   */
  removeApiKey(provider: string): void {
    this.remove(provider);
  }

  /**
   * Get list of providers that have OAuth credentials configured.
   */
  getOAuthProviders(): string[] {
    return Object.keys(this.data).filter(provider => this.data[provider]?.type === 'oauth');
  }

  setFallbackResolver(resolver: (provider: string) => string | undefined): void {
    this.fallbackResolver = resolver;
  }

  private parseStorageData(content: string | undefined): AuthStorageData {
    if (!content) return {};
    try {
      return JSON.parse(content) as AuthStorageData;
    } catch {
      return {};
    }
  }

  reload(): void {
    this.storage.withLock((current) => {
      this.data = this.parseStorageData(current);
      this.loadError = null;
      return { result: undefined };
    });
  }

  private persistProviderChange(provider: string, credential: AuthCredential | undefined): void {
    if (this.loadError) return;

    this.storage.withLock((current) => {
      // Refuse to merge from a corrupt on-disk store: parseStorageData would
      // return {} and writing that back silently DROPS every other provider's
      // credential. Fail loudly instead — the file must be fixed manually.
      if (current !== undefined) {
        try {
          JSON.parse(current);
        } catch {
          throw new Error(
            "Refusing to persist auth changes: on-disk auth store is corrupt JSON. " +
            "Fix or remove the file manually, then retry.",
          );
        }
      }
      const currentData = this.parseStorageData(current);
      const merged: AuthStorageData = { ...currentData };
      if (credential) {
        merged[provider] = credential;
      } else {
        delete merged[provider];
      }
      return { result: undefined, next: JSON.stringify(merged, null, 2) };
    });
  }

  get(provider: string): AuthCredential | undefined {
    return this.data[provider];
  }

  set(provider: string, credential: AuthCredential): void {
    this.data[provider] = credential;
    this.persistProviderChange(provider, credential);
  }

  remove(provider: string): void {
    delete this.data[provider];
    this.persistProviderChange(provider, undefined);
  }

  list(): string[] {
    return Object.keys(this.data);
  }

  has(provider: string): boolean {
    return provider in this.data;
  }

  hasAuth(provider: string): boolean {
    if (this.runtimeOverrides.has(provider)) return true;
    if (this.data[provider]) return true;
    if (this.getEnvApiKey(provider)) return true;
    if (this.fallbackResolver?.(provider)) return true;
    return false;
  }

  getAuthStatus(provider: string): AuthStatus {
    if (this.data[provider]) {
      return { configured: true, source: "stored" };
    }

    if (this.runtimeOverrides.has(provider)) {
      return { configured: false, source: "runtime", label: "--api-key" };
    }

    const envKey = this.getEnvApiKey(provider);
    if (envKey) {
      // Label is the ENV VAR NAME, never the key VALUE: the old code returned
      // the actual secret as `label`, which any UI rendering AuthStatus would
      // display (or log) verbatim.
      return { configured: false, source: "environment", label: this.getEnvApiKeyVar(provider) };
    }

    if (this.fallbackResolver?.(provider)) {
      return { configured: false, source: "fallback", label: "custom provider config" };
    }

    return { configured: false };
  }

  getAll(): AuthStorageData {
    return { ...this.data };
  }

  drainErrors(): Error[] {
    const drained = [...this.errors];
    this.errors = [];
    return drained;
  }

  getApiKey(provider: string, options?: { includeFallback?: boolean }): string | undefined {
    // Runtime override highest priority
    const runtimeKey = this.runtimeOverrides.get(provider);
    if (runtimeKey) {
      return runtimeKey;
    }

    const cred = this.data[provider];

    if (cred?.type === "api_key") {
      return cred.key;
    }

    if (cred?.type === "oauth") {
      // Check if token needs refresh
      if (Date.now() >= cred.expires) {
        // Token expired - in a real implementation, we'd refresh here
        // For now, return undefined so model discovery skips this provider
        return undefined;
      }
      return cred.accessToken;
    }

    // Fall back to environment variable
    const envKey = this.getEnvApiKey(provider);
    if (envKey) return envKey;

    // Fall back to custom resolver
    if (options?.includeFallback !== false) {
      return this.fallbackResolver?.(provider);
    }

    return undefined;
  }

  private getEnvApiKeyVar(provider: string): string | undefined {
    const envVar = PROVIDER_ENV_VARS[provider.toLowerCase()];
    if (envVar && process.env[envVar]) {
      return envVar;
    }

    // Try generic pattern
    const genericKey = `${provider.toUpperCase()}_API_KEY`;
    if (process.env[genericKey]) {
      return genericKey;
    }

    return undefined;
  }

  private getEnvApiKey(provider: string): string | undefined {
    const envVar = this.getEnvApiKeyVar(provider);
    return envVar ? process.env[envVar] : undefined;
  }
}
