/**
 * packages/sdk/src/telemetry/mapper.ts
 *
 * Generic canonical telemetry mapper utility.
 *
 * Provides framework-agnostic helpers to build and validate the canonical
 * TelemetryModelInfo, TelemetryUsage, and event-level telemetry fields that
 * are new in schema v1.1.0.
 *
 * Design principles (from constitution):
 *  - Adapters call these helpers; they never invent schema fields ad-hoc.
 *  - All fields are optional — partial data is accepted gracefully.
 *  - Cost is NOT computed or stored here; it is derived by the analytics layer.
 */

import {
  type TelemetryModelInfo,
  type TelemetryUsage,
  telemetryModelInfoSchema,
  telemetryUsageSchema
} from "@aerograph/contracts";

// ─── Public surface types ──────────────────────────────────────────────────

/** Raw model info as supplied by a framework adapter (all fields optional). */
export type RawModelInput = {
  name?: string | null;
  provider?: string | null;
  version?: string | null;
};

/** Raw usage counters as supplied by a framework adapter (all fields optional). */
export type RawUsageInput = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  cachedTokens?: number | null;
  cachedInputTokens?: number | null;
  reasoningTokens?: number | null;
  /** Alias: some frameworks call input tokens "prompt_tokens" */
  prompt_tokens?: number | null;
  /** Alias: some frameworks call output tokens "completion_tokens" */
  completion_tokens?: number | null;
  /** Alias: some frameworks use "total_tokens" */
  total_tokens?: number | null;
  /** Alias: OpenAI prompt cache hits */
  cached_tokens?: number | null;
  /** Alias: Anthropic prompt cache hits */
  cache_read_input_tokens?: number | null;
  /** Alias: OpenAI/Anthropic/Gemini reasoning tokens */
  reasoning_tokens?: number | null;
  thinking_tokens?: number | null;
};

/**
 * Extracts normalized token usage (including prompt-cache and reasoning tokens)
 * from raw OpenAI, Anthropic, or Gemini response payloads.
 */
export function extractProviderUsage(rawPayload: any): TelemetryUsage | undefined {
  if (!rawPayload || typeof rawPayload !== "object") return undefined;
  const u = rawPayload.usage;
  const gm = rawPayload.usageMetadata ?? rawPayload.usage_metadata;

  if (u && typeof u === "object") {
    return mapUsage({
      inputTokens: u.inputTokens ?? u.input_tokens ?? u.prompt_tokens,
      outputTokens: u.outputTokens ?? u.output_tokens ?? u.completion_tokens,
      totalTokens: u.totalTokens ?? u.total_tokens,
      cachedInputTokens:
        u.cachedInputTokens ??
        u.cached_tokens ??
        u.cache_read_input_tokens ??
        u.prompt_tokens_details?.cached_tokens ??
        u.input_tokens_details?.cached_tokens,
      cachedTokens: u.cachedTokens,
      reasoningTokens:
        u.reasoningTokens ??
        u.reasoning_tokens ??
        u.thinking_tokens ??
        u.completion_tokens_details?.reasoning_tokens ??
        u.output_tokens_details?.reasoning_tokens
    });
  }

  if (gm && typeof gm === "object") {
    return mapUsage({
      inputTokens: gm.promptTokenCount ?? gm.prompt_token_count,
      outputTokens: gm.candidatesTokenCount ?? gm.candidates_token_count,
      totalTokens: gm.totalTokenCount ?? gm.total_token_count,
      cachedInputTokens: gm.cachedContentTokenCount ?? gm.cached_content_token_count,
      reasoningTokens: gm.thoughtsTokenCount ?? gm.thoughts_token_count
    });
  }

  return undefined;
}

/** Complete telemetry block that may be spread into a trace event. */
export type CanonicalTelemetry = {
  model?: TelemetryModelInfo;
  usage?: TelemetryUsage;
  durationMs?: number;
  projectId?: string;
  environment?: string;
  tags?: Record<string, string>;
};

// ─── Model mapping ─────────────────────────────────────────────────────────

/**
 * Build a validated {@link TelemetryModelInfo} from raw adapter input.
 *
 * Returns `undefined` if the input has no usable model name.
 */
export function mapModelInfo(raw: RawModelInput): TelemetryModelInfo | undefined {
  const name = raw.name?.trim();
  if (!name) return undefined;

  const parsed = telemetryModelInfoSchema.safeParse({
    name,
    provider: raw.provider?.trim() || undefined,
    version: raw.version?.trim() || undefined
  });

  return parsed.success ? parsed.data : undefined;
}

// ─── Usage mapping ─────────────────────────────────────────────────────────

/**
 * Build a validated {@link TelemetryUsage} from raw adapter input.
 *
 * Normalizes common framework aliases (prompt_tokens, completion_tokens, etc.)
 * to canonical field names before validation.
 * Returns `undefined` if no token count data is available.
 */
export function mapUsage(raw: RawUsageInput): TelemetryUsage | undefined {
  const inputTokens = raw.inputTokens ?? raw.prompt_tokens ?? undefined;
  const outputTokens = raw.outputTokens ?? raw.completion_tokens ?? undefined;
  const totalTokens =
    raw.totalTokens ?? raw.total_tokens ?? sumIfAvailable(inputTokens, outputTokens);
  const cachedTokens = raw.cachedTokens ?? undefined;
  const cachedInputTokens =
    raw.cachedInputTokens ?? raw.cached_tokens ?? raw.cache_read_input_tokens ?? cachedTokens ?? undefined;
  let reasoningTokens =
    raw.reasoningTokens ?? raw.reasoning_tokens ?? raw.thinking_tokens ?? undefined;

  // Infer hidden reasoning/thinking tokens when omitted by OpenAI-compat gateways (e.g. Gemini compat)
  if (
    reasoningTokens === undefined &&
    totalTokens !== undefined &&
    inputTokens !== undefined &&
    outputTokens !== undefined &&
    totalTokens > inputTokens + outputTokens
  ) {
    reasoningTokens = totalTokens - inputTokens - outputTokens;
  }

  // All fields undefined → nothing useful to emit
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cachedTokens === undefined &&
    cachedInputTokens === undefined &&
    reasoningTokens === undefined
  ) {
    return undefined;
  }

  const parsed = telemetryUsageSchema.safeParse({
    inputTokens: coerceNonNegativeInt(inputTokens),
    outputTokens: coerceNonNegativeInt(outputTokens),
    totalTokens: coerceNonNegativeInt(totalTokens),
    cachedTokens: coerceNonNegativeInt(cachedTokens),
    cachedInputTokens: coerceNonNegativeInt(cachedInputTokens),
    reasoningTokens: coerceNonNegativeInt(reasoningTokens)
  });

  return parsed.success ? parsed.data : undefined;
}

// ─── Composite builder ─────────────────────────────────────────────────────

/**
 * Build a complete {@link CanonicalTelemetry} block from disparate raw inputs.
 *
 * @param params - Raw data and optional enrichment.
 * @returns Canonical telemetry block ready to be spread into a trace event.
 */
export function buildCanonicalTelemetry(params: {
  model?: RawModelInput;
  usage?: RawUsageInput;
  durationMs?: number | null;
  projectId?: string | null;
  environment?: string | null;
  tags?: Record<string, string> | null;
}): CanonicalTelemetry {
  const result: CanonicalTelemetry = {};

  if (params.model) {
    const mapped = mapModelInfo(params.model);
    if (mapped) result.model = mapped;
  }

  if (params.usage) {
    const mapped = mapUsage(params.usage);
    if (mapped) result.usage = mapped;
  }

  if (typeof params.durationMs === "number" && params.durationMs >= 0) {
    result.durationMs = Math.round(params.durationMs);
  }

  if (params.projectId?.trim()) {
    result.projectId = params.projectId.trim();
  }

  if (params.environment?.trim()) {
    result.environment = params.environment.trim();
  }

  if (params.tags && Object.keys(params.tags).length > 0) {
    result.tags = params.tags;
  }

  return result;
}

// ─── Duration helpers ──────────────────────────────────────────────────────

/**
 * Compute duration in milliseconds from a start timestamp (ms epoch).
 * Returns `undefined` if startMs is not available.
 */
export function computeDurationMs(startMs: number | undefined): number | undefined {
  if (startMs === undefined) return undefined;
  return Math.max(0, Date.now() - startMs);
}

// ─── Internal helpers ──────────────────────────────────────────────────────

function sumIfAvailable(
  a: number | null | undefined,
  b: number | null | undefined
): number | undefined {
  if (a == null && b == null) return undefined;
  return (a ?? 0) + (b ?? 0);
}

function coerceNonNegativeInt(v: number | null | undefined): number | undefined {
  if (v == null) return undefined;
  const n = Math.round(v);
  return n >= 0 ? n : undefined;
}
