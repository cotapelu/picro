// Tests for SearchOverlay (Web) — highlightSearch integration.
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { SearchOverlay } from "./SearchOverlay.js";

const mockBridge = () => {
  const getTranscript = vi.fn() as any;
  return { getTranscript } as unknown as {
    getTranscript: ReturnType<typeof vi.fn>;
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SearchOverlay", () => {
  it("renders nothing when closed", () => {
    const bridge = mockBridge();
    bridge.getTranscript.mockReturnValue([
      { kind: "user", text: "hello world" },
    ]);
    const { queryByPlaceholderText } = render(
      React.createElement(SearchOverlay, { bridge, isOpen: false, onClose: vi.fn() }),
    );
    expect(queryByPlaceholderText(/tìm kiếm/i)).toBeNull();
  });

  it("renders input and count when open", () => {
    const bridge = mockBridge();
    bridge.getTranscript.mockReturnValue([
      { kind: "user", text: "hello world" },
      { kind: "assistant", text: "hi there" },
    ]);
    const { getByPlaceholderText } = render(
      React.createElement(SearchOverlay, { bridge, isOpen: true, onClose: vi.fn() }),
    );
    expect(getByPlaceholderText(/tìm kiếm/i)).toBeTruthy();
    expect(document.body.textContent).toContain("2 kết quả");
  });

  it("highlights matches in transcript lines", () => {
    const bridge = mockBridge();
    bridge.getTranscript.mockReturnValue([
      { kind: "user", text: "hello world" },
      { kind: "assistant", text: "goodbye world" },
    ]);
    const { getByPlaceholderText } = render(
      React.createElement(SearchOverlay, { bridge, isOpen: true, onClose: vi.fn() }),
    );
    const input = getByPlaceholderText(/tìm kiếm/i);
    fireEvent.change(input, { target: { value: "world" } });
    // Both transcript lines rendered
    expect(document.body.textContent).toContain("hello world");
    expect(document.body.textContent).toContain("goodbye world");
    // <mark> should wrap "world" in both lines.
    expect(document.querySelectorAll("mark")).toHaveLength(2);
  });

  it("shows no results when no match", () => {
    const bridge = mockBridge();
    bridge.getTranscript.mockReturnValue([
      { kind: "user", text: "hello world" },
    ]);
    const { getByPlaceholderText } = render(
      React.createElement(SearchOverlay, { bridge, isOpen: true, onClose: vi.fn() }),
    );
    const input = getByPlaceholderText(/tìm kiếm/i);
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(document.body.textContent).not.toContain("hello world");
  });

  it("calls onClose on Escape", () => {
    const onClose = vi.fn() as any;
    const bridge = mockBridge();
    bridge.getTranscript.mockReturnValue([
      { kind: "user", text: "hello world" },
    ]);
    const { getByPlaceholderText } = render(
      React.createElement(SearchOverlay, { bridge, isOpen: true, onClose }),
    );
    const input = getByPlaceholderText(/tìm kiếm/i);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
