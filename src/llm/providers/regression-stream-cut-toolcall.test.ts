// End-to-end regression for the REAL failure captured in session
// 2027-01-02T02-49-39 (picro scan run): nvidia closed the SSE stream
// MID-tool-call without finish_reason. picro correctly refused to execute
// the truncated tool call (F-02 guard), but the run then DIED instead of
// recovering on the next round.
//
// Mock server behaviour:
//   requests 1..TOOL_ROUNDS : normal tool round (ls)
//   request  TOOL_ROUNDS+1  : starts text + tool_call delta, then closes the
//                             connection WITHOUT finish_reason (cut early)
//   requests  TOOL_ROUNDS+2+: strict payload validation (400 on orphan
//                             tool_calls / empty assistant, mirroring nvidia),
//                             then final text answer
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Agent } from "../../agent/agent.js";
import { createLsToolDefinition } from "../../tools/ls.js";

const TOOL_ROUNDS = 2;
let server: http.Server;
let baseUrl = "";

function isInvalidPayload(msgs: any[]): boolean {
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role !== "assistant") continue;
    const hasToolCalls = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
    const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
    const isEmpty = !hasToolCalls && (content === "[]" || content === '""' || content.trim() === "");
    const orphan = hasToolCalls && !msgs.some(
      (t) => t.role === "tool" && (m.tool_calls as any[]).some((c: any) => c.id === t.tool_call_id),
    );
    if (isEmpty || orphan) return true;
  }
  return false;
}

function createMockServer(): http.Server {
  let completedToolRounds = 0;
  let requestCount = 0;
  return http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requestCount++;
      let parsed: any = null;
      try { parsed = JSON.parse(body); } catch { /* ignore */ }
      const msgs: any[] = parsed?.messages ?? [];
      const hasToolResult = msgs.some((m) => m.role === "tool");
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const id = "chatcmpl-mock";
      const mk = (delta: object, finish: string | null) => ({
        id, object: "chat.completion.chunk", model: parsed?.model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      });

      // Round that cuts the stream mid-tool-call (no finish_reason, no [DONE]).
      if (requestCount === TOOL_ROUNDS + 1) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        send(mk({ role: "assistant", content: "Let me look further." }, null));
        send(mk({
          tool_calls: [{
            index: 0, id: "call-cut-1", type: "function",
            function: { name: "bash", arguments: "{\"command\":\"cd /home" },
          }],
        }, null));
        // Provider hangs up mid-response: close WITHOUT finish_reason.
        res.end();
        return;
      }

      // Recovery rounds: strict validation, then finish.
      if (isInvalidPayload(msgs)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid request payload" } }));
        return;
      }
      if (hasToolResult) completedToolRounds++;
      const done = hasToolResult && completedToolRounds >= TOOL_ROUNDS;

      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (!hasToolResult || !done) {
        send(mk({ role: "assistant", content: "Checking structure." }, null));
        send(mk({ tool_calls: [{ index: 0, id: `call-mock-${requestCount}`, type: "function", function: { name: "ls", arguments: "{\"path\":\".\"}" } }] }, null));
        send(mk({}, "tool_calls"));
      } else {
        send(mk({ role: "assistant", content: "Scan complete." }, null));
        send(mk({}, "stop"));
      }
      send("[DONE]");
      res.end();
    });
  });
}

describe("regression: stream cut mid-tool-call must recover", () => {
  beforeAll(async () => {
    server = createMockServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("survives a provider stream cut during a tool call and finishes", async () => {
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
        maxRounds: 12,
        toolExecutionStrategy: "parallel",
        loopStrategy: "simple",
        contextBuilder: { minMessages: 5 },
        executor: { timeout: 30000, cacheEnabled: false, toolExecutionStrategy: "parallel" },
        getApiKey: () => "test-key",
      },
    );
    agent.setSystemPrompt("You are a test assistant.");

    const result = await agent.run("scan the entire codebase");

    expect(result.stopReason, `run died: ${result.error}`).not.toBe("error");
    expect(result.success).toBe(true);
    expect(result.finalAnswer).toContain("Scan complete");
  }, 60000);
});