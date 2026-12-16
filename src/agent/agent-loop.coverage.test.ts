import { describe, it, expect, beforeEach, vi } from "vitest";
import { AgentLoop } from "./agent-loop.js";
import { ToolExecutor } from "./tool-executor.js";
import { ContextBuilder } from "./context-manager.js";
import { EventEmitter } from "../events/event-emitter.js";
import { LoopStrategy } from "./loop-strategy.js";
import { MessageQueue } from "./message-queue.js";
import { getCircuitBreaker, resetCircuitBreaker } from "./retry-policy.js";
import type { AgentConfig } from "./types.js";
import type { Context } from "../llm/index.js";

// Simple strategy that stops after first assistant turn
const stopAfterOne: LoopStrategy = {
  shouldContinue: () => false,
  formatResults: () => "",
};

function defaultConfig(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    maxRounds: 3,
    verbose: false,
    toolTimeout: 30000,
    cacheResults: false,
    toolExecutionMode: "parallel",
    contextBuilder: {
      maxTokens: 128000,
      reservedTokens: 4096,
      minMessages: 5,
    },
    executor: {
      timeout: 30000,
      cacheEnabled: false,
      toolExecutionStrategy: "parallel",
    },
    enableLogging: false,
    steeringMode: "dequeue-one",
    followUpMode: "dequeue-one",
    debug: false,
    compaction: { enabled: false, autoCompact: false },
    ...overrides,
  };
}

/** Stream provider for the non-streaming tests below: never invoked by the loop. */
const idleStream = async function* (): AsyncGenerator<any> {
  yield { type: "done", message: { content: [], stopReason: "stop" } };
};

/** Drains a stream generator and returns its final AgentRunResult. */
async function drainStream(gen: AsyncGenerator<any, any>): Promise<any> {
  let result: any;
  for (;;) {
    const next = await gen.next();
    if (next.done) {
      result = next.value;
      break;
    }
  }
  return result;
}

/** A minimal tool usable both as a runtime tool and as a transcript declaration. */
function toolDeclaration(name = "echo") {
  return { name, description: `${name} tool`, parameters: { type: "object", properties: {} } };
}

describe("AgentLoop Coverage", () => {
  let loop: AgentLoop;
  let config: AgentConfig;
  let emitter: EventEmitter;
  let toolExecutor: ToolExecutor;
  let contextBuilder: ContextBuilder;

  beforeEach(() => {
    emitter = new EventEmitter();
    toolExecutor = new ToolExecutor();
    contextBuilder = new ContextBuilder();
    config = defaultConfig();
  });

  describe("streaming with all event types", () => {
    it("handles full range of stream events", async () => {
      const finalContent = "All done";
      const streamProvider = async function* (
        _context: Context,
        _options?: any,
      ): AsyncGenerator<any> {
        // start
        yield {
          type: "start",
          partial: { content: [{ type: "text", text: "" }] },
        };
        // text_start
        yield { type: "text_start" };
        // text_delta chunks
        yield { type: "text_delta", delta: "Hello " };
        yield { type: "text_delta", delta: "World" };
        // text_end
        yield { type: "text_end" };
        // thinking_start, thinking_delta, thinking_end
        yield { type: "thinking_start" };
        yield { type: "thinking_delta", delta: "thinking" };
        yield { type: "thinking_end" };
        // toolcall_start, toolcall_delta, toolcall_end
        yield {
          type: "toolcall_start",
          partial: { name: "echo", arguments: { message: "hi" } },
        };
        yield {
          type: "toolcall_delta",
          delta: { name: "echo", arguments: { message: "hi" } },
        };
        yield { type: "toolcall_end" };
        // done with final message (no tool calls)
        yield {
          type: "done",
          message: {
            content: [{ type: "text", text: finalContent }],
            stopReason: "stop",
            usage: {
              input: 10,
              output: 10,
              totalTokens: 20,
              cost: { input: 0, output: 0, total: 0 },
            },
            toolCalls: [],
          },
        };
      };

      loop = new AgentLoop(
        config,
        emitter,
        toolExecutor,
        contextBuilder,
        stopAfterOne,
        async () => {
          throw new Error("llmComplete not used");
        },
        streamProvider,
        [],
      );

      const events: any[] = [];
      const gen = loop.stream("test", new MessageQueue(), new MessageQueue());
      while (true) {
        const { value, done } = await gen.next();
        if (done) {
          const result = value;
          expect(result.success).toBe(true);
          expect(result.finalAnswer).toBe(finalContent);
          break;
        }
        events.push(value);
      }

      const types = events.map((e) => e.type);
      expect(types).toContain("start");
      expect(types).toContain("text_start");
      expect(types).toContain("text_delta");
      expect(types).toContain("text_end");
      expect(types).toContain("thinking_start");
      expect(types).toContain("thinking_delta");
      expect(types).toContain("thinking_end");
      expect(types).toContain("toolcall_start");
      expect(types).toContain("toolcall_delta");
      expect(types).toContain("toolcall_end");
      expect(types).toContain("done");
    });
  });

  describe("streaming error path", () => {
    it("handles error event from stream and returns failure", async () => {
      const streamProvider = async function* (_context: Context, _options?: any) {
        yield {
          type: "start",
          partial: { content: [{ type: "text", text: "" }] },
        };
        yield { type: "error", error: { errorMessage: "Stream failed" } };
      };

      loop = new AgentLoop(
        config,
        emitter,
        toolExecutor,
        contextBuilder,
        stopAfterOne,
        async () => {
          throw new Error("llmComplete not used");
        },
        streamProvider,
        [],
      );

      const gen = loop.stream("test", new MessageQueue(), new MessageQueue());
      const events: any[] = [];
      let finalResult: any;
      while (true) {
        const { value, done } = await gen.next();
        if (done) {
          finalResult = value;
          break;
        }
        events.push(value);
      }

      expect(finalResult.success).toBe(false);
      expect(finalResult.error).toMatch(/Stream failed/);
    });
  });

  // ==========================================================================
  // Streaming: provider error-event payload shapes
  // ==========================================================================
  describe("streaming error-event payload shapes", () => {
    // Provider stream died before any content reached the caller, so the loop
    // may retry. maxRetries: 0 keeps each case to a single attempt.
    function loopWithFirstError(payload: any) {
      const stream = async function* () {
        yield { type: "error", error: payload };
      };
      return new AgentLoop(
        defaultConfig({ maxRetries: 0, retryDelayMs: 1, maxRetryDelayMs: 2 }),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () => {
          throw new Error("llmComplete not used");
        },
        stream,
        [],
      );
    }

    it("uses a string error payload verbatim", async () => {
      const result = await drainStream(
        loopWithFirstError("provider exploded").stream("test", new MessageQueue(), new MessageQueue()),
      );
      expect(result.success).toBe(false);
      expect(result.error).toBe("[STREAM_RETRY_EXHAUSTED] provider exploded");
    });

    it("falls back to error.message when errorMessage is absent", async () => {
      const result = await drainStream(
        loopWithFirstError({ message: "msg only" }).stream("test", new MessageQueue(), new MessageQueue()),
      );
      expect(result.success).toBe(false);
      expect(result.error).toBe("[STREAM_RETRY_EXHAUSTED] msg only");
    });

    it("falls back to the generic provider message when nothing identifies the error", async () => {
      const result = await drainStream(
        loopWithFirstError({}).stream("test", new MessageQueue(), new MessageQueue()),
      );
      expect(result.success).toBe(false);
      expect(result.error).toBe("[STREAM_RETRY_EXHAUSTED] Provider stream error");
    });

    it("does not treat a payload without a numeric status as retryable", async () => {
      const result = await drainStream(
        loopWithFirstError({ errorMessage: "no status here" }).stream(
          "test",
          new MessageQueue(),
          new MessageQueue(),
        ),
      );
      expect(result.success).toBe(false);
      expect(result.error).toBe("[STREAM_RETRY_EXHAUSTED] no status here");
    });

    it("uses the generic stream error once content has already been yielded", async () => {
      const stream = async function* () {
        yield { type: "start", partial: { content: [] } };
        yield { type: "text_delta", delta: "hi" };
        yield { type: "error", error: {} };
      };
      const result = await drainStream(
        new AgentLoop(
          defaultConfig(),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          stream,
          [],
        ).stream("test", new MessageQueue(), new MessageQueue()),
      );
      expect(result.success).toBe(false);
      expect(result.error).toBe("Stream error");
    });
  });

  // ==========================================================================
  // Streaming: termination states
  // ==========================================================================
  describe("streaming termination states", () => {
    it("reports a stream that ends without a completion or an error", async () => {
      const stream = async function* () {
        yield { type: "start", partial: { content: [] } };
        yield { type: "text_delta", delta: "hi" };
      };
      const result = await drainStream(
        new AgentLoop(
          defaultConfig(),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          stream,
          [],
        ).stream("test", new MessageQueue(), new MessageQueue()),
      );
      expect(result.success).toBe(false);
      expect(result.error).toBe("Stream ended without completion");
    });
  });

  // ==========================================================================
  // Streaming: events emitted before the opening "start" event
  // ==========================================================================
  describe("streaming events before the start event", () => {
    it("skips message:update while no partial message exists yet", async () => {
      const stream = async function* () {
        yield { type: "text_start" };
        yield { type: "thinking_start" };
        yield { type: "toolcall_start" };
        yield { type: "text_delta", delta: "x" };
        yield { type: "thinking_delta", delta: "y" };
        yield { type: "toolcall_delta", delta: { name: "echo", arguments: {} } };
        yield { type: "text_end" };
        yield { type: "thinking_end" };
        yield { type: "toolcall_end" };
        yield { type: "done", message: { content: [{ type: "text", text: "after" }], stopReason: "stop" } };
      };
      const emitted: string[] = [];
      emitter.onAny((event: any) => emitted.push(event.type));

      const result = await drainStream(
        new AgentLoop(
          defaultConfig(),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          stream,
          [],
        ).stream("test", new MessageQueue(), new MessageQueue()),
      );

      expect(result.success).toBe(true);
      expect(result.finalAnswer).toBe("after");
      // partialMessage is still null for every event before "start", so no
      // message:update is ever emitted for them.
      expect(emitted).not.toContain("message:update");
    });
  });

  // ==========================================================================
  // History -> LLM message conversion
  // ==========================================================================
  describe("history to LLM message conversion", () => {
    it("keeps image blocks on user turns and drops unknown block types", async () => {
      let captured: Context | null = null;
      const loop = new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async (ctx: Context) => {
          captured = ctx;
          return { content: "ok", stopReason: "stop", toolCalls: [] } as any;
        },
        idleStream,
        [],
      );

      const initialTurns: any[] = [
        {
          role: "user",
          content: [
            { type: "text", text: "hello" },
            { type: "image", data: "AAA", mimeType: "image/png" },
            { type: "unknown", text: "drop me" },
          ],
          timestamp: 1,
        },
        {
          role: "assistant",
          content: [
            { type: "text", text: "answer" },
            { type: "unknown", text: "drop me too" },
          ],
          timestamp: 2,
        },
        {
          role: "tool",
          toolCallId: "c1",
          toolName: "echo",
          content: [
            { type: "text", text: "res" },
            { type: "image", data: "BBB", mimeType: "image/png" },
          ],
          isError: false,
          timestamp: 3,
        },
      ];

      const result = await loop.run("", new MessageQueue(), new MessageQueue(), undefined, initialTurns as any);

      expect(result.success).toBe(true);
      expect(captured!.messages).toEqual([
        {
          role: "user",
          content: [
            { type: "text", text: "hello" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
          ],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "answer" }],
          stopReason: undefined,
          usage: undefined,
        },
        {
          role: "toolResult",
          content: [{ type: "text", text: "res" }],
          toolCallId: "c1",
          toolName: "echo",
          isError: false,
          timestamp: 3,
        },
      ]);
    });
  });

  // ==========================================================================
  // prepareNextTurn overrides
  // ==========================================================================
  describe("prepareNextTurn overrides", () => {
    /** LLM that calls the echo tool once and then answers, so the hook fires on round 2. */
    function toolThenAnswer() {
      let calls = 0;
      return async (): Promise<any> => {
        calls += 1;
        return calls === 1
          ? {
              content: "use tool",
              stopReason: "toolUse",
              usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
              toolCalls: [{ id: "c1", name: "echo", arguments: {} }],
            }
          : {
              content: "final",
              stopReason: "stop",
              usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
              toolCalls: [],
            };
      };
    }

    beforeEach(() => {
      toolExecutor.registerTool({
        name: "echo",
        description: "echo tool",
        parameters: { type: "object", properties: {} },
        handler: async () => "ok",
      } as any);
    });

    it("hands a model override to config.setModel when one is configured", async () => {
      const setModel = vi.fn();
      const prepareNextTurn = vi.fn(async () => ({ model: "MODEL-X" }));
      const loop = new AgentLoop(
        defaultConfig({ maxRounds: 5, prepareNextTurn, setModel } as any),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        toolThenAnswer(),
        idleStream,
        [],
      );

      const result = await loop.run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      expect(prepareNextTurn).toHaveBeenCalled();
      expect(setModel).toHaveBeenCalledWith("MODEL-X");
      expect(loop.getState().metadata.nextModel).toBeUndefined();
    });

    it("records a model override in state metadata when setModel is absent", async () => {
      const prepareNextTurn = vi.fn(async () => ({ model: "MODEL-Y" }));
      const loop = new AgentLoop(
        defaultConfig({ maxRounds: 5, prepareNextTurn } as any),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        toolThenAnswer(),
        idleStream,
        [],
      );

      const result = await loop.run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      expect(loop.getState().metadata.nextModel).toBe("MODEL-Y");
    });

    it("replaces the conversation history when the hook returns a context", async () => {
      const replacement = [
        { role: "user", content: [{ type: "text", text: "REPLACED" }], timestamp: 1 },
      ];
      const prepareNextTurn = vi.fn(async () => ({ context: replacement }));
      const loop = new AgentLoop(
        defaultConfig({ maxRounds: 5, prepareNextTurn } as any),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        toolThenAnswer(),
        idleStream,
        [],
      );

      const result = await loop.run("orig", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      const history = loop.getState().history as any[];
      expect(history[0].content).toEqual([{ type: "text", text: "REPLACED" }]);
      // the original prompt is gone, and only the post-override assistant turn follows
      expect(history.map((t) => t.role)).toEqual(["user", "assistant"]);
    });

    it("swallows a hook error silently when debug is off", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const prepareNextTurn = vi.fn(async () => {
        throw new Error("hook boom");
      });
      const loop = new AgentLoop(
        defaultConfig({ maxRounds: 5, debug: false, prepareNextTurn } as any),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        toolThenAnswer(),
        idleStream,
        [],
      );

      const result = await loop.run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      expect(prepareNextTurn).toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
      consoleError.mockRestore();
    });
  });

  // ==========================================================================
  // Streaming resume
  // ==========================================================================
  describe("resumeStream", () => {
    it("yields stream events and returns the final result", async () => {
      const stream = async function* () {
        yield { type: "start", partial: { content: [{ type: "text", text: "" }] } };
        yield { type: "text_delta", delta: "hi" };
        yield { type: "done", message: { content: [{ type: "text", text: "done-text" }], stopReason: "stop" } };
      };
      const loop = new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () => {
          throw new Error("llmComplete not used");
        },
        stream,
        [],
      );

      const yielded: string[] = [];
      let result: any;
      const gen = loop.resumeStream([], new MessageQueue(), new MessageQueue());
      for (;;) {
        const next = await gen.next();
        if (next.done) {
          result = next.value;
          break;
        }
        yielded.push(next.value.type);
      }

      expect(result.success).toBe(true);
      expect(result.finalAnswer).toBe("done-text");
      expect(yielded).toEqual(["start", "text_delta", "done"]);
    });
  });

  // ==========================================================================
  // Steering queue
  // ==========================================================================
  describe("steering queue", () => {
    it("pushes a non-user steering turn into history without a user_message event", async () => {
      const steering = new MessageQueue();
      steering.enqueue({
        role: "system",
        content: [{ type: "text", text: "system steering" }],
        timestamp: 1,
      } as any);
      const emitted: string[] = [];
      emitter.onAny((event: any) => {
        if (event.type === "user_message") emitted.push(event.type);
      });

      const result = await new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () =>
          ({
            content: "ok",
            stopReason: "stop",
            usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
            toolCalls: [],
          }) as any,
        idleStream,
        [],
      ).run("", steering, new MessageQueue());

      expect(result.success).toBe(true);
      expect(emitted).toEqual([]);
      const roles = (result.finalState as any).history.map((t: any) => t.role);
      expect(roles).toContain("system");
      expect(roles).not.toContain("user");
    });
  });

  // ==========================================================================
  // Thinking budget plumbing
  // ==========================================================================
  describe("thinking budget plumbing", () => {
    const budgets = { off: 11, high: 22 } as any;

    it("streams with the bucket selected by reasoningLevel", async () => {
      const captured: any[] = [];
      const stream = async (_context: Context, options?: any) => {
        captured.push(options);
        return (async function* () {
          yield { type: "done", message: { content: [{ type: "text", text: "t" }], stopReason: "stop" } };
        })();
      };
      await drainStream(
        new AgentLoop(
          defaultConfig({ reasoningLevel: "high", thinkingBudgets: budgets }),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          stream as any,
          [],
        ).stream("p", new MessageQueue(), new MessageQueue()),
      );
      expect(captured[0].thinkingBudget).toBe(22);
    });

    it("streams with the off bucket when reasoningLevel is unset", async () => {
      const captured: any[] = [];
      const stream = async (_context: Context, options?: any) => {
        captured.push(options);
        return (async function* () {
          yield { type: "done", message: { content: [{ type: "text", text: "t" }], stopReason: "stop" } };
        })();
      };
      await drainStream(
        new AgentLoop(
          defaultConfig({ thinkingBudgets: budgets }),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          stream as any,
          [],
        ).stream("p", new MessageQueue(), new MessageQueue()),
      );
      expect(captured[0].thinkingBudget).toBe(11);
    });

    it("completes with the bucket selected by reasoningLevel", async () => {
      const captured: any[] = [];
      const llmComplete = async (_context: Context, options?: any) => {
        captured.push(options);
        return {
          content: "ok",
          stopReason: "stop",
          usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
          toolCalls: [],
        } as any;
      };
      await new AgentLoop(
        defaultConfig({ reasoningLevel: "high", thinkingBudgets: budgets }),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        llmComplete,
        idleStream,
        [],
      ).run("p", new MessageQueue(), new MessageQueue());
      expect(captured[0].thinkingBudget).toBe(22);
    });

    it("completes with the off bucket when reasoningLevel is unset", async () => {
      const captured: any[] = [];
      const llmComplete = async (_context: Context, options?: any) => {
        captured.push(options);
        return {
          content: "ok",
          stopReason: "stop",
          usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
          toolCalls: [],
        } as any;
      };
      await new AgentLoop(
        defaultConfig({ thinkingBudgets: budgets }),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        llmComplete,
        idleStream,
        [],
      ).run("p", new MessageQueue(), new MessageQueue());
      expect(captured[0].thinkingBudget).toBe(11);
    });
  });

  // ==========================================================================
  // Retry defaults and non-Error rejections
  // ==========================================================================
  describe("retry defaults and non-Error rejections", () => {
    it("retries a non-Error rejection using the default backoff bounds", async () => {
      let attempts = 0;
      const stream = async () => {
        attempts += 1;
        if (attempts <= 2) {
          // Plain object: no .message, so the ??
          throw { error: "rate limited", headers: { "retry-after-ms": "0" } };
        }
        return (async function* () {
          yield { type: "done", message: { content: [{ type: "text", text: "recovered" }], stopReason: "stop" } };
        })();
      };
      const retried: any[] = [];
      emitter.on("auto_retry_start" as any, (event: any) => retried.push(event));

      // No retryDelayMs / maxRetryDelayMs configured: the loop falls back to the
      // retry-policy defaults (base 2s, cap 30s). Retry-After shortens it to 0ms.
      const result = await drainStream(
        new AgentLoop(
          defaultConfig({ maxRetries: 1 }),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          stream as any,
          [],
        ).stream("p", new MessageQueue(), new MessageQueue()),
      );

      expect(attempts).toBe(2);
      expect(retried).toHaveLength(1);
      expect(retried[0].delayMs).toBe(0);
      expect(result.success).toBe(false);
      expect(result.error).toBe("[STREAM_RETRY_EXHAUSTED] [object Object]");
    });
  });

  // ==========================================================================
  // Circuit breaker bookkeeping on the stream path
  // ==========================================================================
  describe("circuit breaker bookkeeping on the stream path", () => {
    let key: string;

    beforeEach(() => {
      key = `coverage-cb-${Math.random().toString(36).slice(2)}`;
    });

    afterEach(() => {
      resetCircuitBreaker(key);
    });

    it("records a success that decays the failure counter", async () => {
      const failStream = async function* () {
        yield { type: "start", partial: { content: [] } };
        throw new Error("service unavailable");
      };
      const okStream = async function* () {
        yield { type: "done", message: { content: [{ type: "text", text: "fine" }], stopReason: "stop" } };
      };
      const build = (streamFn: any) =>
        new AgentLoop(
          defaultConfig({ maxRetries: 0, retryDelayMs: 1, maxRetryDelayMs: 2 }),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          streamFn,
          [],
          key,
        );

      const failed = await drainStream(build(failStream).stream("p", new MessageQueue(), new MessageQueue()));
      expect(failed.success).toBe(false);
      expect(getCircuitBreaker(key).failures).toBe(1);

      const ok = await drainStream(build(okStream).stream("p", new MessageQueue(), new MessageQueue()));
      expect(ok.success).toBe(true);
      expect(getCircuitBreaker(key).failures).toBe(0);
    });
  });

  // ==========================================================================
  // Debug timing emissions
  // ==========================================================================
  describe("debug timing emissions", () => {
    it("emits run timing when a stream error ends a debug run", async () => {
      const stream = async function* () {
        yield { type: "start", partial: { content: [] } };
        throw new Error("hard failure");
      };
      const emitted: string[] = [];
      emitter.onAny((event: any) => emitted.push(event.type));

      const result = await drainStream(
        new AgentLoop(
          defaultConfig({ debug: true, maxRetries: 0 }),
          emitter,
          toolExecutor,
          null,
          stopAfterOne,
          async () => {
            throw new Error("llmComplete not used");
          },
          stream,
          [],
        ).stream("p", new MessageQueue(), new MessageQueue()),
      );

      expect(result.success).toBe(false);
      expect(emitted).toContain("debug:run:timing");
    });

    it("emits run timing when a debug run exits the loop on max rounds", async () => {
      toolExecutor.registerTool({
        name: "echo",
        description: "echo tool",
        parameters: { type: "object", properties: {} },
        handler: async () => "ok",
      } as any);
      const emitted: string[] = [];
      emitter.onAny((event: any) => emitted.push(event.type));

      const result = await new AgentLoop(
        defaultConfig({ debug: true, maxRounds: 1 }),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () =>
          ({
            content: "use tool",
            stopReason: "toolUse",
            usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
            toolCalls: [{ id: "c1", name: "echo", arguments: {} }],
          }) as any,
        idleStream,
        [],
      ).run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(false);
      expect(result.stopReason).toBe("max_rounds");
      expect(result.finalAnswer).toBe("Max rounds reached without final answer");
      expect(emitted).toContain("debug:run:timing");
    });
  });

  // ==========================================================================
  // Outer error handling
  // ==========================================================================
  describe("outer error handling", () => {
    it("reports a rejected non-Error value through its string form", async () => {
      const result = await new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        (async () => {
          throw "string failure";
        }) as any,
        idleStream,
        [],
      ).run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(false);
      expect(result.error).toBe("string failure");
    });
  });

  // ==========================================================================
  // Assistant content normalization
  // ==========================================================================
  describe("assistant content normalization", () => {
    it("skips non-object blocks, coerces non-string text/thinking and drops empty strings", async () => {
      const content: any[] = [
        "not-a-block",
        { type: "text", text: 42 },
        { type: "text", text: null },
        { type: "text", text: "" },
        { type: "thinking", thinking: 42 },
        { type: "thinking", thinking: null },
        { type: "toolCall", id: "c1", name: "echo", arguments: {} },
        { type: "toolCall", name: "noId" },
        { type: "image", data: "x", mimeType: "image/png" },
      ];

      const result = await new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () =>
          ({
            content,
            stopReason: "stop",
            usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
            toolCalls: [],
          }) as any,
        idleStream,
        [],
      ).run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      expect(result.finalAnswer).toBe("42");
      // Non-string text/thinking are coerced to strings, empty ones are dropped,
      // and tool calls without both an id and a name never become blocks.
      const assistant = (result.finalState as any).history.find((t: any) => t.role === "assistant");
      expect(assistant.content).toEqual([
        { type: "text", text: "42" },
        { type: "thinking", thinking: "42" },
        { type: "toolCall", id: "c1", name: "echo", arguments: {} },
      ]);
    });

    it("stringifies a non-string, non-array content payload", async () => {
      const result = await new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () =>
          ({
            content: 42,
            stopReason: "stop",
            usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
            toolCalls: [],
          }) as any,
        idleStream,
        [],
      ).run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      expect(result.finalAnswer).toBe("42");
      const assistant = (result.finalState as any).history.find((t: any) => t.role === "assistant");
      expect(assistant.content).toEqual([{ type: "text", text: "42" }]);
    });

    it("parses tool-call arguments supplied as JSON strings", async () => {
      toolExecutor.registerTool({
        name: "echo",
        description: "echo tool",
        parameters: { type: "object", properties: {} },
        handler: async () => "ok",
      } as any);
      let calls = 0;
      const result = await new AgentLoop(
        defaultConfig({ maxRounds: 5 }),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async (): Promise<any> => {
          calls += 1;
          return calls === 1
            ? {
                content: "calling",
                stopReason: "toolUse",
                usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
                toolCalls: [
                  { id: "t1", name: "echo", arguments: '{"a":1}' },
                  // Invalid JSON must degrade to an empty argument object, not throw.
                  { id: "t2", name: "echo", arguments: "not-json" },
                ],
              }
            : {
                content: "final",
                stopReason: "stop",
                usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
                toolCalls: [],
              };
        },
        idleStream,
        [],
      ).run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      expect(result.finalAnswer).toBe("final");
      const assistant = (result.finalState as any).history.find((t: any) => t.role === "assistant");
      expect(assistant.content).toEqual([
        { type: "text", text: "calling" },
        { type: "toolCall", id: "t1", name: "echo", arguments: { a: 1 } },
        // Unparseable JSON degrades to an empty argument object instead of throwing.
        { type: "toolCall", id: "t2", name: "echo", arguments: {} },
      ]);
    });

    it("defaults a missing stopReason to stop", async () => {
      const result = await new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () =>
          ({
            content: "answer",
            toolCalls: [],
            usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
          }) as any,
        idleStream,
        [],
      ).run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      expect(result.finalAnswer).toBe("answer");
      expect(result.stopReason).toBe("stop");
    });
  });

  // ==========================================================================
  // Text helpers
  // ==========================================================================
  describe("text helpers", () => {
    function bareLoop() {
      return new AgentLoop(
        defaultConfig(),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () => ({}) as any,
        idleStream,
        [],
      );
    }

    it("getResultText prefers the error text of a failed result", () => {
      const text = (bareLoop() as any).getResultText({ error: "boom" });
      expect(text).toBe("boom");
    });

    it("getResultText returns string content verbatim", () => {
      const text = (bareLoop() as any).getResultText({ content: "plain" });
      expect(text).toBe("plain");
    });

    it("getResultText joins only the text blocks of structured content", () => {
      const text = (bareLoop() as any).getResultText({
        content: [{ type: "text", text: "a" }, { type: "image", data: "x", mimeType: "image/png" }],
      });
      expect(text).toBe("a");
    });

    it("turnsToText concatenates only text blocks across turns", () => {
      const text = (bareLoop() as any).turnsToText([
        {
          role: "user",
          content: [{ type: "text", text: "one" }, { type: "image", data: "x", mimeType: "image/png" }],
        },
        { role: "assistant", content: [{ type: "text", text: "two" }] },
      ]);
      expect(text).toBe("one\ntwo");
    });

    it("turnsToText returns an empty string for no turns", () => {
      expect((bareLoop() as any).turnsToText([])).toBe("");
    });
  });

  // ==========================================================================
  // Tool loadout declarations
  // ==========================================================================
  describe("tool loadout declarations", () => {
    /** Captures the turns actually handed to the LLM (messagesWithToolChanges). */
    function captureContext(extra: Partial<AgentConfig>, tools: any[] = []) {
      const captured: any[] = [];
      const loop = new AgentLoop(
        defaultConfig({
          ...extra,
          convertToLlm: async (turns: any[]) => {
            captured.push(JSON.parse(JSON.stringify(turns)));
            return [];
          },
        } as any),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async () =>
          ({
            content: "ok",
            stopReason: "stop",
            usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
            toolCalls: [],
          }) as any,
        idleStream,
        tools,
      );
      return { loop, captured };
    }

    it("returns the transcript untouched when nothing changed", async () => {
      const systemTurn = { role: "system", content: [{ type: "text", text: "SYS" }], timestamp: 1 };
      const userTurn = { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 2 };
      const { loop, captured } = captureContext({});

      const result = await loop.run(
        "",
        new MessageQueue(),
        new MessageQueue(),
        undefined,
        [systemTurn, userTurn] as any,
      );

      expect(result.success).toBe(true);
      const system = captured[0].find((t: any) => t.role === "system");
      expect(system.toolsAdded).toBeUndefined();
      expect(system.toolsRemoved).toBeUndefined();
    });

    it("applies a computed addition to the leading system message", async () => {
      const systemTurn = { role: "system", content: [], timestamp: 1 };
      const userTurn = { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 2 };
      const { loop, captured } = captureContext({}, [toolDeclaration()]);

      const result = await loop.run(
        "",
        new MessageQueue(),
        new MessageQueue(),
        undefined,
        [systemTurn, userTurn] as any,
      );

      expect(result.success).toBe(true);
      const system = captured[0].find((t: any) => t.role === "system");
      // Đã sửa: withToolChanges apply `changes` ⇒ tool thêm lúc runtime thực
      // sự tới model (trước đổi bị bỏ qua và luôn undefined).
      expect(system.toolsAdded).toEqual([expect.objectContaining({ name: "echo" })]);
      expect(system.toolsRemoved).toBeUndefined();
    });

    it("replaces a stale declaration with the freshly computed tool changes", async () => {
      const systemTurn = {
        role: "system",
        content: [],
        timestamp: 1,
        toolsAdded: [toolDeclaration()],
        toolsRemoved: [{ name: "gone" }],
      };
      const userTurn = { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 2 };
      const { loop, captured } = captureContext({});

      const result = await loop.run(
        "",
        new MessageQueue(),
        new MessageQueue(),
        undefined,
        [systemTurn, userTurn] as any,
      );

      expect(result.success).toBe(true);
      const system = captured[0].find((t: any) => t.role === "system");
      // Đã sửa: declaration CŨ ({name:"gone"} + toolsAdded cũ) được thay bằng
      // diff mới — tool 'echo' từng được declare added nhưng không còn trong
      // runtime loadout ⇒ giờ declare REMOVED. (Trước: giữ nguyên declaration
      // cũ mãi mãi.)
      expect(system.toolsRemoved).toEqual([{ name: "echo" }]);
      expect(system.toolsAdded).toBeUndefined();
    });

    it("inserts a leading system message when the transcript has no turns", async () => {
      const { loop, captured } = captureContext({}, [toolDeclaration()]);

      const result = await loop.resume([], new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      // insertIndex === -1 because the transcript holds only system turns (it is
      // empty), so it collapses to the array length and the new message lands
      // at index 0.
      expect(captured[0]).toHaveLength(1);
      expect(captured[0][0].role).toBe("system");
    });
  });

  // ==========================================================================
  // History and tool-result safeguards
  // ==========================================================================
  describe("history and tool-result safeguards", () => {
    it("evicts the oldest entries past the limits and warns in debug mode", async () => {
      const total = 1001; // one past MAX_TOOL_TURNS / MAX_TOOL_RESULTS
      toolExecutor.executeAll = vi.fn(async () =>
        Array.from({ length: total }, (_, i) => ({
          toolCallId: `c${i}`,
          toolName: "echo",
          content: `r${i}`,
          isError: false,
          executionTime: 0,
        })),
      ) as any;
      const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let calls = 0;

      const loop = new AgentLoop(
        defaultConfig({ debug: true, maxRounds: 5 }),
        emitter,
        toolExecutor,
        null,
        stopAfterOne,
        async (): Promise<any> => {
          calls += 1;
          return calls === 1
            ? {
                content: "mass",
                stopReason: "toolUse",
                usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
                toolCalls: Array.from({ length: total }, (_, i) => ({ id: `c${i}`, name: "echo", arguments: {} })),
              }
            : {
                content: "final",
                stopReason: "stop",
                usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, total: 0 } },
                toolCalls: [],
              };
        },
        idleStream,
        [],
      );
      const result = await loop.run("hi", new MessageQueue(), new MessageQueue());

      expect(result.success).toBe(true);
      const metrics = await loop.getMetrics();
      expect(metrics.toolResultsEvictions).toBe(1);
      expect(metrics.historyEvictions).toBe(1);
      expect(consoleWarn).toHaveBeenCalledTimes(2);
      consoleWarn.mockRestore();
    });
  });
});