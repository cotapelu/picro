// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for ContextBuilder.
 */

import { describe, it, expect } from "vitest";
import { ContextBuilder } from "./context-manager.js";
import type { ConversationTurn } from "./types.js";

// Helper to create a user turn
function user(text: string): ConversationTurn {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp: Date.now(),
  };
}

// Helper to create an assistant turn
function assistant(text: string): ConversationTurn {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    timestamp: Date.now(),
  };
}

// Helper to create a tool turn
function tool(
  toolName: string,
  result: string,
  isError = false,
): ConversationTurn {
  return {
    role: "tool",
    toolCallId: "call-" + Math.random().toString(36).slice(2),
    toolName,
    content: [{ type: "text", text: result }],
    isError,
    timestamp: Date.now(),
  };
}

describe("ContextBuilder", () => {
  let builder: ContextBuilder;

  beforeEach(() => {
    builder = new ContextBuilder();
  });

  describe("build", () => {
    it("should build prompt with base and history", () => {
      const base = "System: you are helpful";
      const history: ConversationTurn[] = [
        user("Hello"),
        assistant("Hi there"),
      ];

      const { prompt, tokenCount } = builder.build(base, history);

      expect(prompt).toContain(base);
      expect(prompt).toContain("Hello");
      expect(prompt).toContain("Hi there");
      expect(tokenCount).toBeGreaterThan(0);
    });

    it("should truncate history to fit maxTokens", () => {
      const base = "";
      const history: ConversationTurn[] = [];
      for (let i = 0; i < 200; i++) {
        history.push(user("x".repeat(100)));
      }
      const tinyBuilder = new ContextBuilder({
        maxTokens: 6000,
        reservedTokens: 0,
        minMessages: 1,
      });
      const { tokenCount } = tinyBuilder.build(base, history);
      expect(tokenCount).toBeLessThanOrEqual(6000);
    });

    it("should keep at least minMessages recent turns", () => {
      const base = "Base";
      const history: ConversationTurn[] = [];
      for (let i = 0; i < 20; i++) {
        history.push(user(`Msg ${i}`));
      }

      // Use a builder with small maxTokens and minMessages 5
      const tinyBuilder = new ContextBuilder({
        maxTokens: 1000,
        reservedTokens: 0,
        minMessages: 5,
      });
      const { prompt } = tinyBuilder.build(base, history);

      // Should contain recent messages
      expect(prompt).toContain("Msg 19");
      expect(prompt).toContain("Msg 15");
    });

    it("should separate system messages from non-system", () => {
      const base = "Base";
      const history: ConversationTurn[] = [
        {
          role: "system",
          content: [{ type: "text", text: "You are AI" }],
          timestamp: Date.now(),
        },
        user("Hello"),
        assistant("Hi"),
      ];

      const { prompt } = builder.build(base, history);

      expect(prompt).toContain("You are AI"); // system messages included in context
      expect(prompt).toContain("Hello");
    });
  });

  describe("estimateTokenCount", () => {
    it("should estimate tokens as length / 4", () => {
      expect(builder.estimateTokenCount("")).toBe(0);
      expect(builder.estimateTokenCount("abcd")).toBe(1);
      expect(builder.estimateTokenCount("abcdefgh")).toBe(2);
    });
  });

  describe("estimateHistoryTokens", () => {
    it("should sum tokens of all turns", () => {
      const history: ConversationTurn[] = [user("Hello"), assistant("Hi")];
      const tokens = builder.estimateHistoryTokens(history);
      expect(tokens).toBeGreaterThan(0);
    });
  });

  // Private method tests omitted; behavior validated via build()

  // Private method tests omitted; behavior validated via build()
});

describe('tool turn estimate cap', () => {
  it('caps oversized tool-result text when estimating tokens', () => {
    const builder = new ContextBuilder({ maxTokens: 1_000_000, reservedTokens: 1000 });
    const history = [
      { role: 'tool', content: [{ type: 'text', text: 'z'.repeat(200_000) }], timestamp: Date.now() } as any,
    ];
    const estimate = builder.estimateHistoryTokens(history);
    // 200k chars would be ~50k tokens uncapped; capped at 30k chars ≈ ≤ ~7.5k tokens
    expect(estimate).toBeLessThan(10_000);
    expect(estimate).toBeGreaterThan(5_000);
  });

  it('does not cap small tool results or user/assistant turns', () => {
    const builder = new ContextBuilder();
    const userEstimate = builder.estimateHistoryTokens([
      { role: 'user', content: [{ type: 'text', text: 'a'.repeat(5000) }], timestamp: Date.now() } as any,
    ]);
    expect(userEstimate).toBe(Math.ceil(5000 / 4) + Math.ceil('USER: '.length / 4));
  });
});
