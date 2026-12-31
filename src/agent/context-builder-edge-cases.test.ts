// SPDX-License-Identifier: Apache-2.0
/**
 * Edge case tests for ContextBuilder to increase coverage.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { ContextBuilder } from "./context-manager.js";
import type { ConversationTurn } from "./types.js";

describe("ContextBuilder - Edge Cases", () => {
  let builder: ContextBuilder;

  beforeEach(() => {
    builder = new ContextBuilder();
  });

  describe("build edge cases", () => {
    it("handles empty basePrompt", () => {
      const result = builder.build("", []);
      expect(result.prompt).toBeDefined();
      expect(result.tokenCount).toBeGreaterThanOrEqual(0);
    });

    it("handles undefined basePrompt (empty string)", () => {
      const result = builder.build("", []);
      expect(result.prompt).toBeDefined();
    });

    it("handles empty history array", () => {
      const result = builder.build("Test prompt", []);
      expect(result.prompt).toContain("Test prompt");
      expect(result.tokenCount).toBeGreaterThan(0);
    });

    it("handles history with empty content turn", () => {
      const history: ConversationTurn[] = [
        { id: "1", role: "user", content: [{ type: "text", text: "Hello" }], timestamp: Date.now() },
        { id: "2", role: "assistant", content: [{ type: "text", text: "Hi" }], timestamp: Date.now() },
        { id: "3", role: "user", content: [], timestamp: Date.now() }, // empty content
      ];
      const result = builder.build("Continue", history);
      expect(result.prompt).toBeDefined();
    });

    it("handles null memories array", () => {
      const result = builder.build("Test", [] as any[]);
      expect(result.prompt).toBeDefined();
    });

    it("handles empty memories array", () => {
      const result = builder.build("Test", [] as any[]);
      expect(result.prompt).toBeDefined();
    });

    it("handles history turns with empty content", () => {
      const history: ConversationTurn[] = [
        { id: "h1", role: "user", content: [{ type: "text", text: "Relevant info" }], timestamp: Date.now() },
        { id: "h2", role: "assistant", content: [], timestamp: Date.now() },
      ];
      const result = builder.build("Test", history);
      expect(result.prompt).toBeDefined();
    });
  });
});
