// SPDX-License-Identifier: Apache-2.0

/**
 * Markdown/prompt/extension/skill metadata getters — extracted from
 * interactive-controller-base.ts (iteration 131 slice 6d — God Object split,
 * flat-module pattern). Read runtime.session's extensionRunner/promptTemplates/
 * resourceLoader. Base keeps the 5 public getters as thin delegates; the logic
 * lives here. `this.X` became explicit `deps` (MetaDeps: runtime + the stable
 * mermaidMarkdownTransformer field from StatePart).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { MarkdownTransformer } from './renderers/markdown-transform.js';

export interface MetaDeps {
  runtime: AgentSessionRuntimeInterface;
  mermaidMarkdownTransformer: MarkdownTransformer;
}

  /**
   * Lấy danh sách markdown transformers (mermaid + extensions).
   * Dùng cho UserMessage, AssistantMessage, SummaryMessages, CustomMessage, SkillInvocation.
   */
export function getMarkdownTransformers(deps: MetaDeps): readonly MarkdownTransformer[] {
    const extensionTransformers = deps.runtime.session?.extensionRunner?.getMarkdownTransformers?.() ?? [];
    return [deps.mermaidMarkdownTransformer, ...extensionTransformers];
  }

  /** Metadata transformer (Rào cản 2 — function không qua HTTP được). */
export function getMarkdownTransformerMetadata(deps: MetaDeps): Array<{ type: string }> {
    const extensionCount = (deps.runtime.session?.extensionRunner?.getMarkdownTransformers?.() ?? []).length;
    return [{ type: 'mermaid' }, ...Array.from({ length: extensionCount }, () => ({ type: 'extension' }))];
  }

  /**
   * Lấy prompt templates cho autocomplete.
   * Đọc từ resource loader của session (templates người dùng định nghĩa).
   */
export function getPromptTemplates(deps: MetaDeps): Array<{ name: string; description?: string; argumentHint?: string }> {
    const templates = (deps.runtime.session as any)?.promptTemplates ?? [];
    return templates.map((t: any) => ({
      name: t.name,
      description: t.description,
      ...(t.argumentHint ? { argumentHint: t.argumentHint } : {}),
    }));
  }

  /**
   * Lấy extension commands cho autocomplete.
   * Đọc từ extension runner (lệnh do extension đăng ký).
   */
export function getExtensionCommands(deps: MetaDeps): Array<{ name: string; description?: string; argumentHint?: string; getArgumentCompletions?: (prefix: string) => any }> {
    const runner = (deps.runtime.session as any)?.extensionRunner;
    if (!runner?.getRegisteredCommands) return [];
    return runner.getRegisteredCommands().map((cmd: any) => ({
      name: cmd.invocationName ?? cmd.name,
      description: cmd.description,
      ...(cmd.argumentHint ? { argumentHint: cmd.argumentHint } : {}),
      ...(cmd.getArgumentCompletions ? { getArgumentCompletions: cmd.getArgumentCompletions } : {}),
    }));
  }

  /**
   * Lấy skill commands cho autocomplete (kiểu `skill:<name>` như pi-mono).
   * Chỉ lấy skill cho phép model gọi (không lấy disableModelInvocation).
   */
export function getSkillCommands(deps: MetaDeps): Array<{ name: string; description?: string }> {
    const resourceLoader = (deps.runtime.session as any)?.resourceLoader;
    if (typeof resourceLoader?.getSkills !== 'function') return [];
    const { skills } = resourceLoader.getSkills();
    const out: Array<{ name: string; description?: string }> = [];
    for (const skill of skills ?? []) {
      if (!skill?.name) continue;
      if (skill.disableModelInvocation === true) continue;
      out.push({ name: `skill:${skill.name}`, description: skill.description });
    }
    return out;
  }
