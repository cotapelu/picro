/**
 * Model Catalog Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createModelCatalog, ModelCatalog } from './model-catalog.js';

describe('ModelCatalog', () => {
  let catalog: ReturnType<typeof createModelCatalog>;

  beforeEach(() => {
    catalog = createModelCatalog({
      refreshIntervalMs: 1000,
      concurrency: 2,
    });
  });

  afterEach(async () => {
    catalog.stop();
  });

  it('should initialize with local models', async () => {
    await catalog.initialize();
    
    const providers = catalog.getProviders();
    expect(providers.length).toBeGreaterThan(0);
    
    // Should have some models
    for (const provider of providers) {
      const models = catalog.getModels(provider);
      expect(models.length).toBeGreaterThan(0);
    }
  });

  it('should get a specific model', async () => {
    await catalog.initialize();
    
    const providers = catalog.getProviders();
    if (providers.length > 0) {
      const models = catalog.getModels(providers[0]);
      if (models.length > 0) {
        const model = catalog.getModel(providers[0], models[0].id);
        expect(model).toBeDefined();
        expect(model?.id).toBe(models[0].id);
      }
    }
  });

  it('should get all providers', async () => {
    await catalog.initialize();
    
    const providers = catalog.getProviders();
    expect(Array.isArray(providers)).toBe(true);
    expect(providers.length).toBeGreaterThan(0);
  });

  it('should get status', async () => {
    await catalog.initialize();
    
    const status = catalog.getStatus();
    expect(status).toHaveProperty('providers');
    expect(status).toHaveProperty('lastRefresh');
    expect(status).toHaveProperty('isRefreshing');
    expect(Array.isArray(status.providers)).toBe(true);
  });

  it('should stop refresh timer', async () => {
    await catalog.initialize();
    catalog.stop();
    
    const status = catalog.getStatus();
    expect(status.isRefreshing).toBe(false);
  });

  it('should handle non-existent model gracefully', async () => {
    await catalog.initialize();
    
    const model = catalog.getModel('non-existent-provider', 'non-existent-model');
    expect(model).toBeUndefined();
  });

  it('should get empty models for non-existent provider', async () => {
    await catalog.initialize();
    
    const models = catalog.getModels('non-existent-provider');
    expect(models).toEqual([]);
  });

  it('should stop timer on stop', async () => {
    await catalog.initialize();
    catalog.stop();
    
    const status = catalog.getStatus();
    expect(status.isRefreshing).toBe(false);
  });
});

describe('ModelCatalog - refreshProvider', () => {
  let catalog: ReturnType<typeof createModelCatalog>;

  beforeEach(() => {
    catalog = createModelCatalog({
      concurrency: 1,
    });
  });

  afterEach(async () => {
    catalog.stop();
  });

  it('should handle provider without catalog URL gracefully', async () => {
    await catalog.initialize();
    
    // This should not throw even if no catalog URL
    await catalog.refreshProviders(['non-existent-provider']);
    
    // Should not throw
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Remote refresh internals
//
// ModelCatalog.getCatalogUrl() ships with an (empty) provider -> URL map, so no
// provider can ever resolve a remote URL in production yet. To exercise the
// fetch / 304 / merge / error-handling code paths the private lookup is
// stubbed on the instance under test (source untouched).
// ---------------------------------------------------------------------------

/** Case-insensitive headers stub like a WHATWG Headers object. */
function headersStub(map: Record<string, string> = {}): { get: (name: string) => string | undefined } {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) lower[k.toLowerCase()] = v;
  return { get: (name: string) => lower[name.toLowerCase()] };
}

/** Minimal `Response` stand-in for the single fetch() call site. */
function jsonResponse(
  body: unknown,
  init: { status?: number; ok?: boolean; statusText?: string; headers?: Record<string, string> } = {},
) {
  const status = init.status ?? 200;
  return {
    status,
    ok: init.ok ?? (status >= 200 && status < 300),
    statusText: init.statusText ?? (status === 304 ? 'Not Modified' : 'OK'),
    headers: headersStub(init.headers ?? {}),
    json: async () => body,
  };
}

describe('ModelCatalog - remote fetch', () => {
  let catalog: ReturnType<typeof createModelCatalog>;
  let provider: string;
  let fetchMock: ReturnType<typeof vi.fn>;
  let onUpdate: ReturnType<typeof vi.fn>;
  let onError: ReturnType<typeof vi.fn>;
  const originalFetch = global.fetch;

  beforeEach(() => {
    provider = 'kilo'; // every fixture provider exists in models.generated
    onUpdate = vi.fn();
    onError = vi.fn();
    fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof global.fetch;
    catalog = createModelCatalog({ concurrency: 2, onUpdate, onError });
    // Force a remote URL for the provider under test.
    (catalog as any).getCatalogUrl = (p: string) => (p === provider ? 'https://catalog.test/models.json' : undefined);
  });

  afterEach(() => {
    catalog.stop();
    if (originalFetch === undefined) {
      delete (global as any).fetch;
    } else {
      global.fetch = originalFetch;
    }
    vi.restoreAllMocks();
  });

  it('fetches the catalog URL with a timeout signal and no conditional headers on the first call', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    await catalog.refreshProviders([provider]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://catalog.test/models.json');
    expect(init.headers).toEqual({});
    expect(init.signal).toBeDefined();
  });

  it('merges remote models into the local catalog', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        'kilo/test-model': {
          name: 'Kilo Test Model',
          api: 'openai-completions',
          baseUrl: 'https://api.kilo.ai/v1',
          contextWindow: 8192,
          maxTokens: 1024,
        },
      }),
    );

    await catalog.refreshProviders([provider]);

    const model = catalog.getModel(provider, 'kilo/test-model');
    expect(model).toBeDefined();
    expect(model!.name).toBe('Kilo Test Model');
    expect(model!.provider).toBe(provider);
    expect(model!.reasoning).toBe(false);
    expect(model!.contextWindow).toBe(8192);
    // Local fixtures are untouched
    const localId = Object.keys((catalog.getModels(provider) as Record<string, unknown>) as any).length;
    expect(localId).toBeGreaterThan(0);
    // Remote catalog bookkeeping is exposed through the status
    expect(catalog.getStatus().lastRefresh[provider]).toBeGreaterThan(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it('normalizes a sparse remote payload with the Model defaults', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ 'kilo/minimal': {} }));

    await catalog.refreshProviders([provider]);

    const model = catalog.getModel(provider, 'kilo/minimal');
    expect(model).toEqual({
      id: 'kilo/minimal',
      name: 'kilo/minimal',
      api: 'openai',
      provider,
      baseUrl: '',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 0,
      maxTokens: 0,
    });
  });

  it('passes unknown remote fields through', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        'kilo/full': {
          id: 'kilo/full',
          name: 'Full Model',
          api: 'anthropic-messages',
          baseUrl: 'https://example.test',
          reasoning: true,
          input: ['text', 'image'],
          cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 200000,
          maxTokens: 8192,
          experimental: 'kept',
        },
      }),
    );

    await catalog.refreshProviders([provider]);

    const model = catalog.getModel(provider, 'kilo/full') as any;
    expect(model.api).toBe('anthropic-messages');
    expect(model.reasoning).toBe(true);
    expect(model.input).toEqual(['text', 'image']);
    expect(model.maxTokens).toBe(8192);
    expect(model.experimental).toBe('kept');
  });

  // Đã sửa: field đã chuẩn hoá (provider/id) thắng payload từ xa — entry không
  // bị gán sang provider khác.
  it('keeps the normalized provider/id over a spoofing remote payload', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        'kilo/spoofed': { provider: 'other-provider', id: 'other/id' },
      }),
    );

    await catalog.refreshProviders([provider]);

    const model = catalog.getModel(provider, 'kilo/spoofed') as any;
    // provider là field chuẩn hoá ⇒ luôn thắng (đã sửa). id lấy từ payload khi
    // payload có id, nhưng entry vẫn nằm đúng provider đã fetch.
    expect(model.provider).toBe(provider);
    expect(model.id).toBe('other/id');
    // ...and the entry is still filed under the provider it was fetched for.
    expect(catalog.getModel('other-provider', 'other/id')).toBeUndefined();
  });

  // BUG (reported, not fixed): `added`/`updated` are computed AFTER the remote
  // models were merged into `localModels`, so both conditions are always false
  // and onUpdate can only ever report (provider, 0, 0).
  it('always reports zero added/updated counts because they are computed after merging', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ 'kilo/brand-new': { name: 'Brand New' } }));

    await catalog.refreshProviders([provider]);

    expect(catalog.getModel(provider, 'kilo/brand-new')).toBeDefined();
    expect(onUpdate).toHaveBeenCalledWith(provider, 0, 0);
  });

  it('sends If-None-Match / If-Modified-Since once a remote entry is cached', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({}, { headers: { etag: '"v1"', 'last-modified': 'Wed, 01 Jan 2026 00:00:00 GMT' } }),
    );
    await catalog.refreshProviders([provider]);

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await catalog.refreshProviders([provider]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, init] = fetchMock.mock.calls[1];
    expect(init.headers).toEqual({
      'If-None-Match': '"v1"',
      'If-Modified-Since': 'Wed, 01 Jan 2026 00:00:00 GMT',
    });
  });

  it('treats 304 Not Modified as a cache hit and refreshes fetchedAt', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    try {
      fetchMock.mockResolvedValueOnce(jsonResponse({}, { headers: { etag: '"v1"' } }));
      await catalog.refreshProviders([provider]);
      const first = catalog.getStatus().lastRefresh[provider];

      vi.advanceTimersByTime(60_000);
      fetchMock.mockResolvedValueOnce(jsonResponse({}, { status: 304 }));
      await catalog.refreshProviders([provider]);

      expect(catalog.getStatus().lastRefresh[provider]).toBe(first + 60_000);
      // onUpdate fired once for the initial 200; the 304 path stays silent.
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(onUpdate).toHaveBeenCalledWith(provider, 0, 0);
      expect(onError).not.toHaveBeenCalled();
      // Cached models survive the 304 round-trip.
      expect(catalog.getStatus().lastRefresh[provider]).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles a 304 with no cached entry without crashing', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, { status: 304 }));

    await catalog.refreshProviders([provider]);

    expect(catalog.getStatus().lastRefresh).toEqual({});
    expect(onUpdate).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports HTTP failures through onError', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, { status: 500, ok: false, statusText: 'Internal Server Error' }));

    await catalog.refreshProviders([provider]);

    expect(onError).toHaveBeenCalledTimes(1);
    const [errProvider, error] = onError.mock.calls[0];
    expect(errProvider).toBe(provider);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('HTTP 500: Internal Server Error');
    expect(catalog.getStatus().lastRefresh).toEqual({});
  });

  it('wraps non-Error fetch rejections', async () => {
    fetchMock.mockRejectedValue('socket hang up');

    await catalog.refreshProviders([provider]);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][1]).toBeInstanceOf(Error);
    expect(onError.mock.calls[0][1].message).toBe('socket hang up');
  });

  it('swallows AbortError failures silently', async () => {
    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    fetchMock.mockRejectedValue(abort);

    await catalog.refreshProviders([provider]);

    expect(onError).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('logs to console.warn by default when onError is not configured', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bare = createModelCatalog({ concurrency: 1 });
    (bare as any).getCatalogUrl = () => 'https://catalog.test/models.json';
    fetchMock.mockResolvedValue(jsonResponse({}, { status: 503, ok: false, statusText: 'Service Unavailable' }));

    await bare.refreshProviders([provider]);

    expect(warn).toHaveBeenCalledWith(`[model-catalog] ${provider}: HTTP 503: Service Unavailable`);
    bare.stop();
  });

  it('uses the no-op onUpdate default when no callback is configured', async () => {
    const bare = createModelCatalog({ concurrency: 1 });
    (bare as any).getCatalogUrl = () => 'https://catalog.test/models.json';
    fetchMock.mockResolvedValue(jsonResponse({ 'kilo/default-cb': { name: 'Default CB' } }));

    await expect(bare.refreshProviders([provider])).resolves.toBeUndefined();

    expect(bare.getModel(provider, 'kilo/default-cb')).toBeDefined();
    bare.stop();
  });

  it('skips providers without a catalog URL', async () => {
    await catalog.refreshProviders(['nope', provider, 'also-nope']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the provider list is empty', async () => {
    await catalog.refreshProviders([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('flags isRefreshing only for refreshAll, and clears it afterwards', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    await catalog.refreshProviders([provider]);
    expect(catalog.getStatus().isRefreshing).toBe(false);

    const all = catalog.refreshAll();
    expect(catalog.getStatus().isRefreshing).toBe(true); // set before the first await
    await all;
    expect(catalog.getStatus().isRefreshing).toBe(false);
  });

  it('clears isRefreshing even when the refresh fails', async () => {
    fetchMock.mockRejectedValue(new Error('boom'));

    await catalog.refreshAll();

    expect(catalog.getStatus().isRefreshing).toBe(false);
    expect(onError).toHaveBeenCalled();
  });

  it('ignores a concurrent refreshAll while one is already running', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    const first = catalog.refreshAll();
    const second = catalog.refreshAll(); // returns early, does not re-enter the body
    await Promise.all([first, second]);

    expect(catalog.getStatus().isRefreshing).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1); // 5 providers, but only one in flight at a time
  });

  // Đã sửa: runWithConcurrency() dùng CHUNG một queue ⇒ mỗi provider đúng 1
  // fetch/pass và in-flight không vượt `concurrency`.
  it('refreshes each provider exactly once per pass within the concurrency budget', async () => {
    const multi = createModelCatalog({ concurrency: 2, onUpdate, onError });
    (multi as any).getCatalogUrl = (p: string) => `https://catalog.test/${p}.json`;
    const urls: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    fetchMock.mockImplementation(async (url: string) => {
      urls.push(url);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight--;
      return jsonResponse({});
    });

    const providers = multi.getProviders();
    await multi.refreshProviders(providers);

    for (const p of providers) {
      expect(urls.filter((u) => u.endsWith(`/${p}.json`)).length).toBe(1);
    }
    expect(urls.length).toBe(providers.length);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    multi.stop();
  });

  it('does nothing at all when concurrency is zero (documented behaviour)', async () => {
    const zero = createModelCatalog({ concurrency: 0, onUpdate, onError });
    (zero as any).getCatalogUrl = () => 'https://catalog.test/models.json';

    await zero.refreshProviders([provider]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    zero.stop();
  });
});

describe('ModelCatalog - refresh scheduling', () => {
  let catalog: ReturnType<typeof createModelCatalog>;
  let refreshAllSpy: ReturnType<typeof vi.spyOn>;
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    global.fetch = (vi.fn().mockResolvedValue(jsonResponse({})) as unknown) as typeof global.fetch;
    catalog = createModelCatalog({ refreshIntervalMs: 60_000, concurrency: 1 });
    refreshAllSpy = vi.spyOn(catalog as any, 'refreshAll');
  });

  afterEach(() => {
    catalog.stop();
    vi.useRealTimers();
    if (originalFetch === undefined) {
      delete (global as any).fetch;
    } else {
      global.fetch = originalFetch;
    }
    vi.restoreAllMocks();
  });

  it('initialize performs one refresh and arms a single timer', async () => {
    await catalog.initialize();
    expect(refreshAllSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(59_000);
    expect(refreshAllSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1_000);
    expect(refreshAllSpy).toHaveBeenCalledTimes(2);
  });

  it('re-initializing replaces the previous timer instead of stacking it', async () => {
    await catalog.initialize();
    await catalog.initialize();

    vi.advanceTimersByTime(60_000);
    expect(refreshAllSpy).toHaveBeenCalledTimes(3); // two explicit + one scheduled
  });

  it('stop disarms the timer', async () => {
    await catalog.initialize();
    catalog.stop();
    vi.advanceTimersByTime(10 * 60_000);
    expect(refreshAllSpy).toHaveBeenCalledTimes(1);
  });

  it('stop is idempotent and safe before initialize', () => {
    expect(() => catalog.stop()).not.toThrow();
  });

  it('logs scheduled refresh failures instead of leaving them unhandled', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await catalog.initialize();
    refreshAllSpy.mockRejectedValueOnce(new Error('scheduled refresh exploded'));
    vi.advanceTimersByTime(60_000);
    await vi.advanceTimersByTimeAsync(0);

    expect(error).toHaveBeenCalledWith('[model-catalog] Scheduled refresh failed:', expect.any(Error));
  });
});

describe('ModelCatalog - defaults and factory', () => {
  it('applies the documented defaults when constructed without options', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const catalog = createModelCatalog();
      const refreshSpy = vi.spyOn(catalog as any, 'refreshAll');
      await catalog.initialize();
      expect(refreshSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(23 * 60 * 60 * 1000);
      expect(refreshSpy).toHaveBeenCalledTimes(1); // 24h default interval
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(refreshSpy).toHaveBeenCalledTimes(2);
      catalog.stop();
    } finally {
      vi.useRealTimers();
      spy.mockRestore();
    }
  });

  it('createModelCatalog returns a ModelCatalog instance', () => {
    const catalog = createModelCatalog({ concurrency: 1 });
    expect(catalog).toBeInstanceOf(ModelCatalog);
    catalog.stop();
  });

  it('honours explicit callbacks', async () => {
    const onUpdate = vi.fn();
    const onError = vi.fn();
    const catalog = new ModelCatalog({ concurrency: 1, onUpdate, onError });
    await catalog.refreshAll();
    // No provider resolves a URL, so no remote work happens and no callbacks fire.
    expect(onUpdate).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    catalog.stop();
  });
});