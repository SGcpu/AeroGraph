import type { InferenceOverrides, TraceAnalysis, TraceEvent, TraceStats } from "@aerograph/contracts";

const useColor =
  typeof process !== "undefined" &&
  !process.env.NO_COLOR &&
  process.env.TERM !== "dumb" &&
  Boolean(process.stdout?.isTTY || process.env.FORCE_COLOR);

function code(s: string): string {
  return useColor ? s : "";
}

/**
 * Carbon Monochrome + Signal Amber / Emerald / Crimson terminal palette.
 */
export const c = {
  reset: code("\x1b[0m"),
  bold: code("\x1b[1m"),
  dim: code("\x1b[90m"),
  white: code("\x1b[97m"),
  silver: code("\x1b[37m"),
  amber: code("\x1b[33m"),
  brightAmber: code("\x1b[1;33m"),
  green: code("\x1b[32m"),
  red: code("\x1b[31m"),
  cyan: code("\x1b[36m")
};

const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, "");
}

export function padRightVisible(s: string, width: number): string {
  const visibleLen = stripAnsi(s).length;
  if (visibleLen >= width) return s;
  return s + " ".repeat(width - visibleLen);
}

export function padLeftVisible(s: string, width: number): string {
  const visibleLen = stripAnsi(s).length;
  if (visibleLen >= width) return s;
  return " ".repeat(width - visibleLen) + s;
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function fmtDurationCompact(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  return secs >= 60 ? `${secs.toFixed(0)}s` : `${secs.toFixed(1)}s`;
}

export function fmtClockTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString();
}

export function resolveWebUiUrl(collectorUrl?: string | null): string {
  const raw = (collectorUrl || "http://127.0.0.1:4317").replace(/\/+$/, "");
  return raw;
}

export interface ModelRate {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
}

const MODEL_RATES: Array<[string, ModelRate]> = [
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
  ["claude-opus-4", { inputPer1M: 15.00, cachedInputPer1M: 1.50, outputPer1M: 75.00 }],
  ["claude-sonnet-4", { inputPer1M: 3.00, cachedInputPer1M: 0.30, outputPer1M: 15.00 }],
  ["claude-haiku-4", { inputPer1M: 0.80, cachedInputPer1M: 0.08, outputPer1M: 4.00 }],
  ["claude-3-7-sonnet", { inputPer1M: 3.00, cachedInputPer1M: 0.30, outputPer1M: 15.00 }],
  ["claude-3-5-sonnet", { inputPer1M: 3.00, cachedInputPer1M: 0.30, outputPer1M: 15.00 }],
  ["claude-3-5-haiku", { inputPer1M: 0.80, cachedInputPer1M: 0.08, outputPer1M: 4.00 }],
  ["gemini-3.5-flash-lite", { inputPer1M: 0.10, cachedInputPer1M: 0.025, outputPer1M: 0.40 }],
  ["gemini-3.5-flash", { inputPer1M: 0.30, cachedInputPer1M: 0.075, outputPer1M: 2.50 }],
  ["gemini-2.5-flash-lite", { inputPer1M: 0.10, cachedInputPer1M: 0.025, outputPer1M: 0.40 }],
  ["gemini-2.5-flash", { inputPer1M: 0.30, cachedInputPer1M: 0.075, outputPer1M: 2.50 }],
  ["gemini-2.5-pro", { inputPer1M: 1.25, cachedInputPer1M: 0.3125, outputPer1M: 10.00 }],
  ["gemini-2.0-flash-lite", { inputPer1M: 0.075, cachedInputPer1M: 0.02, outputPer1M: 0.30 }],
  ["gemini-2.0-flash", { inputPer1M: 0.10, cachedInputPer1M: 0.025, outputPer1M: 0.40 }],
  ["gemini-1.5-pro", { inputPer1M: 1.25, cachedInputPer1M: 0.3125, outputPer1M: 5.00 }],
  ["gemini-1.5-flash", { inputPer1M: 0.075, cachedInputPer1M: 0.02, outputPer1M: 0.30 }],
  ["deepseek-r1", { inputPer1M: 0.55, cachedInputPer1M: 0.14, outputPer1M: 2.19 }],
  ["deepseek-chat", { inputPer1M: 0.27, cachedInputPer1M: 0.07, outputPer1M: 1.10 }],
  ["deepseek-v3", { inputPer1M: 0.27, cachedInputPer1M: 0.07, outputPer1M: 1.10 }],
  ["llama-3.3-70b", { inputPer1M: 0.35, cachedInputPer1M: 0.35, outputPer1M: 0.40 }],
  ["qwen-2.5-72b", { inputPer1M: 0.35, cachedInputPer1M: 0.35, outputPer1M: 0.40 }]
];

export function lookupModelRate(modelName?: string | null): ModelRate | null {
  if (!modelName) return null;
  const raw = modelName.trim().toLowerCase();
  if (!raw) return null;
  if (raw.endsWith(":free")) return { inputPer1M: 0, cachedInputPer1M: 0, outputPer1M: 0 };
  const slashIdx = raw.lastIndexOf("/");
  const norm = slashIdx >= 0 ? raw.slice(slashIdx + 1) : raw;
  for (const [prefix, rate] of MODEL_RATES) {
    if (norm === prefix || norm.startsWith(`${prefix}-`) || norm.startsWith(`${prefix}.`) || norm.includes(prefix)) {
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

export function estimateQuickSavedUsd(modelName?: string | null, cachedTokens?: number | null): number {
  if (!cachedTokens || cachedTokens <= 0) return 0;
  const rate = lookupModelRate(modelName);
  if (!rate) return 0;
  return (cachedTokens / 1_000_000) * (rate.inputPer1M * 0.7 + rate.outputPer1M * 0.3);
}

export function estimateStatsCosts(stats: TraceStats | null): {
  liveUsd: number | null;
  savedUsd: number | null;
} {
  if (!stats?.modelBreakdown || stats.modelBreakdown.length === 0) {
    return { liveUsd: null, savedUsd: null };
  }
  const mode = stats.executionMode ?? "record";
  let live = 0;
  let saved = 0;
  let matched = 0;
  for (const e of stats.modelBreakdown) {
    const rate = lookupModelRate(e.modelName);
    if (!rate) continue;
    matched++;
    const inTok = Number(e.inputTokens ?? 0);
    const outTok = Number(e.outputTokens ?? 0);
    const total = Math.max(1, inTok + outTok);
    const inShare = inTok / total;
    const outShare = outTok / total;
    const liveTok = Number(e.liveTokens ?? (mode === "record" ? e.totalTokens ?? 0 : 0));
    const cachedTok = Number(e.cachedTokens ?? 0);
    live += ((liveTok * inShare) / 1_000_000) * rate.inputPer1M + ((liveTok * outShare) / 1_000_000) * rate.outputPer1M;
    saved += ((cachedTok * inShare) / 1_000_000) * rate.inputPer1M + ((cachedTok * outShare) / 1_000_000) * rate.outputPer1M;
  }
  return matched > 0 ? { liveUsd: live, savedUsd: saved } : { liveUsd: null, savedUsd: null };
}

export interface StackedSeg {
  label: string;
  value: number;
  color: string;
}

export function renderStackedBar(segments: StackedSeg[], width = 36): string {
  const pos = segments.filter((s) => s.value > 0);
  const total = pos.reduce((sum, s) => sum + s.value, 0);
  if (total <= 0) return `${c.dim}${"░".repeat(width)}${c.reset}`;

  let used = 0;
  const parts: string[] = [];
  pos.forEach((seg, idx) => {
    const remaining = width - used;
    if (remaining <= 0) return;
    const chars =
      idx === pos.length - 1
        ? remaining
        : Math.max(1, Math.min(remaining, Math.round((seg.value / total) * width)));
    used += chars;
    parts.push(`${seg.color}${"█".repeat(chars)}${c.reset}`);
  });
  return parts.join("");
}

export function buildSdkConfigSnippet(overrides: InferenceOverrides, lang: "python" | "ts"): string {
  const lines: string[] = [];
  if (lang === "python") {
    if (overrides.model) lines.push(`model="${overrides.model}",`);
    if (overrides.temperature !== undefined) {
      lines.push(overrides.temperature === null ? "# remove temperature" : `temperature=${overrides.temperature},`);
    }
    if (overrides.topP !== undefined) {
      lines.push(overrides.topP === null ? "# remove top_p" : `top_p=${overrides.topP},`);
    }
    if (overrides.maxTokens !== undefined) lines.push(`max_tokens=${overrides.maxTokens},`);
    if (overrides.reasoningEffort !== undefined) {
      lines.push(
        overrides.reasoningEffort === null
          ? "# remove reasoning_effort"
          : `reasoning_effort="${overrides.reasoningEffort}",`
      );
    }
    if (overrides.thinkingBudget !== undefined) {
      lines.push(
        overrides.thinkingBudget === null
          ? "# remove thinking"
          : `thinking={"type": "enabled", "budget_tokens": ${overrides.thinkingBudget}},`
      );
    }
    if (overrides.verbosity !== undefined) {
      lines.push(overrides.verbosity === null ? "# remove verbosity" : `verbosity="${overrides.verbosity}",`);
    }
    return lines.join("\n");
  }

  if (overrides.model) lines.push(`model: "${overrides.model}",`);
  if (overrides.temperature !== undefined) {
    lines.push(overrides.temperature === null ? "// remove temperature" : `temperature: ${overrides.temperature},`);
  }
  if (overrides.topP !== undefined) {
    lines.push(overrides.topP === null ? "// remove top_p" : `top_p: ${overrides.topP},`);
  }
  if (overrides.maxTokens !== undefined) lines.push(`max_tokens: ${overrides.maxTokens},`);
  if (overrides.reasoningEffort !== undefined) {
    lines.push(
      overrides.reasoningEffort === null
        ? "// remove reasoning_effort"
        : `reasoning_effort: "${overrides.reasoningEffort}",`
    );
  }
  if (overrides.thinkingBudget !== undefined) {
    lines.push(
      overrides.thinkingBudget === null
        ? "// remove thinking"
        : `thinking: { type: "enabled", budget_tokens: ${overrides.thinkingBudget} },`
    );
  }
  if (overrides.verbosity !== undefined) {
    lines.push(overrides.verbosity === null ? "// remove verbosity" : `verbosity: "${overrides.verbosity}",`);
  }
  return lines.join("\n");
}

export interface SilentFailureItem {
  kind: string;
  spanId?: string;
  message: string;
}

export function extractSilentFailures(
  events: TraceEvent[],
  analysis: TraceAnalysis | null
): SilentFailureItem[] {
  const out: SilentFailureItem[] = [];
  for (const ev of events) {
    const p = (ev as any).payload;
    const tags = (ev as any).tags;
    const fr = p?.finishReason ?? p?.finish_reason ?? tags?.finishReason ?? tags?.finish_reason;
    if (typeof fr === "string" && ["max_tokens", "length", "max_output_tokens"].includes(fr.toLowerCase())) {
      out.push({
        kind: "TRUNCATED",
        spanId: ev.spanId,
        message: `${ev.title || "Response"} hit finish_reason=${fr}`
      });
    }
    if (ev.kind === "retriever" && Array.isArray(p?.documents) && p.documents.length === 0) {
      out.push({
        kind: "EMPTY_RAG",
        spanId: ev.spanId,
        message: `${ev.title || p?.query || "Retriever"} returned 0 documents`
      });
    }
  }
  for (const o of analysis?.toolIntegrity?.orphanedToolCalls ?? []) {
    out.push({
      kind: "ORPHAN_TOOL",
      spanId: o.spanId,
      message: `${o.toolName || o.toolCallId} has no matching tool_result`
    });
  }
  for (const m of analysis?.toolIntegrity?.malformedToolArgs ?? []) {
    out.push({
      kind: "BAD_JSON",
      spanId: m.spanId,
      message: `${m.toolName || m.spanId}: ${m.error}`
    });
  }
  for (const d of analysis?.toolIntegrity?.schemaDriftWarnings ?? []) {
    out.push({ kind: "SCHEMA_DRIFT", message: d.message });
  }
  for (const l of analysis?.loops ?? []) {
    out.push({
      kind: "LOOP",
      spanId: l.spanIds?.[0],
      message: `${l.severity || "medium"}: ${l.reason}`
    });
  }
  return out;
}
