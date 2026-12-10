import { describe, it, expect } from "vitest";
import {
  computeContextUsage,
  formatContextPercent,
  formatTokensUsage,
  formatContextUsageLine,
} from "./context-usage.js";

describe("computeContextUsage", () => {
  it("computes percent and passes tokens through", () => {
    expect(computeContextUsage(1500, 100000)).toEqual({
      tokens: 1500,
      contextWindow: 100000,
      percent: 1.5,
    });
  });

  it("returns undefined for missing/zero tokens or window", () => {
    expect(computeContextUsage(0, 100_000)).toBeUndefined();
    expect(computeContextUsage(undefined, 100_000)).toBeUndefined();
    expect(computeContextUsage(null, 100_000)).toBeUndefined();
    expect(computeContextUsage(-5, 100_000)).toBeUndefined();
    expect(computeContextUsage(500, 0)).toBeUndefined();
    expect(computeContextUsage(500, undefined)).toBeUndefined();
  });
});

describe("formatContextPercent", () => {
  it("keeps one decimal below 10%", () => {
    expect(formatContextPercent(0.04)).toBe("0%");
    expect(formatContextPercent(0.5)).toBe("0.5%");
    expect(formatContextPercent(0.99)).toBe("1%");
    expect(formatContextPercent(1.5)).toBe("1.5%");
    expect(formatContextPercent(2.4)).toBe("2.4%");
    expect(formatContextPercent(9.94)).toBe("9.9%");
  });

  it("uses the integer at 10% and above", () => {
    expect(formatContextPercent(10)).toBe("10%");
    expect(formatContextPercent(10.4)).toBe("10%");
    expect(formatContextPercent(61.7)).toBe("62%");
    expect(formatContextPercent(68.4)).toBe("68%");
  });

  it("never renders NaN", () => {
    expect(formatContextPercent(Number.NaN)).toBe("0%");
    expect(formatContextPercent(Number.POSITIVE_INFINITY)).toBe("0%");
  });
});

describe("formatTokensUsage / formatContextUsageLine", () => {
  it("renders tokens/window and the combined debug line", () => {
    expect(formatTokensUsage({ tokens: 1234, contextWindow: 200_000 })).toBe("1234/200000");
    expect(formatContextUsageLine({ tokens: 1234, contextWindow: 200_000, percent: 0.62 })).toBe(
      "1234/200000 (0.6%)",
    );
    expect(formatContextUsageLine({ tokens: 68_400, contextWindow: 100_000, percent: 68.4 })).toBe(
      "68400/100000 (68%)",
    );
  });
});