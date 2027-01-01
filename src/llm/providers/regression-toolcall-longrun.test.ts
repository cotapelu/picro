// End-to-end regression for the long-running scan flow, using an in-process
// mock OpenAI-compatible server (no external dependency, no network).
//
// Reproduces the shape of the real failure captured in the session log:
//   round 1: assistant text + toolCall ls → tool executes
//   round 2..N: several more tool rounds (a long scan)
//   final round: plain text answer
// The mock answers HTTP 400 for any payload that contains an empty assistant
// turn or an orphan tool_call — exactly what nvidia/nemotron did.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Agent } from "../../agent/agent.js";
import { createLsToolDefinition } from "../../tools/ls.js";

const TOOL_ROUNDS = 3;
let server: http.Server;
let baseUrl = "";

function isInvalidAssistantMessage(m: any, msgs: any[]): boolean {
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
  const isEmpty = !m.tool_calls && (content === "[]" || content === '""' || content.trim() === "");
  const orphan = Array.isArray(m.tool_calls) && m.tool_calls.length > 0 &&
    !msgs.some((t) => t.role === "tool" && m.tool_calls.some((c: any) => c.id === t.tool_call_id));
  return isEmpty || orphan;
}

function isInvalidPayload(msgs: any[]): boolean {
  for (const m of msgs) {
    if (m.role !== "assistant") continue;
    if (isInvalidAssistantMessage(m, msgs)) return true;
  }
  return false;
}

function createMockServer(): http.Server {
  let toolRounds = 0;
  return http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let parsed: any = null;
      try { parsed = JSON.parse(body); } catch { /* ignore */ }
      const msgs: any[] = parsed?.messages ?? [];
      const hasToolResult = msgs.some((m) => m.role === "tool");

      // Strict validation mirroring the real provider's rejection.
      if (isInvalidPayload(msgs)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid request payload" } }));
        return;
      }

      // toolRounds counts COMPLETED tool rounds seen so far (this request included
      // one). Answer with the final text once the budget is exhausted.
      if (hasToolResult) toolRounds++;
      const done = hasToolResult && toolRounds >= TOOL_ROUNDS;

      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const id = "chatcmpl-mock";
      const mk = (delta: object, finish: string | null, usage?: object) => ({
        id, object: "chat.completion.chunk", model: parsed?.model,
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(usage ? { usage } : {}),
      });

      if (!hasToolResult || !done) {
        send(mk({ role: "assistant", content: "Let me check the project structure." }, null));
        send(mk({ tool_calls: [{ index: 0, id: "call-mock-1", type: "function", function: { name: "ls", arguments: "{\"path\":\".\"}" } }] }, null));
        send(mk({}, "tool_calls", { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290 }));
      } else {
        send(mk({ role: "assistant", content: "Scan complete." }, null));
        send(mk({}, "stop", { prompt_tokens: 1500, completion_tokens: 40, total_tokens: 1540 }));
      }
      send("[DONE]");
      res.end();
    });
  });
}

describe("regression: long scan flow keeps running", () => {
  beforeAll(async () => {
    server = createMockServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("survives multiple tool rounds and finishes", async () => {
    const model = {
      id: "mock-1m", name: "Mock 1M", api: "openai-completions", provider: "mock",
      baseUrl, reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1048576, maxTokens: 8192,
    } as any;

    const agent = new Agent(
      model,
      [createLsToolDefinition(process.cwd()) as any],
      {
        maxRounds: 10,
        toolExecutionStrategy: "parallel",
        loopStrategy: "simple",
        contextBuilder: { minMessages: 5 },
        executor: { timeout: 30000, cacheEnabled: false, toolExecutionStrategy: "parallel" },
        getApiKey: () => "test-key",
      },
    );
    agent.setSystemPrompt("You are a test assistant.");

    const result = await agent.run("scan the entire codebase");

    expect(result.stopReason).not.toBe("error");
    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.totalToolCalls).toBe(TOOL_ROUNDS);
    expect(result.finalAnswer).toContain("Scan complete");
    const assistantTurns = (result.finalState.history as any[]).filter((t) => t.role === "assistant");
    expect(assistantTurns.length).toBe(TOOL_ROUNDS + 1);
  }, 60000);
});