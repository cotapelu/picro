// SPDX-License-Identifier: Apache-2.0

/**
 * Tree navigation (branch) extracted from agent-session-base.ts
 * (iteration 130e slice 4b — God Object split, pattern iter 128/129).
 *
 * Bodies verbatim from AgentSessionBase; `this.X` became explicit `deps`
 * accessors (getModel/getAgentState/getExtensionRunner are getters because
 * _model/_agentState/_extensionRunner mutate after construction — value
 * capture would go stale). Refs-analysis before the move: the whole cluster
 * touches only sessionManager/modelRegistry/_model/_agentState/_emit/
 * _extensionRunner — 6 deps, no cross-cluster calls.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { Model } from "../llm/index.js";
import type { ModelRegistry } from "./model-registry.js";
import type { SessionManager, BranchSummaryEntry, SessionEntry } from "./session-manager.js";
import {
  collectEntriesForBranchSummary,
  generateBranchSummary,
  type CollectEntriesResult,
} from "./branch-summarization.js";

/** Outcome của extension hook session_before_tree trong navigateTree. */
export interface TreeNavigationHookOutcome {
  cancelled?: boolean;
  summaryEntry?: BranchSummaryEntry;
  customInstructions?: string;
  replaceInstructions?: boolean;
  label?: string;
}

export interface TreeNavigationDeps {
  sessionManager: SessionManager;
  modelRegistry: ModelRegistry;
  getModel: () => Model | undefined;
  getAgentState: () => any;
  getExtensionRunner: () => any;
  emit: (event: any) => void;
}

export interface NavigateTreeOptions {
  summarize?: boolean;
  customInstructions?: string;
  replaceInstructions?: boolean;
  label?: string;
}

export interface NavigateTreeResult {
  editorText?: string;
  cancelled: boolean;
  aborted?: boolean;
  summaryEntry?: BranchSummaryEntry;
}

/** Body của AgentSessionBase.navigateTree. */
export async function navigateTreeTo(
  deps: TreeNavigationDeps,
  targetId: string,
  options: NavigateTreeOptions = {},
): Promise<NavigateTreeResult> {
  const oldLeafId = deps.sessionManager.getLeafId();

  if (targetId === oldLeafId) {
    return { cancelled: false };
  }

  const targetEntry = getValidatedTreeTarget(deps, targetId, options);

  const { entries: entriesToSummarize, commonAncestorId } = collectEntriesForBranchSummary(
    deps.sessionManager,
    oldLeafId,
    targetId
  );

  // Phase 1: extension hook session_before_tree
  const hook = await runTreeNavigationHook(
    deps,
    targetId, oldLeafId, commonAncestorId, entriesToSummarize, options,
  );
  if (hook?.cancelled) {
    return { cancelled: true };
  }
  if (hook?.summaryEntry) {
    return { cancelled: false, summaryEntry: hook.summaryEntry };
  }
  const customInstructions = hook && hook.customInstructions !== undefined ? hook.customInstructions : options.customInstructions;
  const replaceInstructions = hook && hook.replaceInstructions !== undefined ? hook.replaceInstructions : options.replaceInstructions;
  const label = hook && hook.label !== undefined ? hook.label : options.label;

  // Phase 2: LLM summary (nếu được yêu cầu)
  const summary = await generateNavigationSummary(
    deps,
    options.summarize, entriesToSummarize, { customInstructions, replaceInstructions },
  );
  if (summary.aborted) {
    return { cancelled: true, aborted: true };
  }

  // Phase 3: resolve target + apply branch + emit
  const target = resolveTreeNavigationTarget(targetEntry, targetId);
  return applyTreeNavigation(deps, target, label, summary, oldLeafId);
}

/** Validate target entry tồn tại + model có sẵn cho summarize; trả targetEntry. */
export function getValidatedTreeTarget(
  deps: TreeNavigationDeps,
  targetId: string,
  options: { summarize?: boolean },
): SessionEntry {
  const targetEntry = deps.sessionManager.getEntry(targetId);
  if (!targetEntry) {
    throw new Error(`Entry ${targetId} not found`);
  }
  if (options.summarize && !deps.getModel()) {
    throw new Error('No model available for summarization');
  }
  return targetEntry;
}

/**
 * Extension hook session_before_tree: có thể cancel, trả summary-entry sẵn
 * (kèm branchWithSummary + label), hoặc cập nhật instructions/label.
 * Lỗi extension → bỏ qua, đi tiếp với mặc định (hành vi cũ).
 */
export async function runTreeNavigationHook(
  deps: TreeNavigationDeps,
  targetId: string,
  oldLeafId: string | null,
  commonAncestorId: string | null,
  entriesToSummarize: CollectEntriesResult["entries"],
  options: NavigateTreeOptions,
): Promise<TreeNavigationHookOutcome | undefined> {
  if (!deps.getExtensionRunner()?.hasHandlers('session_before_tree')) {
    return undefined;
  }

  const preparation = {
    targetId,
    oldLeafId,
    commonAncestorId,
    entriesToSummarize,
    userWantsSummary: options.summarize ?? false,
    customInstructions: options.customInstructions,
    replaceInstructions: options.replaceInstructions,
    label: options.label,
  };

  try {
    const result = await deps.getExtensionRunner().emit({
      type: 'session_before_tree',
      preparation,
    });

    if (result?.cancel) {
      return { cancelled: true };
    }
    if (result?.summary && options.summarize) {
      const summaryEntry = createHookSummaryEntry(deps, commonAncestorId, result, options.label);
      return { cancelled: false, summaryEntry };
    }
    return {
      customInstructions: result?.customInstructions,
      replaceInstructions: result?.replaceInstructions,
      label: result?.label,
    };
  } catch (err) {
    // Extension error - continue with default
    return undefined;
  }
}

/** Hook trả summary sẵn: branchWithSummary + label + đọc entry vừa tạo. */
export function createHookSummaryEntry(
  deps: TreeNavigationDeps,
  commonAncestorId: string | null,
  result: { summary: string; details?: any },
  label: string | undefined,
): BranchSummaryEntry {
  const summaryEntryId = deps.sessionManager.branchWithSummary(
    commonAncestorId,
    result.summary,
    result.details,
    true
  );
  if (label) {
    deps.sessionManager.appendLabelChange(summaryEntryId, label);
  }
  return deps.sessionManager.getEntry(summaryEntryId) as BranchSummaryEntry;
}

/**
 * Sinh branch summary qua LLM khi được yêu cầu. Trả {} khi không sinh;
 * { aborted: true } khi bị abort; throw khi thiếu API key / LLM lỗi.
 */
export async function generateNavigationSummary(
  deps: TreeNavigationDeps,
  shouldSummarize: boolean | undefined,
  entriesToSummarize: CollectEntriesResult["entries"],
  instructions: { customInstructions?: string; replaceInstructions?: boolean },
): Promise<{ aborted?: boolean; summaryText?: string; summaryDetails?: any }> {
  const model = deps.getModel();
  if (!shouldSummarize || entriesToSummarize.length === 0 || model === undefined) {
    return {};
  }
  const auth = await deps.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok || !auth.apiKey) {
    throw new Error(`No API key for ${model.provider}/${model.id}`);
  }

  const result = await generateBranchSummary(entriesToSummarize, {
    model,
    apiKey: auth.apiKey,
    headers: auth.headers,
    signal: new AbortController().signal,
    customInstructions: instructions.customInstructions,
    replaceInstructions: instructions.replaceInstructions,
    reserveTokens: 16384,
  });

  if (result.aborted) {
    return { aborted: true };
  }
  if (result.error) {
    throw new Error(result.error);
  }
  return { summaryText: result.summary, summaryDetails: result.details };
}

/** Xác định newLeafId + editorText theo loại target entry (message user / custom_message / khác). */
export function resolveTreeNavigationTarget(
  targetEntry: SessionEntry,
  targetId: string,
): { newLeafId: string | null; editorText?: string } {
  if (targetEntry.type === 'message' && targetEntry.message.role === 'user') {
    // Extract text from message content
    const msg = targetEntry.message;
    let editorText: string | undefined;
    if (typeof msg.content === 'string') {
      editorText = msg.content;
    } else if (Array.isArray(msg.content)) {
      const textBlocks = msg.content.filter((c: any) => c.type === 'text');
      editorText = textBlocks.map((c: any) => c.text).join('');
    }
    return { newLeafId: targetEntry.parentId, editorText };
  }
  if (targetEntry.type === 'custom_message') {
    const editorText =
      typeof targetEntry.content === 'string'
        ? targetEntry.content
        : (targetEntry.content)
            .filter(c => c.type === 'text')
            .map(c => c.text)
            .join('');
    return { newLeafId: targetEntry.parentId, editorText };
  }
  return { newLeafId: targetId };
}

/** Apply branch (summary/resetLeaf/branch) + cập nhật agent history + emit session_tree. */
export function applyTreeNavigation(
  deps: TreeNavigationDeps,
  target: { newLeafId: string | null; editorText?: string },
  label: string | undefined,
  summary: { summaryText?: string; summaryDetails?: any },
  oldLeafId: string | null,
): { editorText?: string; cancelled: boolean; summaryEntry?: BranchSummaryEntry } {
  let summaryEntry: BranchSummaryEntry | undefined;

  if (summary.summaryText) {
    const summaryEntryId = deps.sessionManager.branchWithSummary(
      target.newLeafId,
      summary.summaryText,
      summary.summaryDetails,
      false
    );
    if (label) {
      deps.sessionManager.appendLabelChange(summaryEntryId, label);
    }
    summaryEntry = deps.sessionManager.getEntry(summaryEntryId) as BranchSummaryEntry;
  } else if (target.newLeafId === null) {
    deps.sessionManager.resetLeaf();
  } else {
    deps.sessionManager.branch(target.newLeafId);
  }

  const sessionContext = deps.sessionManager.buildSessionContext();
  deps.getAgentState().history = sessionContext.messages;

  deps.emit({
    type: 'session_tree',
    newLeafId: deps.sessionManager.getLeafId(),
    oldLeafId,
    // Emit the created branch-summary entry so listeners can highlight it.
    summaryEntry: summary.summaryText ? summaryEntry : undefined,
    fromExtension: false,
  });

  return { cancelled: false, editorText: target.editorText, summaryEntry };
}