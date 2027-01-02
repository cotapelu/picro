/**
 * Model Schema Validation
 * 
 * Schema definitions for Model configuration with validation.
 * Reference: pi-ai providers/model-schema.ts
 * Self-implemented, no code copying.
 */
/* eslint-disable complexity */

export interface ModelCostRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelCostTier {
  inputTokensAbove: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tiers?: ModelCostTier[];
}

export interface ModelPromptCache {
  short: number;
  long: number;
}

export interface ModelImageResizeOptions {
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
  jpegQuality?: number;
}

export interface ModelImageInputLimits {
  maxPerMessage?: number;
  maxPerRequest?: number;
  resize?: ModelImageResizeOptions;
}

export interface ModelInputLimits {
  maxRequestBytes?: number;
  images?: ModelImageInputLimits;
}

export interface ChatTemplateThinkingKwarg {
  $var: "thinking.enabled" | "thinking.effort" | "thinking.budget";
  omitWhenOff?: boolean;
}

export interface OpenRouterRouting {
  allow_fallbacks?: boolean;
  require_parameters?: boolean;
  data_collection?: "deny" | "allow";
  zdr?: boolean;
  enforce_distillable_text?: boolean;
  order?: string[];
  only?: string[];
  ignore?: string[];
  quantizations?: string[];
  sort?: "price" | "throughput" | { by: string; partition?: string };
  max_price?: {
    prompt?: number;
    completion?: number;
    image?: number;
    request?: number;
  };
  preferred_min_throughput?: number | { p50?: number; p75?: number; p90?: number; p99?: number };
  preferred_max_latency?: number | { p50?: number; p75?: number; p90?: number; p99?: number };
}

export type ThinkingBudgetField = "thinking_token_budget" | "thinking_budget" | "thinking_budget_tokens";
export type SessionAffinityFormat = "openai" | "openai-nosession" | "openrouter";

export interface ValidationError {
  field: string;
  message: string;
  value?: unknown;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
}




function isObject(obj: unknown): obj is Record<string, unknown> {
  return typeof obj === "object" && obj !== null && !Array.isArray(obj);
}

function validateCostRates(obj: unknown, prefix: string) {
  const errors: { field: string; message: string; value?: unknown }[] = [];
  if (!isObject(obj)) {
    return [{ field: prefix, message: "must be an object", value: obj }];
  }
  const rates = obj;
  for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
    const val = rates[key];
    if (typeof val !== "number" || val < 0 || !Number.isFinite(val)) {
      errors.push({ field: `${prefix}.${key}`, message: "must be a non-negative number", value: val });
    }
  }
  return errors;
}






export function validateModel(model: Record<string, unknown>) {
  const errors: { field: string; message: string; value?: unknown }[] = [];
  const warnings: { field: string; message: string; value?: unknown }[] = [];

  // Required fields
  validateRequiredFields(model, errors);

  // reasoning
  validateReasoning(model["reasoning"], errors);

  // input modalities
  validateInputModalities(model["input"], errors, warnings);

  // cost
  validateCost(model["cost"], errors, warnings);

  // contextWindow, maxTokens
  for (const field of ["contextWindow", "maxTokens"]) {
    const val = model[field];
    if (typeof val !== "number" || val <= 0 || !Number.isFinite(val)) {
      errors.push({ field, message: "must be a positive number", value: val });
    }
  }

  // promptCache
  validatePromptCache(model["promptCache"], errors);

  // promptCacheRetention
  if (model["promptCacheRetention"] !== undefined && !["short", "long"].includes(model["promptCacheRetention"] as string)) {
    errors.push({ field: "promptCacheRetention", message: "must be 'short' or 'long'", value: model["promptCacheRetention"] });
  }

  validateInputLimits(model["inputLimits"], errors);
  validateCostTiers(model["costTiers"], errors);
  validateSessionAffinityFormat(model["sessionAffinityFormat"], errors);
  validateThinkingBudgetField(model["thinkingBudgetField"], errors);
  validateThinkingLevelMap(model["thinkingLevelMap"], errors, warnings);
  validateCompat(model["compat"], errors);
  validateHeaders(model["headers"], errors);

  return { valid: errors.length === 0, errors, warnings };
}

function validateInputLimits(limits: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (limits !== undefined) {
    const l = limits as Record<string, unknown>;
    if (l && typeof l === "object") {
      const maxReqVal = l["maxRequestBytes"];
      if (maxReqVal !== undefined && (typeof maxReqVal !== "number" || maxReqVal <= 0 || !Number.isFinite(maxReqVal))) {
        errors.push({ field: "inputLimits.maxRequestBytes", message: "must be a positive number", value: maxReqVal });
      }
      if (l["images"] !== undefined) {
        const imgLimits = l["images"] as Record<string, unknown>;
        if (imgLimits && typeof imgLimits === "object") {
          for (const key of ["maxPerMessage", "maxPerRequest"]) {
            const val = imgLimits[key];
            if (val !== undefined && typeof val === "number" && (!Number.isInteger(val) || val < 1)) {
              errors.push({ field: `inputLimits.images.${key}`, message: "must be a positive integer", value: val });
            }
          }
          if (imgLimits["resize"] !== undefined) {
            const resize = imgLimits["resize"] as Record<string, unknown>;
            if (resize && typeof resize === "object") {
              for (const key of ["maxWidth", "maxHeight", "maxBytes"]) {
                const val = resize[key];
                if (val !== undefined && (typeof val !== "number" || val <= 0 || !Number.isFinite(val))) {
                  errors.push({ field: `inputLimits.images.resize.${key}`, message: "must be a positive number", value: val });
                }
              }
              const q = resize["jpegQuality"];
              if (q !== undefined && typeof q === "number" && (!Number.isInteger(q) || q < 1 || q > 100)) {
                errors.push({ field: "inputLimits.images.resize.jpegQuality", message: "must be integer 1-100", value: q });
              }
            }
          }
        }
      }
    }
  }
}

function validateCostTiers(tiers: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (tiers !== undefined) {
    if (!Array.isArray(tiers)) {
      errors.push({ field: "costTiers", message: "must be an array", value: tiers });
    } else {
      for (let i = 0; i < tiers.length; i++) {
        const tier = tiers[i] as Record<string, unknown>;
        if (!tier || typeof tier !== "object") {
          errors.push({ field: `costTiers[${i}]`, message: "must be an object", value: tier });
        } else {
          const tierVal = tier["inputTokensAbove"];
          if (typeof tierVal !== "number" || tierVal <= 0 || !Number.isFinite(tierVal)) {
            errors.push({ field: `costTiers[${i}].inputTokensAbove`, message: "must be a positive number", value: tierVal });
          }
          const rateErrors = validateCostRates(tier, `costTiers[${i}]`);
          if (rateErrors.length > 0) errors.push(...rateErrors);
        }
      }
    }
  }
}

function validateSessionAffinityFormat(val: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (val !== undefined && !["openai", "openai-nosession", "openrouter"].includes(val as string)) {
    errors.push({ field: "sessionAffinityFormat", message: "must be 'openai', 'openai-nosession', or 'openrouter'", value: val });
  }
}

function validateThinkingBudgetField(val: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (val !== undefined && !["thinking_token_budget", "thinking_budget", "thinking_budget_tokens"].includes(val as string)) {
    errors.push({ field: "thinkingBudgetField", message: "must be 'thinking_token_budget', 'thinking_budget', or 'thinking_budget_tokens'", value: val });
  }
}

function validateThinkingLevelMap(val: unknown, errors: { field: string; message: string; value?: unknown }[], warnings: { field: string; message: string; value?: unknown }[]) {
  if (val !== undefined) {
    const map = val as Record<string, unknown>;
    if (typeof map !== "object" || map === null) {
      errors.push({ field: "thinkingLevelMap", message: "must be an object", value: map });
    } else {
      for (const [level, value] of Object.entries(map)) {
        if (value !== null && !Number.isInteger(value)) {
          warnings.push({ field: `thinkingLevelMap.${level}`, message: "should be integer or null", value });
        }
      }
    }
  }
}

function validateCompat(val: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (val !== undefined && (typeof val !== "object" || val === null || Array.isArray(val))) {
    errors.push({ field: "compat", message: "must be an object", value: val });
  }
}

function validateHeaders(val: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (val !== undefined && (typeof val !== "object" || val === null || Array.isArray(val))) {
    errors.push({ field: "headers", message: "must be an object", value: val });
  }
}

function validateRequiredFields(model: Record<string, unknown>, errors: { field: string; message: string; value?: unknown }[]) {
  for (const field of ["id", "name", "api", "provider", "baseUrl"]) {
    const val = model[field];
    if (typeof val !== "string" || val.trim() === "") {
      errors.push({ field, message: "required non-empty string", value: val });
    }
  }
}

function validateReasoning(val: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (val !== undefined && typeof val !== "boolean") {
    errors.push({ field: "reasoning", message: "must be boolean", value: val });
  }
}

function validateInputModalities(val: unknown, errors: { field: string; message: string; value?: unknown }[], warnings: { field: string; message: string; value?: unknown }[]) {
  if (!Array.isArray(val) || val.length === 0) {
    errors.push({ field: "input", message: "must be non-empty array", value: val });
  } else {
    for (const modality of val) {
      if (!["text", "image"].includes(modality as string)) {
        warnings.push({ field: "input", message: `unknown modality: ${modality}`, value: modality });
      }
    }
  }
}

function validateCost(val: unknown, errors: { field: string; message: string; value?: unknown }[], warnings: { field: string; message: string; value?: unknown }[]) {
  if (val === undefined) {
    errors.push({ field: "cost", message: "required", value: undefined });
  } else {
    const cost = val as Record<string, unknown>;
    const rateErrors = validateCostRates(cost, "cost");
    if (rateErrors.length > 0) errors.push(...rateErrors);
    if (Array.isArray(cost["tiers"])) {
      for (let i = 0; i < cost["tiers"].length; i++) {
        const tier = cost["tiers"][i] as Record<string, unknown>;
        if (!tier || typeof tier !== "object") {
          errors.push({ field: `cost.tiers[${i}]`, message: "must be an object", value: tier });
        } else {
          const tierVal = tier["inputTokensAbove"];
          if (typeof tierVal !== "number" || tierVal <= 0 || !Number.isFinite(tierVal)) {
            errors.push({ field: `cost.tiers[${i}].inputTokensAbove`, message: "must be a positive number", value: tierVal });
          }
          const tierRateErrors = validateCostRates(tier, `cost.tiers[${i}]`);
          if (tierRateErrors.length > 0) errors.push(...tierRateErrors);
        }
      }
      const tiers = cost["tiers"] as Array<{ inputTokensAbove: number }>;
      for (let i = 1; i < tiers.length; i++) {
        if (tiers[i]!.inputTokensAbove <= tiers[i - 1]!.inputTokensAbove) {
          warnings.push({ field: `cost.tiers[${i}]`, message: "tiers should be sorted by inputTokensAbove ascending", value: tiers[i] });
        }
      }
    }
  }
}

function validatePromptCache(val: unknown, errors: { field: string; message: string; value?: unknown }[]) {
  if (val !== undefined) {
    const cache = val as Record<string, unknown>;
    if (!cache || typeof cache !== "object") {
      errors.push({ field: "promptCache", message: "must be an object", value: val });
    } else {
      for (const key of ["short", "long"]) {
        const v = cache[key];
        if (typeof v !== "number" || v <= 0 || !Number.isFinite(v)) {
          errors.push({ field: `promptCache.${key}`, message: "must be a positive number (seconds)", value: v });
        }
      }
    }
  }
}

export function validateAllModels(models: Record<string, Record<string, Record<string, unknown>>>) {
  const allErrors: { field: string; message: string; value?: unknown }[] = [];
  const allWarnings: { field: string; message: string; value?: unknown }[] = [];

  for (const [provider, providerModels] of Object.entries(models)) {
    for (const [modelId, model] of Object.entries(providerModels)) {
      const result = validateModel(model);
      if (!result.valid) {
        for (const err of result.errors) {
          allErrors.push({ ...err, field: `${provider}.${modelId}.${err.field}` });
        }
      }
      for (const warn of result.warnings) {
        allWarnings.push({ ...warn, field: `${provider}.${modelId}.${warn.field}` });
      }
    }
  }

  return { valid: allErrors.length === 0, errors: allErrors, warnings: allWarnings };
}