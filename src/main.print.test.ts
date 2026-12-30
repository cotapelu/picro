// src/main.print.test.ts — Unit tests for print mode (EVOLUTION.md: Unit Tests for Modes)
import { describe, it, expect } from 'vitest';
import { formatPrintResult } from './main.js';

describe('formatPrintResult (print mode)', () => {
  it('renders base model line without perf', () => {
    const result = formatPrintResult(
      { model: { id: 'gpt-4o', provider: 'openai' }, thinkingLevel: 'high' },
      null,
    );
    expect(result).toBe('gpt-4o (openai) thinking=high');
  });

  it('renders base model line with thinkingLevel undefined', () => {
    const result = formatPrintResult(
      { model: { id: 'claude-3', provider: 'anthropic' }, thinkingLevel: undefined },
      null,
    );
    expect(result).toBe('claude-3 (anthropic) thinking=off');
  });

  it('renders with perf stats', () => {
    const result = formatPrintResult(
      { model: { id: 'nemotron', provider: 'nvidia' }, thinkingLevel: 'medium' },
      {
        sampleCount: 5,
        timeSpanMS: 1200,
        avgCpuUserMS: 45.5,
        avgCpuSystemMS: 12.3,
        avgRSSMB: 256.7,
        avgHeapUsedMB: 128.2,
        peakRSSMB: 384.1,
        peakHeapUsedMB: 192.5,
      },
    );
    expect(result).toContain('nemotron (nvidia) thinking=medium');
    expect(result).toContain('perf: samples=5 spanMs=1200');
    expect(result).toContain('avgCpuUserMs=46');
    expect(result).toContain('avgCpuSystemMs=12');
    expect(result).toContain('avgRssMb=257');
    expect(result).toContain('avgHeapMb=128');
    expect(result).toContain('peakRssMb=384');
    expect(result).toContain('peakHeapMb=193');
  });
});
