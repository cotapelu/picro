
/**
 * Model Catalog Auto-Refresh
 * 
 * Auto-refreshing model catalog with ETag/Last-Modified caching.
 * Reference: pi-ai model-catalog.ts, models-store.ts, remote-catalog-provider.ts
 * Self-implemented, no code copying.
 */

const HTTP_STATUS_NOT_MODIFIED = 304;

import { MODELS as GENERATED_MODELS } from './models.generated.js';
import type { Model } from './types.js';
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

export interface ModelCatalogEntry {
  provider: string;
  modelId: string;
  model: Model;
  source: 'local' | 'remote';
  fetchedAt: number;
}

export interface RemoteCatalogConfig {
  provider: string;
  url: string;
  etag?: string;
  lastModified?: string;
}

export interface ModelsStoreEntry {
  models: Record<string, Model>;
  etag?: string;
  lastModified?: string;
  fetchedAt: number;
}

export interface ModelCatalogOptions {
  refreshIntervalMs?: number; // Default 24h
  concurrency?: number;
  onUpdate?: (provider: string, added: number, updated: number) => void;
  onError?: (provider: string, error: Error) => void;
}

interface CatalogState {
  localModels: Record<string, Record<string, Model>>;
  remoteCatalogs: Map<string, ModelsStoreEntry>;
  refreshTimer?: ReturnType<typeof setInterval>;
  isRefreshing: boolean;
}

// Time constants (ms)
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

const DEFAULT_REFRESH_INTERVAL = HOURS_PER_DAY * MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MS_PER_SECOND; // 24h
const DEFAULT_CONCURRENCY = 3;
const FETCH_TIMEOUT_MS = 30000;

function countModelDiff(
  providerModels: Record<string, Model> | undefined,
  models: Record<string, Model>,
): { added: number; updated: number } {
  const added = Object.keys(models).filter(k => !providerModels?.[k]).length;
  const updated = Object.keys(models).filter(k => providerModels?.[k] && JSON.stringify(providerModels[k]) !== JSON.stringify(models[k])).length;
  return { added, updated };
}

function updateRemoteCatalog(
  state: CatalogState,
  provider: string,
  models: Record<string, Model>,
  response: Response,
  options: ModelCatalogOptions,
  added: number,
  updated: number,
) {
  state.remoteCatalogs.set(provider, {
    models,
    etag: response.headers.get('etag') ?? undefined,
    lastModified: response.headers.get('last-modified') ?? undefined,
    fetchedAt: Date.now(),
  });

  options.onUpdate?.(provider, added, updated);
}

export class ModelCatalog {
  private state: CatalogState;
  private options: Required<ModelCatalogOptions>;

  constructor(options: ModelCatalogOptions = {}) {
    this.options = {
      refreshIntervalMs: options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL,
      concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
      onUpdate: options.onUpdate ?? (() => { /* mặc định: không phát thông báo cập nhật */ }),
      onError: options.onError ?? ((provider, error) => {
        logger.warn(`[model-catalog] ${provider}: ${error.message}`);
      }),
    };

    this.state = {
      localModels: { ...GENERATED_MODELS },
      remoteCatalogs: new Map(),
      isRefreshing: false,
    };
  }

  /**
   * Initialize catalog - load local models and start refresh timer
   */
  async initialize(): Promise<void> {
    await this.refreshAll();
    this.startRefreshTimer();
  }

  /**
   * Start periodic refresh timer
   */
  private startRefreshTimer(): void {
    if (this.state.refreshTimer) {
      clearInterval(this.state.refreshTimer);
    }
    this.state.refreshTimer = setInterval(() => {
      this.refreshAll().catch(err => {
        logger.error('[model-catalog] Scheduled refresh failed:', { error: err });
      });
    }, this.options.refreshIntervalMs);
  }

  /**
   * Stop refresh timer
   */
  stop(): void {
    if (this.state.refreshTimer) {
      clearInterval(this.state.refreshTimer);
      this.state.refreshTimer = undefined;
    }
  }

  /**
   * Refresh all remote catalogs
   */
  async refreshAll(): Promise<void> {
    if (this.state.isRefreshing) return;
    this.state.isRefreshing = true;

    try {
      const providers = Object.keys(this.state.localModels);
      await this.refreshProviders(providers);
    } finally {
      this.state.isRefreshing = false;
    }
  }

  /**
   * Refresh specific providers
   */
  async refreshProviders(providers: string[]): Promise<void> {
    await this.runWithConcurrency(providers, provider => this.refreshProvider(provider), this.options.concurrency);
  }

  /**
   * Refresh a single provider's catalog
   */
  private async refreshProvider(provider: string): Promise<void> {
    try {
      const catalogUrl = this.getCatalogUrl(provider);
      if (!catalogUrl) return;

      const existing = this.state.remoteCatalogs.get(provider);
      const headers: Record<string, string> = {};
      
      if (existing?.etag) {
        headers['If-None-Match'] = existing.etag;
      }
      if (existing?.lastModified) {
        headers['If-Modified-Since'] = existing.lastModified;
      }

      const response = await fetch(catalogUrl, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      
      if (response.status === HTTP_STATUS_NOT_MODIFIED) {
        // Not modified, update fetchedAt
        if (existing) {
          existing.fetchedAt = Date.now();
        }
        return;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json() as Record<string, Model>;
      const models = this.normalizeModels(provider, data);

      // Tính added/updated TRƯỚC khi merge vào localModels, nếu không
      // countModelDiff() sẽ thấy merged (đã chứa models) ⇒ added/updated luôn
      // bằng 0 ⇒ onUpdate chỉ báo (provider, 0, 0) mãi mãi.
      const previous = this.state.localModels[provider];
      const { added, updated } = countModelDiff(previous, models);

      // Merge with local models (local overrides)
      const merged = { ...previous, ...models };
      this.state.localModels[provider] = merged;

      updateRemoteCatalog(this.state, provider, models, response, this.options, added, updated);
    } catch (error) {
      handleRefreshError(provider, error, this.options.onError);
    }
  }

  /**
   * Get catalog URL for provider
   */
  private getCatalogUrl(provider: string): string | undefined {
    // In a real implementation, this would map providers to their catalog URLs
    // For now, return undefined to skip remote fetching
    const catalogUrls: Record<string, string> = {
      // Example URLs (would be configured):
      // 'openai': 'https://api.openai.com/v1/models',
      // 'anthropic': 'https://api.anthropic.com/v1/models',
    };
    return catalogUrls[provider];
  }

  /**
   * Normalize provider model data
   */
  private normalizeModels(provider: string, data: Record<string, any>): Record<string, Model> {
    const models: Record<string, Model> = {};
    for (const [id, model] of Object.entries(data)) {
      // Normalize to our Model interface
      // Spread payload TRƯỚC, field đã chuẩn hoá SAU — nếu không, payload từ xa có
      // thể ghi đè `provider`/`id` (entry của provider này mang tên provider khác).
      models[id] = {
        ...model,
        id: withDefault(model.id, id),
        name: withDefault(model.name, id),
        api: withDefault(model.api, 'openai'),
        provider,
        baseUrl: withDefault(model.baseUrl, ''),
        reasoning: withDefault(model.reasoning, false),
        input: withDefault(model.input, ['text']),
        cost: withDefault(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
        contextWindow: withDefault(model.contextWindow, 0),
        maxTokens: withDefault(model.maxTokens, 0),
      };
    }
    return models;
  }

  /**
   * Get all models (local + remote merged)
   */
  getModels(provider: string): Model[] {
    return Object.values(this.state.localModels[provider] ?? {});
  }

  /**
   * Get single model
   */
  getModel(provider: string, modelId: string): Model | undefined {
    return this.state.localModels[provider]?.[modelId];
  }

  /**
   * Get all providers
   */
  getProviders(): string[] {
    return Object.keys(this.state.localModels);
  }

  /**
   * Get catalog status
   */
  getStatus(): { providers: string[]; lastRefresh: Record<string, number>; isRefreshing: boolean } {
    const lastRefresh: Record<string, number> = {};
    for (const [provider, entry] of this.state.remoteCatalogs) {
      lastRefresh[provider] = entry.fetchedAt;
    }
    return {
      providers: this.getProviders(),
      lastRefresh,
      isRefreshing: this.state.isRefreshing,
    };
  }

  private async runWithConcurrency<T>(items: T[], fn: (item: T) => Promise<void>, concurrency: number): Promise<void> {
    // Queue DÙNG CHUNG giữa mọi worker: mỗi phần tử chỉ được xử lý đúng 1 lần
    // và in-flight không vượt `concurrency`. (Bug cũ: đệ quy copy […items] nên
    // mỗi worker có queue riêng ⇒ fetch trùng, vượt concurrency.)
    const queue = [...items];

    const runNext = async (): Promise<void> => {
      const item = queue.shift();
      if (item === undefined) return;
      try {
        await fn(item);
      } finally {
        await runNext();
      }
    };

    const promises = Array.from({ length: Math.min(concurrency, items.length) }, () => runNext());
    await Promise.all(promises);
  }
}

function handleRefreshError(
  provider: string,
  error: unknown,
  onError: (provider: string, error: Error) => void,
): void {
  if (error instanceof Error && error.name === 'AbortError') return;
  onError(provider, error instanceof Error ? error : new Error(String(error)));
}

export function createModelCatalog(options?: ModelCatalogOptions): ModelCatalog {
  return new ModelCatalog(options);
}

/** Return the override when present, otherwise the fallback. */
function withDefault<T>(value: T | undefined, fallback: T): T {
  return value ?? fallback;
}
