import type { TraceEvent, TraceStats } from "@aerograph/contracts";

export interface ModelRate {
  /** USD per 1M input tokens */
  inputPer1M: number;
  /** USD per 1M cached input tokens */
  cachedInputPer1M: number;
  /** USD per 1M output tokens */
  outputPer1M: number;
}

/**
 * Ordered from most specific to least specific so prefix/substring matching
 * resolves e.g. `gpt-4o-mini` before `gpt-4o` and `gemini-2.5-flash-lite` before `gemini-2.5-flash`.
 */
const MODEL_RATES: Array<[string, ModelRate]> = [
  // OpenAI
  ["gpt-5-nano", { inputPer1M: 0.05, cachedInputPer1M: 0.005, outputPer1M: 0.40 }],
  ["gpt-5-mini", { inputPer1M: 0.25, cachedInputPer1M: 0.025, outputPer1M: 2.00 }],
  ["gpt-5", { inputPer1M: 1.25, cachedInputPer1M: 0.125, outputPer1M: 10.00 }],
  ["gpt-4.1-nano", { inputPer1M: 0.10, cachedInputPer1M: 0.025, outputPer1M: 0.40 }],
  ["gpt-4.1-mini", { inputPer1M: 0.40, cachedInputPer1M: 0.10, outputPer1M: 1.60 }],
  ["gpt-4.1", { inputPer1M: 2.00, cachedInputPer1M: 0.50, outputPer1M: 8.00 }],
  ["gpt-4o-mini", { inputPer1M: 0.15, cachedInputPer1M: 0.075, outputPer1M: 0.60 }],
  ["gpt-4o", { inputPer1M: 2.50, cachedInputPer1M: 1.25, outputPer1M: 10.00 }],
  ["o4-mini", { inputPer1M: 1.10, cachedInputPer1M: 0.275, outputPer1M: 4.40 }],
  ["o3-mini", { inputPer1M: 1.10, cachedInputPer1M: 0.275, outputPer1M: 4.40 }],
  ["o3", { inputPer1M: 2.00, cachedInputPer1M: 0.50, outputPer1M: 8.00 }],
  // Anthropic
  ["claude-opus-4", { inputPer1M: 15.00, cachedInputPer1M: 1.50, outputPer1M: 75.00 }],
  ["claude-sonnet-4", { inputPer1M: 3.00, cachedInputPer1M: 0.30, outputPer1M: 15.00 }],
  ["claude-haiku-4", { inputPer1M: 0.80, cachedInputPer1M: 0.08, outputPer1M: 4.00 }],
  ["claude-3-7-sonnet", { inputPer1M: 3.00, cachedInputPer1M: 0.30, outputPer1M: 15.00 }],
  ["claude-3-5-sonnet", { inputPer1M: 3.00, cachedInputPer1M: 0.30, outputPer1M: 15.00 }],
  ["claude-3-5-haiku", { inputPer1M: 0.80, cachedInputPer1M: 0.08, outputPer1M: 4.00 }],
  // Google Gemini
  ["gemini-3.5-flash-lite", { inputPer1M: 0.10, cachedInputPer1M: 0.025, outputPer1M: 0.40 }],
  ["gemini-3.5-flash", { inputPer1M: 0.30, cachedInputPer1M: 0.075, outputPer1M: 2.50 }],
  ["gemini-2.5-flash-lite", { inputPer1M: 0.10, cachedInputPer1M: 0.025, outputPer1M: 0.40 }],
  ["gemini-2.5-flash", { inputPer1M: 0.30, cachedInputPer1M: 0.075, outputPer1M: 2.50 }],
  ["gemini-2.5-pro", { inputPer1M: 1.25, cachedInputPer1M: 0.3125, outputPer1M: 10.00 }],
  ["gemini-2.0-flash-lite", { inputPer1M: 0.075, cachedInputPer1M: 0.02, outputPer1M: 0.30 }],
  ["gemini-2.0-flash", { inputPer1M: 0.10, cachedInputPer1M: 0.025, outputPer1M: 0.40 }],
  ["gemini-1.5-pro", { inputPer1M: 1.25, cachedInputPer1M: 0.3125, outputPer1M: 5.00 }],
  ["gemini-1.5-flash", { inputPer1M: 0.075, cachedInputPer1M: 0.02, outputPer1M: 0.30 }],
  // OpenRouter / OSS popular endpoints
  ["deepseek-r1", { inputPer1M: 0.55, cachedInputPer1M: 0.14, outputPer1M: 2.19 }],
  ["deepseek-chat", { inputPer1M: 0.27, cachedInputPer1M: 0.07, outputPer1M: 1.10 }],
  ["deepseek-v3", { inputPer1M: 0.27, cachedInputPer1M: 0.07, outputPer1M: 1.10 }],
  ["llama-3.3-70b", { inputPer1M: 0.35, cachedInputPer1M: 0.35, outputPer1M: 0.40 }],
  ["llama-3.1-70b", { inputPer1M: 0.35, cachedInputPer1M: 0.35, outputPer1M: 0.40 }],
  ["qwen-2.5-72b", { inputPer1M: 0.35, cachedInputPer1M: 0.35, outputPer1M: 0.40 }]
];

export function normalizeModelName(modelName?: string | null): string {
  if (!modelName) return "";
  const trimmed = modelName.trim().toLowerCase();
  const slashIdx = trimmed.lastIndexOf("/");
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
}

export function lookupModelRate(modelName?: string | null): ModelRate | null {
  if (!modelName) return null;
  const raw = modelName.trim().toLowerCase();
  if (!raw) return null;
  if (raw.endsWith(":free")) {
    return { inputPer1M: 0, cachedInputPer1M: 0, outputPer1M: 0 };
  }
  const normalized = normalizeModelName(raw);
  for (const [prefix, rate] of MODEL_RATES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}.`) || normalized.includes(prefix)) {
      return rate;
    }
  }
  return null;
}

export function formatUsd(usd: number | null | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return "—";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export interface TraceCostSummary {
  liveSpendUsd: number | null;
  savedByReplayUsd: number | null;
  hasKnownPricing: boolean;
}

export function estimateTraceCosts(
  stats: TraceStats | null,
  events?: TraceEvent[]
): TraceCostSummary {
  if (!stats) {
    return { liveSpendUsd: null, savedByReplayUsd: null, hasKnownPricing: false };
  }

  let liveSum = 0;
  let savedSum = 0;
  let knownCount = 0;
  const mode = stats.executionMode ?? "record";

  if (events && events.length > 0) {
    let sawResponseWithUsage = false;
    for (const ev of events) {
      if (ev.kind !== "response") continue;
      const p = (ev as any).payload;
      const usage = p?.usage;
      const modelName = p?.model?.name;
      if (!usage || !modelName) continue;
      sawResponseWithUsage = true;

      const rate = lookupModelRate(modelName);
      if (!rate) continue;
      knownCount++;

      const inTok = Number(usage.inputTokens ?? 0);
      const outTok = Number(usage.outputTokens ?? 0);
      const reasoningTok = Number(usage.reasoningTokens ?? 0);
      const kvCachedTok = Math.min(inTok, Number(usage.cachedInputTokens ?? usage.cachedTokens ?? 0));
      const uncachedInTok = Math.max(0, inTok - kvCachedTok);
      // Treat hidden reasoning tokens as output tokens if not already folded into outputTokens
      const totalOutBilled = outTok + (usage.totalTokens != null && usage.totalTokens >= inTok + outTok + reasoningTok ? reasoningTok : 0);

      const fullCost =
        (uncachedInTok / 1_000_000) * rate.inputPer1M +
        (kvCachedTok / 1_000_000) * rate.cachedInputPer1M +
        (totalOutBilled / 1_000_000) * rate.outputPer1M;

      const isCachedReplaySpan =
        ev.replaySource === "cache" ||
        (mode === "replay" && ev.replaySource !== "live") ||
        (mode === "fork" && ev.replaySource == null);

      if (isCachedReplaySpan) {
        savedSum += fullCost;
      } else {
        liveSum += fullCost;
      }
    }

    if (sawResponseWithUsage) {
      return knownCount > 0
        ? { liveSpendUsd: liveSum, savedByReplayUsd: savedSum, hasKnownPricing: true }
        : { liveSpendUsd: null, savedByReplayUsd: null, hasKnownPricing: false };
    }
  }

  // Fallback to modelBreakdown aggregates when full events are unavailable
  for (const entry of stats.modelBreakdown ?? []) {
    const rate = lookupModelRate(entry.modelName);
    if (!rate) continue;
    knownCount++;
    const inTok = Number(entry.inputTokens ?? 0);
    const outTok = Number(entry.outputTokens ?? 0);
    const total = Math.max(1, inTok + outTok);
    const inShare = inTok / total;
    const outShare = outTok / total;

    const liveTok = Number(entry.liveTokens ?? (mode === "record" ? entry.totalTokens ?? 0 : 0));
    const cachedTok = Number(entry.cachedTokens ?? 0);

    liveSum +=
      ((liveTok * inShare) / 1_000_000) * rate.inputPer1M +
      ((liveTok * outShare) / 1_000_000) * rate.outputPer1M;
    savedSum +=
      ((cachedTok * inShare) / 1_000_000) * rate.inputPer1M +
      ((cachedTok * outShare) / 1_000_000) * rate.outputPer1M;
  }

  return knownCount > 0
    ? { liveSpendUsd: liveSum, savedByReplayUsd: savedSum, hasKnownPricing: true }
    : { liveSpendUsd: null, savedByReplayUsd: null, hasKnownPricing: false };
}

export function estimateQuickSavedUsd(modelName?: string | null, cachedTokens?: number | null): number {
  if (!cachedTokens || cachedTokens <= 0) return 0;
  const rate = lookupModelRate(modelName);
  if (!rate) return 0;
  // Blend typical 70% input / 30% output when only aggregate token count is known
  const blendedPer1M = rate.inputPer1M * 0.7 + rate.outputPer1M * 0.3;
  return (cachedTokens / 1_000_000) * blendedPer1M;
}
