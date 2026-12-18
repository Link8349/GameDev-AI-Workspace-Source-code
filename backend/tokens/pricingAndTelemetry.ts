import type { ModelPricingEntry, ProviderUsageMetadata, TokenMeasurementSource } from '../../shared/tokenTypes';

export const TOKEN_PRICING_VERSION = '2026-12-gemini-v1';
export const TOKEN_PRICING_DATE = '2026-12-18';

/**
 * Documented provider pricing table (USD per 1M tokens).
 * Pricing version and date are recorded on every invocation and benchmark record.
 */
export const MODEL_PRICING_CATALOG: ModelPricingEntry[] = [
  {
    provider: 'gemini',
    model: 'gemini-2.5-pro',
    pricingVersion: TOKEN_PRICING_VERSION,
    effectiveDate: TOKEN_PRICING_DATE,
    inputPerMillionUsd: 1.25,
    outputPerMillionUsd: 10.0,
    cachedInputPerMillionUsd: 0.3125,
    supportsPromptCaching: false,
    maxContextTokens: 1_000_000,
  },
  {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    pricingVersion: TOKEN_PRICING_VERSION,
    effectiveDate: TOKEN_PRICING_DATE,
    inputPerMillionUsd: 0.3,
    outputPerMillionUsd: 2.5,
    cachedInputPerMillionUsd: 0.075,
    supportsPromptCaching: false,
    maxContextTokens: 1_000_000,
  },
  {
    provider: 'gemini',
    model: 'gemini-3-pro-preview',
    pricingVersion: TOKEN_PRICING_VERSION,
    effectiveDate: TOKEN_PRICING_DATE,
    inputPerMillionUsd: 2.0,
    outputPerMillionUsd: 12.0,
    cachedInputPerMillionUsd: 0.5,
    supportsPromptCaching: false,
    maxContextTokens: 1_000_000,
  },
  {
    provider: 'gemini',
    model: 'gemini-4-image',
    pricingVersion: TOKEN_PRICING_VERSION,
    effectiveDate: TOKEN_PRICING_DATE,
    inputPerMillionUsd: 0.5,
    outputPerMillionUsd: 3.0,
    cachedInputPerMillionUsd: 0.125,
    supportsPromptCaching: false,
    maxContextTokens: 128_000,
  },
  {
    provider: 'deterministic-local',
    model: 'none',
    pricingVersion: TOKEN_PRICING_VERSION,
    effectiveDate: TOKEN_PRICING_DATE,
    inputPerMillionUsd: 0,
    outputPerMillionUsd: 0,
    cachedInputPerMillionUsd: 0,
    supportsPromptCaching: false,
    maxContextTokens: 0,
  },
];

/**
 * Deterministic local token estimator (~4 chars per token for English + source code).
 * Always tagged as 'locally_estimated' — never presented as provider-reported usage.
 */
export function estimateTokensLocal(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function getModelPricing(model: string): ModelPricingEntry {
  const exact = MODEL_PRICING_CATALOG.find((m) => m.model === model);
  if (exact) return exact;
  if (model === 'none' || model.startsWith('deterministic')) {
    return MODEL_PRICING_CATALOG[MODEL_PRICING_CATALOG.length - 1];
  }
  return MODEL_PRICING_CATALOG[0];
}

export function calculateEstimatedCostUsd(input: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}): { costUsd: number; pricingVersion: string } {
  const entry = getModelPricing(input.model);
  const cached = Math.max(0, Math.min(input.cachedInputTokens ?? 0, input.inputTokens));
  const uncachedInput = Math.max(0, input.inputTokens - cached);

  const costUsd =
    (uncachedInput / 1_000_000) * entry.inputPerMillionUsd +
    (cached / 1_000_000) * entry.cachedInputPerMillionUsd +
    (Math.max(0, input.outputTokens) / 1_000_000) * entry.outputPerMillionUsd;

  return {
    costUsd: Number(costUsd.toFixed(6)),
    pricingVersion: entry.pricingVersion,
  };
}

/**
 * Resolves exact token usage prioritizing provider-reported usageMetadata when present,
 * falling back to clearly labeled local estimates when the provider omits usage telemetry.
 */
export function resolveUsageWithProvenance(input: {
  providerUsage?: ProviderUsageMetadata | null;
  promptText: string;
  outputText: string;
}): {
  measurementSource: TokenMeasurementSource;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  promptCacheActive: boolean;
} {
  const pu = input.providerUsage;
  if (pu && (typeof pu.inputTokens === 'number' || typeof pu.outputTokens === 'number')) {
    const inputTokens = Math.max(0, Math.round(pu.inputTokens ?? 0));
    const outputTokens = Math.max(0, Math.round(pu.outputTokens ?? 0));
    const totalTokens = Math.max(inputTokens + outputTokens, Math.round(pu.totalTokens ?? inputTokens + outputTokens));
    const cachedInputTokens = Math.max(0, Math.round(pu.cachedInputTokens ?? 0));
    const cacheReadTokens = Math.max(0, Math.round(pu.cacheReadTokens ?? cachedInputTokens));
    const cacheWriteTokens = Math.max(0, Math.round(pu.cacheWriteTokens ?? 0));
    return {
      measurementSource: 'provider_reported',
      inputTokens,
      outputTokens,
      totalTokens,
      cachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      promptCacheActive: Boolean(pu.providerPromptCacheActive || cachedInputTokens > 0 || cacheReadTokens > 0),
    };
  }

  const inputTokens = estimateTokensLocal(input.promptText);
  const outputTokens = estimateTokensLocal(input.outputText);
  return {
    measurementSource: 'locally_estimated',
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    promptCacheActive: false,
  };
}

export function computeSavingsPct(baseline: number, optimized: number): number {
  if (baseline <= 0) return 0;
  return Number((((baseline - optimized) / baseline) * 100).toFixed(2));
}
