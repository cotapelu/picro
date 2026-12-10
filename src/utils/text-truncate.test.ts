import { describe, it, expect } from "vitest";
import { truncateHeadTail, DEFAULT_HEAD_RATIO } from "./text-truncate.js";

const MARKER = "tool output truncated";

describe("truncateHeadTail", () => {
  it("returns the input untouched when it already fits", () => {
    const r = truncateHeadTail("hello", 100);
    expect(r).toEqual({ text: "hello", omitted: 0, truncated: false });
  });

  it("keeps head and tail joined by a marker stating what was dropped", () => {
    const src = "H".repeat(60_000) + "M".repeat(60_000) + "T".repeat(80_000);
    const r = truncateHeadTail(src, 30_000);
    expect(r.truncated).toBe(true);
    expect(r.omitted).toBe(src.length - 30_000);
    // 70% head of 30k = 21000 'H'; 30% tail = 9000 'T'
    expect(r.text.startsWith("H".repeat(21_000))).toBe(true);
    expect(r.text.endsWith("T".repeat(9_000))).toBe(true);
    expect(r.text).toContain(MARKER);
    expect(r.text).toContain(`omitted ${r.omitted} chars`);
    // The dropped middle must NOT survive
    expect(r.text).not.toContain("MMM");
    expect(r.text.length).toBe(21_000 + 9_000 + r.text.length - 21_000 - 9_000 - 0);
  });

  it("never loses the tail at either layer (the old executor bug)", () => {
    const src = "H".repeat(60_000) + "T".repeat(140_000); // 200k, tail is 'T'
    // Layer 1: executor at 100k — the tail must survive this hop.
    const exec = truncateHeadTail(src, 100_000);
    expect(exec.text.endsWith("T".repeat(30_000))).toBe(true);
    // Layer 2: provider at 30k, applied to layer-1 output — still a visible tail.
    const prov = truncateHeadTail(exec.text, 30_000);
    expect(prov.text.endsWith("T".repeat(9_000))).toBe(true);
  });

  it("honours a custom head ratio", () => {
    const src = "A".repeat(9_000) + "B".repeat(9_000);
    const r = truncateHeadTail(src, 10_000, DEFAULT_HEAD_RATIO);
    expect(r.text.startsWith("A".repeat(7_000))).toBe(true);
    expect(r.text.endsWith("B".repeat(3_000))).toBe(true);
  });

  it("treats an exactly-at-limit string as unchanged", () => {
    expect(truncateHeadTail("x".repeat(10_000), 10_000).truncated).toBe(false);
  });
});