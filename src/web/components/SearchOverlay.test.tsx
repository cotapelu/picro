// Tests for SearchOverlay (Web) — highlightSearch integration.
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { SearchOverlay } from "./SearchOverlay.js";

const mockBridge = () => {
  const m: any = {
    getTranscript: vi.fn().mockReturnValue([]),
    services: {} as any,
    cwd: '/test',
    prompt: vi.fn(),
    newSession: vi.fn(),
    switchSession: vi.fn(),
    fork: vi.fn(),
    listSessions: vi.fn(),
    setBeforeSessionInvalidate: vi.fn(),
    setRebindSession: vi.fn(),
    setModel: vi.fn(),
    setThinkingLevel: vi.fn(),
    settings: {} as any,
    thinkingLevel: 'off' as any,
    model: {} as any,
    authStorage: {} as any,
    copyToClipboard: vi.fn(),
    getActualContextUsage: vi.fn(),
    getContextUsage: vi.fn(),
    getPerformanceStats: vi.fn(),
    subscribe: vi.fn(),
    status: {} as any,
  };
  Object.defineProperty(m, 'settings', { get: () => m.settings });
  Object.defineProperty(m, 'thinkingLevel', { get: () => 'off' as any });
  Object.defineProperty(m, 'model', { get: () => m.model });
  Object.defineProperty(m, 'authStorage', { get: () => m.authStorage });
  Object.defineProperty(m, 'status', { get: () => m.status });
  return m;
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
