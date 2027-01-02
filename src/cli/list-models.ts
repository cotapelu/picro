// SPDX-License-Identifier: Apache-2.0

/**
 * List available models, optionally filtered by search pattern.
 * Simple implementation: plain text table, no colors.
 */

import type { Model } from "../llm/index.js";
import type { ModelRegistry } from "../session/model-registry.js";
import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

const ONE_THOUSAND = 1_000;
const ONE_MILLION = 1_000_000;

/** Format a number as human-readable (e.g., 200000 -> "200K", 1M -> "1M") */
function formatTokenCount(count: number): string {
  if (count >= ONE_MILLION) {
    const millions = count / ONE_MILLION;
    return millions % 1 === 0 ? `${millions}M` : `${millions.toFixed(1)}M`;
  }
  if (count >= ONE_THOUSAND) {
    const thousands = count / ONE_THOUSAND;
    return thousands % 1 === 0 ? `${thousands}K` : `${thousands.toFixed(1)}K`;
  }
  return count.toString();
}

/**
 * List models from registry, optionally matching a search pattern.
 * This function prints to stdout and does not throw.
 */
function filterModels(models: Model[], searchPattern?: string): Model[] {
  if (!searchPattern) return models;
  const pattern = searchPattern.toLowerCase();
  return models.filter(
    m => m.provider.toLowerCase().includes(pattern) || m.id.toLowerCase().includes(pattern),
  );
}

function sortModels(models: Model[]): Model[] {
  return [...models].sort((a, b) => {
    const p = a.provider.localeCompare(b.provider);
    if (p !== 0) return p;
    return a.id.localeCompare(b.id);
  });
}

function formatModelRows(models: Model[]): Array<{
  provider: string;
  model: string;
  context: string;
  maxOut: string;
  thinking: string;
  images: string;
}> {
  return models.map(m => ({
    provider: m.provider,
    model: m.id,
    context: formatTokenCount(m.contextWindow),
    maxOut: formatTokenCount(m.maxTokens),
    thinking: m.reasoning ? "yes" : "no",
    images: m.input.includes("image") ? "yes" : "no",
  }));
}

function computeColumnWidths(
  headers: Record<string, string>,
  rows: Array<{ provider: string; model: string; context: string; maxOut: string; thinking: string; images: string; }>,
): Record<string, number> {
  const widths: Record<string, number> = {};
  for (const key of Object.keys(headers)) {
    const headerValue = headers[key];
    if (headerValue === undefined) continue;
    widths[key] = Math.max(
      headerValue.length,
      ...rows.map(r => r[key as keyof typeof r].length),
    );
  }
  return widths;
}

function formatTableRow(
  obj: Record<string, string>,
  widths: Record<string, number>,
  keys: string[],
): string {
  return keys.map(k => {
    const value = obj[k];
    const width = widths[k];
    if (value === undefined || width === undefined) return "";
    return value.padEnd(width);
  }).join("  ");
}

export async function listModels(modelRegistry: ModelRegistry, searchPattern?: string): Promise<void> {
  const models = modelRegistry.getAll();

  if (models.length === 0) {
    logger.info("No models available.");
    return;
  }

  const filtered = filterModels(models, searchPattern);

  if (filtered.length === 0) {
    logger.info(`No models matching "${searchPattern}"`);
    return;
  }

  const sorted = sortModels(filtered);
  const rows = formatModelRows(sorted);

  const headers = {
    provider: "provider",
    model: "model",
    context: "context",
    maxOut: "max-out",
    thinking: "thinking",
    images: "images",
  };

  const widths = computeColumnWidths(headers, rows);

  logger.info(formatTableRow(headers, widths, Object.keys(headers)));
  for (const row of rows) {
    logger.info(formatTableRow(row, widths, Object.keys(headers)));
  }
}
