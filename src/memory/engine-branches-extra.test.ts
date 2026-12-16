// SPDX-License-Identifier: Apache-2.0
// Branch coverage cho MemoryEngine: defaults, early-return, prefilter, metrics.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MemoryEngine } from './engine.js';
import { MemoryStore } from './storage.js';
import { existsSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

describe('MemoryEngine — constructor defaults', () => {
  let testDir: string;

  beforeEach(() => {
    testDir = join(tmpdir(), `picro-engine-defaults-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
  });

  it('applies documented defaults when config omits them', async () => {
    const engine = new MemoryEngine({ store: new MemoryStore(join(testDir, 'd1.json')) });
    const metrics = await engine.getMetrics();
    // Với 0 query: avgLatency = 0, avgScore = 0, p95 = 0 (các nhánh guard).
    expect(metrics.queryCount).toBe(0);
    expect(metrics.avgQueryLatencyMs).toBe(0);
    expect(metrics.avgResultScore).toBe(0);
    expect(metrics.p95QueryLatencyMs).toBe(0);
  });

  it('honours explicit config over the defaults', async () => {
    const engine = new MemoryEngine({
      store: new MemoryStore(join(testDir, 'd2.json')),
      maxMemories: 7,
      cacheTTL: 1234,
      topK: 3,
      forgettingDays: 2,
      adaptiveThresholds: [9, 6, 3, 0],
    });
    await engine.add('some content', 'read_file', { filePath: '/x' });
    const res = await engine.recall('some content');
    expect(res.memories.length).toBeLessThanOrEqual(3);
  });
});

describe('MemoryEngine — query branches', () => {
  let testDir: string;
  let store: MemoryStore;
  let engine: MemoryEngine;

  beforeEach(() => {
    testDir = join(tmpdir(), `picro-engine-q-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
    store = new MemoryStore(join(testDir, 'memory.json'));
    engine = new MemoryEngine({ store, project: 'p', topK: 5 });
  });

  afterEach(async () => {
    await engine.clear();
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
  });

  it('returns empty results for an empty store (early return before scoring)', async () => {
    const res = await engine.recall('anything');
    expect(res.memories).toEqual([]);
    expect(res.scores).toEqual([]);
  });

  it('skips prefilter when the query has no usable words', async () => {
    await engine.add('alpha content', 'read_file', { filePath: '/a' });
    // Chỉ toàn dấu câu → normalizedQuery rỗng → queryWords = [] → nhánh false.
    const res = await engine.recall('!!!');
    expect(Array.isArray(res.memories)).toBe(true);
  });

  it('uses the prefiltered set only when it is large enough', async () => {
    for (let i = 0; i < 12; i++) {
      await engine.add(`doc number ${i}`, 'read_file', { filePath: `/docs/file-${i}.md` });
    }
    // prefilterMinCandidates mặc định = topK*2 = 10; prefilter khớp filePath
    // 'docs' cho ≥10 ứng viên ⇒ dùng bộ lọc.
    const res = await engine.recall('docs');
    expect(res.memories.length).toBeGreaterThan(0);
    expect(res.memories.length).toBeLessThanOrEqual(5);
  });

  it('falls back to all memories when the prefilter is too small', async () => {
    await engine.add('alpha', 'read_file', { filePath: '/a' });
    await engine.add('beta', 'read_file', { filePath: '/b' });
    const res = await engine.recall('alpha');
    expect(res.memories.length).toBeGreaterThan(0);
  });

  it('records latency samples and exposes p95 after several queries', async () => {
    await engine.add('alpha content', 'read_file', { filePath: '/a' });
    await engine.recall('alpha');
    await engine.recall('beta');
    await engine.recall('gamma');
    const metrics = await engine.getMetrics();
    expect(metrics.queryCount).toBeGreaterThan(0);
    expect(metrics.p95QueryLatencyMs).toBeGreaterThanOrEqual(0);
    expect(metrics.avgResultScore).toBeGreaterThanOrEqual(0);
  });
});

describe('MemoryEngine — getMetrics guards', () => {
  let testDir: string;
  beforeEach(() => {
    testDir = join(tmpdir(), `picro-engine-m-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
  });
  afterEach(() => {
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
  });

  it('reports zeroed metrics with no queries and no memories', async () => {
    const engine = new MemoryEngine({ store: new MemoryStore(join(testDir, 'm.json')) });
    const metrics = await engine.getMetrics();
    expect(metrics.queryCount).toBe(0);
    expect(metrics.memoryCount).toBe(0);
    expect(metrics.avgQueryLatencyMs).toBe(0);
    expect(metrics.p95QueryLatencyMs).toBe(0);
    expect(metrics.avgResultScore).toBe(0);
    expect(metrics.cacheHitRate).toBeGreaterThanOrEqual(0);
  });
});