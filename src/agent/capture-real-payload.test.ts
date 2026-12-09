// Captures the ACTUAL payload picro builds for the user's real model, by
// rerouting baseUrl to a local logging proxy (payload-proxy.mjs on :8788).
// Uses the real models.json/auth.json from ~/.pi/agent, so the request is
// byte-for-byte what the CLI would have sent upstream.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Agent } from "../agent/agent.js";
import { createLsToolDefinition } from "../tools/ls.js";

const AGENT_DIR = join(homedir(), ".pi", "agent");
const PROXY_PORT = Number(process.env.PROXY_PORT || 8788);

function loadRealModel() {
  const modelsPath = join(AGENT_DIR, "models.json");
  if (!existsSync(modelsPath)) throw new Error("no models.json");
  const raw = JSON.parse(readFileSync(modelsPath, "utf-8"));
  for (const [provider, cfg] of Object.entries<any>(raw.providers ?? {})) {
    for (const m of cfg.models ?? []) {
      if (m.id === "nvidia/nemotron-3-ultra-550b-a55b") {
        return { provider, model: m };
      }
    }
  }
  throw new Error("nemotron model not found in models.json");
}

function loadApiKey(provider: string): string | undefined {
  const authPath = join(AGENT_DIR, "auth.json");
  if (!existsSync(authPath)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(authPath, "utf-8"));
    const entry = raw[provider];
    if (!entry) return undefined;
    return typeof entry === "string" ? entry : entry.key ?? entry.apiKey;
  } catch {
    return undefined;
  }
}

describe("capture real payload", () => {
  let server: http.Server;
  let baseUrl = "";

  beforeAll(async () => {
    // Echo server: accept anything, log what arrives.
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        console.log("===== CAPTURED PAYLOAD =====");
        console.log(body.slice(0, 6000));
        console.log("===== END PAYLOAD =====");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
        res.write("[DONE]\n\n");
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  it("prints the exact request built for the real nvidia model", async () => {
    const { provider, model } = loadRealModel();
    const apiKey = loadApiKey(provider);

    const agentModel = {
      ...model,
      api: "openai-completions",
      provider,
      baseUrl,
      input: model.input ?? ["text"],
      cost: model.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: model.contextWindow ?? 1048576,
      maxTokens: model.maxTokens ?? 8192,
    } as any;

    const agent = new Agent(
      agentModel,
      [createLsToolDefinition(process.cwd()) as any],
      {
        maxRounds: 3,
        toolExecutionStrategy: "parallel",
        loopStrategy: "simple",
        contextBuilder: { minMessages: 5 },
        executor: { timeout: 30000, cacheEnabled: false, toolExecutionStrategy: "parallel" },
        getApiKey: () => apiKey,
      },
    );
    agent.setSystemPrompt("You are a coding assistant. Available tools: ls.");

    const result = await agent.run("scan the entire codebase");
    console.log("stopReason:", result.stopReason);
    console.log("success:", result.success);
    expect(result).toBeDefined();
  }, 60000);
});