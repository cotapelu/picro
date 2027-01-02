// SPDX-License-Identifier: Apache-2.0

/**
 * Status computation extracted from interactive-controller-base.ts
 * (iteration 131 slice 2a — God Object split, flat-module pattern iter 129/130).
 *
 * Bodies verbatim; `this.X` became explicit `deps` accessors. `runtime` and
 * `status` are stable object references (assigned once in the Base ctor,
 * never reassigned) so they are passed directly and mutated in place;
 * callbacks/phase go through getters/setters (fields mutate after ctor).
 * Pure functions (buildUsageStats/calculateCacheHitPercent/detectPhase) take
 * no deps.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { IndicatorState } from './types.js';
// Type-only import (erased at runtime — no value cycle): RuntimeStatus defined+exported by base.
import type { RuntimeStatus } from './interactive-controller-base.js';
import { formatContextPercent, formatTokensUsage } from '../../utils/context-usage.js';

export interface StatusDeps {
  runtime: AgentSessionRuntimeInterface;
  status: RuntimeStatus;
  getOnStatusChange: () => ((status: RuntimeStatus) => void) | null;
  getOnIndicator: () => ((state: IndicatorState) => void) | null;
  getPhase: () => 'working' | 'reasoning';
  setPhase: (phase: 'working' | 'reasoning') => void;
}

  /** Cập nhật status (model/tokens) từ session sau khi đổi model/thinking. */
export function refreshStatusFromSession(deps: StatusDeps, ): void {
    const session = deps.runtime.session as any;
    applyModelInfo(deps, session);
    applySessionName(deps);
    applyContextUsage(deps);
    applySessionStats(deps);
    deps.getOnStatusChange()?.(deps.status);
  }

export function applyModelInfo(deps: StatusDeps, session: any): void {
    const model = session?.model;
    deps.status.model = model ? `${model.provider}/${model.id}` : deps.status.model;
    deps.status.thinkingLevel = session?.thinkingLevel ?? deps.status.thinkingLevel ?? 'off';
    const routed = session?.routedModel;
    deps.status.routedModel = routed?.model
      ? `${routed.model.provider}/${routed.model.id}`
      : undefined;
  }

export function applySessionName(deps: StatusDeps, ): void {
    const sessionManager = deps.runtime.sessionManager as {
      getSessionName?: () => string;
    } | undefined;
    deps.status.sessionName =
      sessionManager?.getSessionName?.() ?? deps.status.sessionName;
  }

export function applyContextUsage(deps: StatusDeps, ): void {
    const usage =
      (deps.runtime as any).getActualContextUsage?.() ??
      (deps.runtime as any).getContextUsage?.() ??
      (deps.runtime.session as any)?.getContextUsage?.();
    if (!usage) return;
    deps.status.contextPercent = formatContextPercent(usage.percent);
    deps.status.tokens = formatTokensUsage(usage);
  }

export function applySessionStats(deps: StatusDeps, ): void {
    const stats = (deps.runtime as any).getSessionStats?.();
    if (!stats) return;
    deps.status.usage = buildUsageStats(stats);
  }

  /** Dựng usage stats từ session stats (tách khỏi applySessionStats để giảm complexity). */
export function buildUsageStats(stats: any): RuntimeStatus['usage'] {
    const tokens = stats.tokens ?? {};
    const latest = (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0);
    return {
      input: tokens.input ?? 0,
      output: tokens.output ?? 0,
      cacheRead: tokens.cacheRead ?? 0,
      cacheWrite: tokens.cacheWrite ?? 0,
      cost: stats.cost ?? 0,
      cacheHitPercent: calculateCacheHitPercent(tokens, latest),
    };
  }

export function calculateCacheHitPercent(
    tokens: Record<string, unknown>,
    latest: number,
  ): number | undefined {
    const cacheRead = tokens['cacheRead'] ?? 0;
    return latest > 0 ? (Number(cacheRead) / latest) * 100 : undefined;
  }

  /** Cấp độ suy nghĩ đang áp dụng của phiên. */
export function getCurrentThinkingLevel(deps: StatusDeps, ): string {
    const session = deps.runtime.session as any;
    return session?.thinkingLevel ?? 'off';
  }

  /** Các cấp độ suy nghĩ mô hình hiện tại hỗ trợ. */
export function getAvailableThinkingLevels(deps: StatusDeps, ): string[] {
    const session = deps.runtime.session as any;
    if (typeof session?.getAvailableThinkingLevels === 'function') {
      return session.getAvailableThinkingLevels();
    }
    return ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
  }

  /**
   * Cập nhật pha hiện tại.
   * - Cho 'working': luôn phát lại để clear trạng thái 'Retrying...' sau retry.
   * - Cho 'reasoning': chỉ phát khi pha thay đổi (tránh spam khi thinking blocks nối tiếp).
   */
export function setPhase(deps: StatusDeps, phase: 'working' | 'reasoning'): void {
    const shouldEmit = phase === 'working' || deps.getPhase() !== phase;
    deps.setPhase(phase);
    if (shouldEmit) {
      emitIndicator(deps, 
        phase === 'reasoning'
          ? { kind: 'reasoning', message: 'Reasoning' }
          : { kind: 'working', message: 'Working' },
      );
    }
  }

  /**
   * Xác định pha hiện tại từ các content block của assistant message.
   * Block cuối cùng quyết định: thinking → Reasoning, text/toolCall → Working.
   */
export function detectPhase(content: unknown): 'working' | 'reasoning' {
    if (!Array.isArray(content)) return 'working';
    for (let i = content.length - 1; i >= 0; i--) {
      const block = content[i];
      if (!block || typeof block !== 'object') continue;
      const type = (block as { type?: string }).type;
      if (type === 'thinking') return 'reasoning';
      if (type === 'text' || type === 'toolCall') return 'working';
    }
    return 'working';
  }

  /** Phát trạng thái chỉ báo cho view. */
export function emitIndicator(deps: StatusDeps, state: IndicatorState): void {
    deps.getOnIndicator()?.(state);
  }

export function setIsProcessing(deps: StatusDeps, processing: boolean): void {
    deps.status.isProcessing = processing;
    deps.getOnStatusChange()?.(deps.status);
  }
