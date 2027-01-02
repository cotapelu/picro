// SPDX-License-Identifier: Apache-2.0

/**
 * AgentLlmPart — LLM provider state + call logic extracted from AgentBase
 * (iteration 128 — God Object split, base-class 1 cấp).
 *
 * AgentBase extends this class, so every instance member (config / model /
 * providers / retry) stays ON THE INSTANCE — white-box tests accessing them
 * via `as any` are unaffected (precedent iter 117-123 base-class pattern).
 * Bodies are verbatim copies from agent-base.ts; no behavior change.
 *
 * The file-level no-explicit-any disable mirrors agent-base.ts's (verbatim
 * move — `options?: any` provider signatures are pre-existing legacy debt).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { AgentConfig, LLMResponse } from "./types.js";
import { complete, stream, type Model, type Context } from "../llm/index.js";
import { isRetryableLLMError } from "./retry-policy.js";
import { callWithLlmRetry, normalizeLLMResult } from "./agent-helpers.js";

/**
 * LLM-facing state and invocation paths of the agent:
 * - `config` / `model`: assigned by AgentBase's constructor (protected).
 * - `_llmComplete` / `_llmStream`: built-in providers wired by setModel().
 * - `llmComplete` / `llmStream`: the CURRENT providers (built-in or legacy
 *   setLLMProvider/setStreamProvider wrappers) read by AgentLoop wrappers.
 */
export class AgentLlmPart {
  protected config!: AgentConfig;
  protected model?: Model;
  protected llmComplete?: (
    context: Context,
    options?: any,
  ) => Promise<LLMResponse>;
  protected llmStream?: (
    context: Context,
    options?: any,
  ) => AsyncIterable<any> | Promise<AsyncIterable<any>>;

  private _isRetryableError(err: any): boolean {
    // Thin wrapper kept for backward compatibility (tests hit this path).
    return isRetryableLLMError(err);
  }

  private async _callWithRetry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return callWithLlmRetry(fn, signal, {
      maxRetries: this.config.maxRetries,
      baseDelayMs: this.config.retryDelayMs,
      maxDelayMs: this.config.maxRetryDelayMs,
      isRetryable: (err) => this._isRetryableError(err),
    });
  }

  protected _llmComplete = async (
    context: Context,
    options?: any,
  ): Promise<LLMResponse> => {
    if (!this.model) throw new Error("Model not set");
    const signal = options?.signal;
    const model = this.model; // capture to avoid undefined during retries
    return this._callWithRetry(async () => {
      const llmOptions: any = { ...options };
      if (this.config.getApiKey) {
        const apiKey = await this.config.getApiKey(model.provider);
        if (apiKey) llmOptions.apiKey = apiKey;
      }
      const result = await complete(model, context, llmOptions);
      return normalizeLLMResult(result);
    }, signal);
  };

  protected _llmStream = async (
    context: Context,
    options?: any,
  ): Promise<AsyncIterable<any>> => {
    if (!this.model) throw new Error("Model not set");
    const model = this.model;
    // No inner retry here: the agent loop's stream path (AgentLoop.executeLoop)
    // already retries pre-first-token failures with backoff, circuit breaking
    // and auto_retry_start events. Retrying here too would double the attempts.
    const llmOptions: any = { ...options };
    if (this.config.getApiKey) {
      const apiKey = await this.config.getApiKey(model.provider);
      if (apiKey) llmOptions.apiKey = apiKey;
    }
    return stream(model, context, llmOptions);
  };

  /** (legacy) Set LLM provider using old signature; wraps into llmComplete */
  setLLMProvider(
    provider: (
      prompt: string,
      tools: any[],
      options?: any,
    ) => Promise<LLMResponse>,
  ): void {
    this.llmComplete = async (context: Context, options?: any) => {
      const prompt = context.messages.map((m) => (m as any).content).join(""); // simplistic
      const toolDefs = context.tools || [];
      return provider(prompt, toolDefs, options);
    };
  }

  /** (legacy) Set stream provider using old signature; wraps into llmStream */
  setStreamProvider(
    provider: (
      prompt: string,
      tools: any[],
      options?: any,
    ) => AsyncIterable<any> | Promise<AsyncIterable<any>>,
  ): void {
    this.llmStream = async (context: Context, options?: any) => {
      const prompt = context.messages.map((m) => (m as any).content).join("");
      const toolDefs = context.tools || [];
      return provider(prompt, toolDefs, options);
    };
  }
}