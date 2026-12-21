// input-chunk — chuẩn hóa chunk thô từ stdin trước khi dispatch vào key handler.
// Hồi quy cho bug "gõ ký tự không hiện / lọc không được" (Unikey/Telex commit
// nhiều code unit trong một chunk, ví dụ "ệ" = e + ◌̣ + ◌̂).
import { describe, it, expect } from "vitest";
import { splitInputTokens, isPrintableText, controlCharToKey } from "./input-chunk.js";

describe("splitInputTokens", () => {
  it("tách ký tự đơn", () => {
    expect(splitInputTokens("a")).toEqual([{ kind: "text", text: "a" }]);
  });

  it("chunk gõ nhanh nhiều ký tự ASCII thành một token text", () => {
    expect(splitInputTokens("abc")).toEqual([{ kind: "text", text: "abc" }]);
  });

  it("ký tự tiếng Việt tổ hợp (e + dấu nặng + dấu mũ) đi theo đúng thứ tự", () => {
    // "ế" dạng kết hợp: e + U+0301 (sac) + U+0302? (thực tế Telex: e + ̂ + ́)
    expect(splitInputTokens("e\u0302\u0301")).toEqual([{ kind: "text", text: "e\u0302\u0301" }]);
    expect(splitInputTokens("a\u0323\u0302")).toEqual([{ kind: "text", text: "a\u0323\u0302" }]);
  });

  it("ký tự tiền tổ hợp (precomposed) thành một token", () => {
    expect(splitInputTokens("ệ")).toEqual([{ kind: "text", text: "ệ" }]); // U+1EC6
    expect(splitInputTokens("ế")).toEqual([{ kind: "text", text: "ế" }]); // U+1EBF
  });

  it("chunk hỗn hợp text + backspace (Telex gõ lại) tách control ra giữa chừng", () => {
    expect(splitInputTokens("\x7fế")).toEqual([
      { kind: "control", ch: "\x7f" },
      { kind: "text", text: "ế" },
    ]);
    expect(splitInputTokens("a\x7fb")).toEqual([
      { kind: "text", text: "a" },
      { kind: "control", ch: "\x7f" },
      { kind: "text", text: "b" },
    ]);
  });

  it("emoji (surrogate pair) là MỘT token, không bị xẻ đôi", () => {
    expect(splitInputTokens("a🙂b")).toEqual([{ kind: "text", text: "a🙂b" }]);
  });

  it("chunk bắt đầu bằng ESC giữ nguyên phần escape còn lại", () => {
    expect(splitInputTokens("\x1b[B")).toEqual([{ kind: "escape", data: "\x1b[B" }]);
    expect(splitInputTokens("a\x1b[B")).toEqual([
      { kind: "text", text: "a" },
      { kind: "escape", data: "\x1b[B" },
    ]);
  });

  it("ký tự điều khiển 0x01..0x1a thành control token", () => {
    expect(splitInputTokens("\x03")).toEqual([{ kind: "control", ch: "\x03" }]);
    expect(splitInputTokens("a\x01b")).toEqual([
      { kind: "text", text: "a" },
      { kind: "control", ch: "\x01" },
      { kind: "text", text: "b" },
    ]);
  });

  it("chuỗi rỗng → không token", () => {
    expect(splitInputTokens("")).toEqual([]);
  });
});

describe("isPrintableText", () => {
  it("chấp nhận chữ Việt, emoji, dấu kết hợp", () => {
    expect(isPrintableText("ệ")).toBe(true);
    expect(isPrintableText("ê")).toBe(true);
    expect(isPrintableText("e\u0302\u0301")).toBe(true);
    expect(isPrintableText("abc")).toBe(true);
    expect(isPrintableText("a🙂b")).toBe(true);
  });

  it("từ chối chuỗi rỗng và chuỗi chứa control char", () => {
    expect(isPrintableText("")).toBe(false);
    expect(isPrintableText("\x7f")).toBe(false);
    expect(isPrintableText("a\x7fb")).toBe(false);
    expect(isPrintableText("a\x01b")).toBe(false);
    expect(isPrintableText("\x1b[B")).toBe(false);
  });
});

describe("controlCharToKey", () => {
  it("backspace (0x7f và 0x08)", () => {
    expect(controlCharToKey("\x7f").key.backspace).toBe(true);
    expect(controlCharToKey("\x08").key.backspace).toBe(true);
  });

  it("enter (\\r và \\n) và tab", () => {
    expect(controlCharToKey("\r").key.return).toBe(true);
    expect(controlCharToKey("\n").key.return).toBe(true);
    expect(controlCharToKey("\t").key.tab).toBe(true);
  });

  it("ctrl+<chữ> (0x01..0x1a) map về ctrl+chữ thường", () => {
    expect(controlCharToKey("\x01")).toEqual({ input: "a", key: { ctrl: true } });
    expect(controlCharToKey("\x03")).toEqual({ input: "c", key: { ctrl: true } });
    expect(controlCharToKey("\x1a")).toEqual({ input: "z", key: { ctrl: true } });
  });
});
