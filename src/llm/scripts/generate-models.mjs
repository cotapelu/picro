#!/usr/bin/env node
/**
 * Generate src/llm/models.generated.ts from models.dev experimental v2 catalog.
 *
 * Fetches https://models.dev/experimental/v2.0/api.json and keeps only chat
 * models with tool_call support served via OpenAI-compatible chat-completions.
 * Output: src/llm/models.generated.ts (DO NOT EDIT - regenerate with this script).
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const __dirname = new URL('.', import.meta.url).pathname;
const packageRoot = join(__dirname, '..', '..');

/**
 * Providers được hỗ trợ (chỉ OpenAI-compatible).
 * baseUrl để trống: sẽ lấy từ api.chat-completions.base_url của models.dev v2.
 */
const PROVIDER_MAP = {
  nvidia: { api: 'openai-completions' },
  kilo: { api: 'openai-completions' },
  opencode: { api: 'openai-completions' },
  'opencode-go': { api: 'openai-completions' },
  '302ai': { api: 'openai-completions' },
};

function firstWritePrice(write) {
  if (write == null) return undefined;
  if (typeof write === 'number') return write;
  return Object.values(write)[0];
}

function normalizeCost(cost) {
  const text = cost && cost.text ? cost.text : {};
  const input = text.input || {};
  const output = text.output || {};

  const inputPrice = input.price ?? 0;
  const outputPrice = output.price ?? 0;

  const cacheRead = input.cache && typeof input.cache.read === 'number' ? input.cache.read : 0;
  const cacheWriteRaw = input.cache && input.cache.write;
  const cacheWrite =
    typeof cacheWriteRaw === 'number' ? cacheWriteRaw
      : firstWritePrice(cacheWriteRaw) ?? 0;

  const tierMap = new Map();
  const allOverrides = [...(input.overrides || []), ...(output.overrides || [])];
  for (const ov of allOverrides) {
    const when = ov.when || {};
    const ctx = when.context || {};
    const above = ctx.gt != null ? ctx.gt : ctx.gte != null ? ctx.gte : null;
    if (above == null) continue;
    let tier = tierMap.get(above);
    if (!tier) {
      tier = { inputTokensAbove: above, input: inputPrice, output: outputPrice, cacheRead, cacheWrite };
      tierMap.set(above, tier);
    }
    if (ov.price != null) {
      const isInputOverride = input.overrides && input.overrides.includes(ov);
      if (isInputOverride) tier.input = ov.price;
      else tier.output = ov.price;
    }
    if (ov.cache) {
      tier.cacheRead = ov.cache.read ?? tier.cacheRead;
      tier.cacheWrite = firstWritePrice(ov.cache.write) ?? tier.cacheWrite;
    }
  }
  const tiers = Array.from(tierMap.values()).sort((a, b) => a.inputTokensAbove - b.inputTokensAbove);

  return { input: inputPrice, output: outputPrice, cacheRead, cacheWrite, ...(tiers.length ? { tiers } : {}) };
}

function getImageInput(modalities) {
  const inputTypes = [];
  const inputs = modalities && modalities.input ? modalities.input : [];
  if (inputs.includes('text')) inputTypes.push('text');
  if (inputs.some(m => m === 'image' || String(m).startsWith('image/'))) inputTypes.push('image');
  return inputTypes;
}

async function generateModels() {
  console.log('Fetching models.dev experimental v2 catalog...');
  let catalog;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch('https://models.dev/experimental/v2.0/api.json', {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) throw new Error(`Failed to fetch models.dev v2: ${resp.status}`);
    catalog = await resp.json();
  } catch (err) {
    console.warn('[WARN] generate-models: không thể kết nối models.dev (không internet?), bỏ qua và giữ file cũ.');
    console.warn(`    Chi tiết: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  console.log(`Providers in v2 catalog: ${Object.keys(catalog).length}`);

  const generated = {};
  let totalSeen = 0, kept = 0;
  const reasons = { notChat: 0, noTools: 0, deprecated: 0, noCC: 0, kept: 0 };

  for (const providerId of Object.keys(PROVIDER_MAP)) {
    const entry = catalog[providerId];
    const models = (entry && entry.models) || {};
    const out = {};
    let nKept = 0;

    for (const [modelId, source] of Object.entries(models)) {
      totalSeen++;

      // Chỉ lấy model chat
      if (source.type !== 'chat') { reasons.notChat++; continue; }

      // Chỉ hỗ trợ tool_call
      const caps = source.capabilities || {};
      if (!(caps.tools && caps.tools.supported)) { reasons.noTools++; continue; }

      // Bỏ model deprecated
      if (source.status === 'deprecated') { reasons.deprecated++; continue; }

      // Chỉ lấy qua protocol chat-completions (OpenAI-compatible)
      const apis = source.api || {};
      const cc = apis['chat-completions'];
      if (!cc || !cc.base_url) { reasons.noCC++; continue; }

      const costInfo = normalizeCost(source.cost);
      const limit = source.limit || {};
      const reasoning = !!(caps.reasoning && caps.reasoning.supported);
      const inputTypes = getImageInput(source.modalities);

      out[modelId] = {
        id: modelId,
        name: source.name || modelId,
        api: 'openai-completions',
        provider: providerId,
        baseUrl: cc.base_url,
        reasoning,
        input: inputTypes,
        cost: costInfo,
        contextWindow: typeof limit.context === 'number' && limit.context > 0 ? limit.context : 4096,
        maxTokens: typeof limit.output === 'number' && limit.output > 0 ? limit.output : 4096,
      };
      nKept++;
      kept++;
    }

    generated[providerId] = out;
    console.log(`  ${providerId}: ${nKept} models kept`);
  }

  // Sinh file TypeScript
  let content = `// Auto-generated by scripts/generate-models.mjs (from models.dev v2)\n// DO NOT EDIT - Run 'npm run generate-models' to update\n\nimport type { Model } from "./types.js";\n\nexport const MODELS = {\n`;

  const sortedProviders = Object.keys(generated).sort();
  for (const providerId of sortedProviders) {
    content += `\t"${providerId}": {\n`;
    const ids = Object.keys(generated[providerId]).sort();
    for (const modelId of ids) {
      const m = generated[providerId][modelId];
      content += `\t\t"${m.id}": {\n`;
      content += `\t\t\tid: "${m.id}",\n`;
      content += `\t\t\tname: "${String(m.name).replace(/"/g, '\\"')}",\n`;
      content += `\t\t\tapi: "${m.api}",\n`;
      content += `\t\t\tprovider: "${m.provider}",\n`;
      content += `\t\t\tbaseUrl: "${m.baseUrl}",\n`;
      content += `\t\t\treasoning: ${m.reasoning},\n`;
      content += `\t\t\tinput: [${m.input.map(i => `"${i}"`).join(', ')}],\n`;
      content += `\t\t\tcost: { input: ${m.cost.input}, output: ${m.cost.output}, cacheRead: ${m.cost.cacheRead}, cacheWrite: ${m.cost.cacheWrite}`;
      if (m.cost.tiers && m.cost.tiers.length) {
        content += `,\n\t\t\t\ttiers: [`;
        for (const t of m.cost.tiers) {
          content += `\n\t\t\t\t\t{ inputTokensAbove: ${t.inputTokensAbove}, input: ${t.input}, output: ${t.output}, cacheRead: ${t.cacheRead}, cacheWrite: ${t.cacheWrite} },`;
        }
        content += `\n\t\t\t\t],`;
      }
      content += ` },\n`;
      content += `\t\t\tcontextWindow: ${m.contextWindow},\n`;
      content += `\t\t\tmaxTokens: ${m.maxTokens}\n`;
      content += `\t\t} satisfies Model<"openai-completions">,\n`;
    }
    content += `\t},\n`;
  }
  content += `} as const;\n`;

  const outPath = join(packageRoot, 'llm/models.generated.ts');
  writeFileSync(outPath, content);
  console.log(`\nWrote ${outPath}`);
  console.log(`Total seen: ${totalSeen}, kept: ${kept}`);
  console.log(`Dropped reasons:`, JSON.stringify(reasons, null, 2));
  for (const p of sortedProviders) {
    console.log(`  ${p}: ${Object.keys(generated[p]).length} models`);
  }
}

generateModels().catch(err => { console.error(err); process.exit(1); });
