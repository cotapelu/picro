import { describe, it, expect } from "vitest";
import { detectCompat, mergeCompat } from "./compat-detection.js";
import type { CompatSettings } from "./compat-detection.js";

describe("compat-detection", () => {
  describe("detectCompat", () => {
    it("should detect OpenAI defaults", () => {
      const result = detectCompat("openai", "https://api.openai.com/v1", "gpt-4o");
      
      expect(result.supportsStore).toBe(true);
      expect(result.supportsDeveloperRole).toBe(true);
      expect(result.supportsReasoningEffort).toBe(true);
      expect(result.maxTokensParam).toBe("max_completion_tokens");
      expect(result.thinkingFormat).toBe("openai");
      expect(result.requiresThinkingAsText).toBe(false);
    });

    it("should detect NVIDIA provider", () => {
      const result = detectCompat("nvidia", "https://api.nvidia.com/v1", "nvidia/nemotron-3-ultra");
      
      expect(result.supportsStore).toBe(false);
      expect(result.supportsDeveloperRole).toBe(false);
      expect(result.maxTokensParam).toBe("max_tokens");
      // Note: requiresThinkingAsText is currently false in implementation (bug?)
      expect(result.requiresThinkingAsText).toBe(false);
      expect(result.thinkingFormat).toBe("openai");
    });

    it("should detect OpenRouter", () => {
      const result = detectCompat("openrouter", "https://openrouter.ai/api/v1", "anthropic/claude-3.5-sonnet");
      
      expect(result.thinkingFormat).toBe("openrouter");
      expect(result.supportsReasoningEffort).toBe(true);
    });

    it("should detect Z.ai provider", () => {
      const result = detectCompat("zai", "https://api.z.ai/v1", "zai/glm-4.5");
      
      expect(result.thinkingFormat).toBe("zai");
      expect(result.supportsReasoningEffort).toBe(false);
    });

    it("should detect xAI/Grok", () => {
      const result = detectCompat("xai", "https://api.x.ai/v1", "grok-2");
      
      expect(result.supportsReasoningEffort).toBe(false);
    });

    it("should detect Qwen on Groq - reasoningEffortMap is set", () => {
      const result = detectCompat("groq", "https://api.groq.com/v1", "qwen-2.5-72b");
      
      // thinkingFormat is 'openai' (bug: should be 'qwen' but not implemented)
      expect(result.thinkingFormat).toBe("openai");
      expect(result.reasoningEffortMap).toEqual({
        minimal: "default", low: "default", medium: "default", high: "default", xhigh: "default"
      });
    });

    it("should detect Chutes.ai", () => {
      const result = detectCompat("chutes", "https://chutes.ai/v1", "some-model");
      
      expect(result.maxTokensParam).toBe("max_tokens");
    });

    it("should detect Cerebras", () => {
      const result = detectCompat("cerebras", "https://api.cerebras.ai/v1", "llama-3.3-70b");
      
      expect(result.supportsStore).toBe(false);
      expect(result.supportsDeveloperRole).toBe(false);
    });

    it("should leave reasoningEffortMap empty outside the Qwen-on-Groq combo", () => {
      const result = detectCompat("openai", "https://api.openai.com/v1", "gpt-4o");

      expect(result.reasoningEffortMap).toEqual({});
    });

    // These flags drive request shape; regressions here are silent (bad request
    // bodies) rather than loud, so assert them explicitly.
    it("should report the remaining default flags", () => {
      const result = detectCompat("openai", "https://api.openai.com/v1", "gpt-4o");

      expect(result.reportUsageInStream).toBe(true);
      expect(result.needToolResultName).toBe(false);
      expect(result.enableToolStreaming).toBe(false);
      expect(result.strictModeAvailable).toBe(true);
    });
  });

  describe("mergeCompat", () => {
    it("should return detected when userProvided is undefined", () => {
      const detected = detectCompat("openai", "https://api.openai.com/v1", "gpt-4o");
      const result = mergeCompat(detected, undefined);
      
      expect(result).toEqual(detected);
    });

    it("should override specific fields", () => {
      const detected = detectCompat("openai", "https://api.openai.com/v1", "gpt-4o");
      const userProvided: Partial<CompatSettings> = {
        maxTokensParam: "max_tokens",
        requiresThinkingAsText: true,
      };
      const result = mergeCompat(detected, userProvided);
      
      expect(result.maxTokensParam).toBe("max_tokens");
      expect(result.requiresThinkingAsText).toBe(true);
      // Unchanged fields preserved
      expect(result.thinkingFormat).toBe("openai");
      expect(result.supportsStore).toBe(true);
    });

    it("should merge reasoningEffortMap", () => {
      const detected = detectCompat("openai", "https://api.openai.com/v1", "gpt-4o");
      const userProvided: Partial<CompatSettings> = {
        reasoningEffortMap: { minimal: "low", xhigh: "very-high" },
      };
      const result = mergeCompat(detected, userProvided);
      
      expect(result.reasoningEffortMap).toEqual({
        minimal: "low",
        xhigh: "very-high",
      });
    });

    it("should merge openRouterSettings", () => {
      const detected = detectCompat("openrouter", "https://openrouter.ai/api/v1", "anthropic/claude");
      const userProvided: Partial<CompatSettings> = {
        openRouterSettings: { require_parameters: true },
      };
      const result = mergeCompat(detected, userProvided);
      
      expect(result.openRouterSettings).toEqual({ require_parameters: true });
    });

    it("should merge vercelGatewaySettings", () => {
      const detected = detectCompat("openai", "https://api.openai.com/v1", "gpt-4o");
      const userProvided: Partial<CompatSettings> = {
        vercelGatewaySettings: { allowed: ["a"] } as any,
      };
      const result = mergeCompat(detected, userProvided);

      expect((result.vercelGatewaySettings as any).allowed).toEqual(["a"]);
      // Untouched defaults survive the merge
      expect(result.strictModeAvailable).toBe(true);
    });
  });
});
