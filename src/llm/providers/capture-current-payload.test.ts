// real-provider test: gọi THẲNG provider thật với model mặc định của user
// (settings.defaultProvider/defaultModel → models-store.json), KHÔNG override
// baseUrl, KHÔNG dựng model thủ công. Mục đích: xác nhận tầng LLM của picro
// gọi được API provider thật hay không, và lỗi thực tế là gì (nếu có).
//
// Usage: npx vp test run src/llm/providers/capture-current-payload.test.ts
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../agent/agent.js";
import { createLsToolDefinition } from "../../tools/ls.js";

const AGENT_DIR = join(homedir(), ".pi", "agent");

interface StoreModel {
  id: string;
  name?: string;
  api?: string;
  provider?: string;
  baseUrl?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  cost?: Record<string, number>;
  type?: string;
}

/** Load model mặc định NGUYÊN VĂN từ models-store.json (không sửa trường nào). */
function loadDefaultModel(): { provider: string; model: StoreModel } {
  const settings = JSON.parse(readFileSync(join(AGENT_DIR, "settings.json"), "utf-8"));
  const wantProvider = String(settings.defaultProvider ?? "");
  const wantModel = String(settings.defaultModel ?? "");
  if (!wantProvider || !wantModel) throw new Error("settings.json thiếu defaultProvider/defaultModel");

  const storePath = join(AGENT_DIR, "models-store.json");
  if (!existsSync(storePath)) throw new Error("không tìm thấy models-store.json");
  const raw = JSON.parse(readFileSync(storePath, "utf-8"));
  const cfg = raw[wantProvider] as { models?: StoreModel[] } | undefined;
  const model = cfg?.models?.find((m) => m.id === wantModel);
  if (!model) throw new Error(`không thấy model ${wantProvider}/${wantModel} trong store`);
  return { provider: wantProvider, model };
}

function loadApiKey(provider: string): string | undefined {
  const authPath = join(AGENT_DIR, "auth.json");
  if (!existsSync(authPath)) return undefined;
  const raw = JSON.parse(readFileSync(authPath, "utf-8"));
  const entry = raw[provider];
  if (!entry) return undefined;
  if (typeof entry === "string") return entry;
  return (entry as { key?: string; apiKey?: string }).key ?? (entry as { apiKey?: string }).apiKey;
}

// Test này gọi API THẬT (key trong ~/.pi/agent/auth.json) → mặc định SKIP để
// suite/CI không phụ thuộc network. Chạy thủ công:
//   PICRO_REAL_CALL=1 npx vp test run src/llm/providers/capture-current-payload.test.ts
describe.runIf(process.env.PICRO_REAL_CALL === "1")("gọi provider thật với model mặc định", () => {
  it("agent.run('hi') → provider thật trả về gì?", async () => {
    const { provider, model } = loadDefaultModel();
    const apiKey = loadApiKey(provider);
    console.log(`provider=${provider} model=${model.id} baseUrl=${model.baseUrl} apiKey=${apiKey ? "CÓ" : "KHÔNG"}`);
    expect(apiKey, "phải có API key trong auth.json").toBeTruthy();

    // Model nguyên văn từ store — không override bất kỳ trường nào.
    const agentModel = { ...model, provider } as never;

    const agent = new Agent(
      agentModel,
      [createLsToolDefinition(process.cwd()) as never],
      {
        maxRounds: 1,
        loopStrategy: "simple",
        getApiKey: () => apiKey,
      },
    );
    agent.setSystemPrompt("You are a coding assistant. Available tools: ls.");

    const t0 = Date.now();
    const result = await agent.run("hi");
    const elapsedMs = Date.now() - t0;
    const dump = {
      elapsedMs,
      provider,
      modelId: model.id,
      baseUrl: model.baseUrl,
      stopReason: result.stopReason,
      success: result.success,
      result: JSON.parse(JSON.stringify(result, (_k, v) => (typeof v === "function" ? "[fn]" : v))),
    };
    mkdirSync(join(process.cwd(), "tmp"), { recursive: true });
    writeFileSync(join(process.cwd(), "tmp", "real-call-result.json"), JSON.stringify(dump, null, 2));
    expect(result).toBeDefined();
  }, 90000);
});