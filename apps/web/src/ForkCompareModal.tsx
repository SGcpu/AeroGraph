import { useMemo, useState, useEffect } from "react";
import type { TraceDiffResult, TraceEvent } from "@aerograph/contracts";
import { ConfigDiffStrip } from "./ConfigDiffStrip";

export interface ForkCompareModalProps {
  parentTraceId: string;
  childTraceId: string;
  parentEvents: TraceEvent[];
  childEvents: TraceEvent[];
  diffResult: TraceDiffResult;
  onFocusSpan: (spanId: string) => void;
  onClose: () => void;
}

type StepStatus = "cache" | "fork_target" | "rippled_live" | "unchanged";

interface PairedStep {
  key: string;
  title: string;
  kind: "llm" | "tool" | "human_input";
  status: StepStatus;
  why: string;
  transientRetry: boolean;
  parentPrompt?: TraceEvent;
  childPrompt?: TraceEvent;
  parentResp?: TraceEvent;
  childResp?: TraceEvent;
  parentTokens: number | null;
  childTokens: number | null;
  parentMs: number | null;
  childMs: number | null;
  reasoningTokens: number | null;
  promptChanged: boolean;
  responseChanged: boolean;
}

function getUsageTotal(ev?: TraceEvent): number | null {
  const u = (ev as any)?.payload?.usage;
  if (!u) return null;
  if (typeof u.totalTokens === "number") return u.totalTokens;
  if (typeof u.inputTokens === "number" || typeof u.outputTokens === "number") {
    return (u.inputTokens ?? 0) + (u.outputTokens ?? 0);
  }
  return null;
}

function getReasoning(ev?: TraceEvent): number | null {
  const u = (ev as any)?.payload?.usage;
  return typeof u?.reasoningTokens === "number" ? u.reasoningTokens : null;
}

function getText(ev?: TraceEvent): string {
  const p = (ev as any)?.payload;
  if (!p) return "";
  if (typeof p.text === "string") return p.text;
  if (typeof p.output === "object") return JSON.stringify(p.output, null, 2);
  if (typeof p.input === "object") return JSON.stringify(p.input, null, 2);
  return "";
}

function buildPairedSteps(
  parentEvents: TraceEvent[],
  childEvents: TraceEvent[],
  diffResult: TraceDiffResult
): PairedStep[] {
  const forkSpanId = diffResult.divergence?.forkPointSpanId ?? null;
  const parentRespByParent = new Map<string, TraceEvent>();
  const childRespByParent = new Map<string, TraceEvent>();

  for (const ev of parentEvents) {
    if (ev.kind === "response" && ev.parentSpanId) parentRespByParent.set(ev.parentSpanId, ev);
  }
  for (const ev of childEvents) {
    if (ev.kind === "response" && ev.parentSpanId) childRespByParent.set(ev.parentSpanId, ev);
  }

  const parentPrompts = parentEvents.filter(
    (e) => e.kind === "prompt" || e.kind === "human_input" || e.kind === "tool_call"
  );
  const childPrompts = childEvents.filter(
    (e) => e.kind === "prompt" || e.kind === "human_input" || e.kind === "tool_call"
  );

  // Pair deterministically by (kind + title) occurrence index so parallel threads align accurately!
  const makeBucketKey = (e: TraceEvent) => `${e.kind}::${e.title ?? ""}`;
  const parentBuckets = new Map<string, TraceEvent[]>();
  const childBuckets = new Map<string, TraceEvent[]>();
  for (const e of parentPrompts) {
    const k = makeBucketKey(e);
    const list = parentBuckets.get(k) ?? [];
    list.push(e);
    parentBuckets.set(k, list);
  }
  for (const e of childPrompts) {
    const k = makeBucketKey(e);
    const list = childBuckets.get(k) ?? [];
    list.push(e);
    childBuckets.set(k, list);
  }

  const seenIdx = new Map<string, number>();
  const orderedKeys: Array<{ key: string; p?: TraceEvent; c?: TraceEvent }> = [];
  const usedChildSpans = new Set<string>();

  for (const p of parentPrompts) {
    const bk = makeBucketKey(p);
    const idx = seenIdx.get(bk) ?? 0;
    seenIdx.set(bk, idx + 1);
    const c = childBuckets.get(bk)?.[idx];
    if (c) usedChildSpans.add(c.spanId);
    orderedKeys.push({ key: `${bk}#${idx}`, p, c });
  }
  for (const c of childPrompts) {
    if (!usedChildSpans.has(c.spanId)) {
      orderedKeys.push({ key: `extra::${c.spanId}`, c });
    }
  }

  const hasParamOverrides = Boolean(diffResult.configDiff && diffResult.configDiff.length > 0);
  const paramSummary = (diffResult.configDiff ?? [])
    .map((d) => `${d.param}: ${d.from ?? "default"} → ${d.to ?? "stripped"}`)
    .join(", ");

  return orderedKeys.map(({ key, p, c }) => {
    const kind: PairedStep["kind"] =
      (c ?? p)?.kind === "human_input" ? "human_input" : (c ?? p)?.kind === "tool_call" ? "tool" : "llm";
    const parentResp = p ? parentRespByParent.get(p.spanId) : undefined;
    const childResp = c ? childRespByParent.get(c.spanId) : undefined;
    const promptChanged = Boolean(p && c && getText(p).trim() !== getText(c).trim());
    const responseChanged = Boolean(parentResp && childResp && getText(parentResp).trim() !== getText(childResp).trim());
    const isForkTarget = Boolean(forkSpanId && p?.spanId === forkSpanId);
    const isCache = c?.replaySource === "cache" || c?.decision === "cache_hit";
    const transientRetry = Boolean(c?.transientRetry || childResp?.transientRetry);

    let status: StepStatus = "unchanged";
    let why = "Matched parent run.";
    if (isCache) {
      status = "cache";
      why = "Replayed from parent cassette at $0.00 (dynamic timestamps/UUIDs masked).";
    } else if (isForkTarget) {
      status = "fork_target";
      const parts: string[] = [];
      if (promptChanged) parts.push("prompt edited");
      if (hasParamOverrides) parts.push(paramSummary);
      why = parts.length > 0 ? `Fork point — ${parts.join(" · ")}.` : "Fork point — forced live execution.";
    } else if (c?.replaySource === "live" || responseChanged || promptChanged) {
      status = "rippled_live";
      if (diffResult.appliedInferenceOverrides?.scope === "node_and_downstream" && hasParamOverrides) {
        why = `Re-executed live with downstream overrides (${paramSummary}).`;
      } else {
        why = "Re-executed live after fork (sticky live latch prevents stale parent cache hits).";
      }
    }

    if (transientRetry) {
      why += " Hit transient HTTP 429/502/503/529 retry.";
    }

    return {
      key,
      title: (c ?? p)?.title || (c ?? p)?.kind || "Step",
      kind,
      status,
      why,
      transientRetry,
      parentPrompt: p,
      childPrompt: c,
      parentResp,
      childResp,
      parentTokens: getUsageTotal(parentResp),
      childTokens: getUsageTotal(childResp),
      parentMs: (parentResp as any)?.durationMs ?? null,
      childMs: (childResp as any)?.durationMs ?? null,
      reasoningTokens: getReasoning(childResp),
      promptChanged,
      responseChanged
    };
  });
}

function statusMeta(status: StepStatus): { label: string; bg: string; color: string; border: string; dot: string } {
  switch (status) {
    case "cache":
      return {
        label: "CACHE · $0.00",
        bg: "rgba(34,197,94,0.12)",
        color: "#4ade80",
        border: "rgba(34,197,94,0.35)",
        dot: "#22c55e"
      };
    case "fork_target":
      return {
        label: "⑂ FORK TARGET",
        bg: "rgba(56,189,248,0.14)",
        color: "#7dd3fc",
        border: "rgba(56,189,248,0.45)",
        dot: "#38bdf8"
      };
    case "rippled_live":
      return {
        label: "LIVE · POST-FORK",
        bg: "rgba(129,140,248,0.14)",
        color: "#a5b4fc",
        border: "rgba(129,140,248,0.38)",
        dot: "#818cf8"
      };
    default:
      return {
        label: "UNCHANGED",
        bg: "rgba(148,163,184,0.1)",
        color: "#94a3b8",
        border: "rgba(148,163,184,0.25)",
        dot: "#64748b"
      };
  }
}

export function ForkCompareModal({
  parentTraceId,
  childTraceId,
  parentEvents,
  childEvents,
  diffResult,
  onFocusSpan,
  onClose
}: ForkCompareModalProps) {
  const [filter, setFilter] = useState<"all" | "changed">("all");
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const steps = useMemo(
    () => buildPairedSteps(parentEvents, childEvents, diffResult),
    [parentEvents, childEvents, diffResult]
  );

  // Auto-expand the fork target row so users instantly see what changed!
  useEffect(() => {
    const forkRow = steps.find((s) => s.status === "fork_target");
    if (forkRow) setExpandedKey(forkRow.key);
  }, [steps]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const counts = useMemo(() => {
    let cache = 0;
    let fork = 0;
    let live = 0;
    for (const s of steps) {
      if (s.status === "cache") cache++;
      else if (s.status === "fork_target") fork++;
      else if (s.status === "rippled_live") live++;
    }
    return { cache, fork, live };
  }, [steps]);

  const visibleSteps = filter === "changed" ? steps.filter((s) => s.status !== "cache" && s.status !== "unchanged") : steps;
  const tokDelta = diffResult.statsDelta?.totalTokensDelta ?? 0;
  const durDelta = diffResult.statsDelta?.durationDeltaMs ?? 0;
  const savingsPct = diffResult.statsDelta?.savingsPercentageB;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9500,
        background: "rgba(2, 6, 23, 0.78)",
        backdropFilter: "blur(5px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(1120px, 96vw)",
          maxHeight: "90vh",
          background: "#0f172a",
          border: "1px solid rgba(148,163,184,0.22)",
          borderRadius: 12,
          boxShadow: "0 28px 60px rgba(0,0,0,0.65)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: "#f1f5f9"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid rgba(148,163,184,0.16)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap"
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 700 }}>
              <span>⑂ Record vs. Fork Visual Comparison</span>
              <span style={{ fontSize: 11, fontWeight: 500, color: "#94a3b8", fontFamily: "var(--font-mono)" }}>
                {parentTraceId.slice(0, 12)} → {childTraceId.slice(0, 12)}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11 }}>
              <span style={{ padding: "2px 7px", borderRadius: 999, background: "rgba(34,197,94,0.12)", color: "#4ade80", border: "1px solid rgba(34,197,94,0.3)" }}>
                ⚡ {counts.cache} Cached ($0)
              </span>
              <span style={{ padding: "2px 7px", borderRadius: 999, background: "rgba(56,189,248,0.14)", color: "#7dd3fc", border: "1px solid rgba(56,189,248,0.35)" }}>
                ⑂ {counts.fork} Forked
              </span>
              <span style={{ padding: "2px 7px", borderRadius: 999, background: "rgba(129,140,248,0.14)", color: "#a5b4fc", border: "1px solid rgba(129,140,248,0.35)" }}>
                ↻ {counts.live} Post-Fork Live
              </span>
              {savingsPct != null && (
                <span style={{ color: "#4ade80", fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                  {savingsPct}% Saved by Cache
                </span>
              )}
              <span style={{ color: tokDelta < 0 ? "#4ade80" : tokDelta > 0 ? "#fca5a5" : "#94a3b8", fontFamily: "var(--font-mono)" }}>
                Δ {tokDelta > 0 ? `+${tokDelta}` : tokDelta} tok
              </span>
              <span style={{ color: durDelta < 0 ? "#4ade80" : "#94a3b8", fontFamily: "var(--font-mono)" }}>
                Δ {durDelta > 0 ? `+${(durDelta / 1000).toFixed(2)}s` : `${(durDelta / 1000).toFixed(2)}s`}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ display: "inline-flex", background: "#020617", border: "1px solid #334155", borderRadius: 6, padding: 2, fontSize: 11 }}>
              {(["all", "changed"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  style={{
                    padding: "3px 9px",
                    border: "none",
                    borderRadius: 4,
                    cursor: "pointer",
                    fontSize: 11,
                    background: filter === f ? "rgba(56,189,248,0.2)" : "transparent",
                    color: filter === f ? "#7dd3fc" : "#94a3b8"
                  }}
                >
                  {f === "all" ? `All Steps (${steps.length})` : `Live / Forked (${counts.fork + counts.live})`}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: "transparent",
                border: "1px solid #334155",
                color: "#cbd5e1",
                borderRadius: 6,
                padding: "4px 10px",
                cursor: "pointer",
                fontSize: 12
              }}
            >
              ✕ Close
            </button>
          </div>
        </div>

        {/* Config Diff Strip */}
        {(diffResult.configDiff?.length || diffResult.appliedInferenceOverrides) && (
          <div style={{ padding: "8px 18px", borderBottom: "1px solid rgba(148,163,184,0.12)" }}>
            <ConfigDiffStrip diffResult={diffResult} />
          </div>
        )}

        {/* Step-by-Step Visual Timeline */}
        <div style={{ padding: "14px 18px", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          {visibleSteps.map((step, i) => {
            const meta = statusMeta(step.status);
            const isOpen = expandedKey === step.key;
            const dTok =
              step.parentTokens != null && step.childTokens != null ? step.childTokens - step.parentTokens : null;

            return (
              <div
                key={step.key}
                style={{
                  borderRadius: 8,
                  border: `1px solid ${isOpen ? meta.border : "rgba(148,163,184,0.16)"}`,
                  background: isOpen ? "rgba(15,23,42,0.95)" : "rgba(30,41,59,0.45)",
                  overflow: "hidden"
                }}
              >
                {/* Row header */}
                <div
                  onClick={() => setExpandedKey(isOpen ? null : step.key)}
                  style={{
                    padding: "10px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    cursor: "pointer",
                    flexWrap: "wrap"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 240, flex: 1 }}>
                    <span
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: "50%",
                        background: meta.bg,
                        border: `1px solid ${meta.border}`,
                        color: meta.color,
                        fontSize: 10,
                        fontWeight: 700,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0
                      }}
                    >
                      {i + 1}
                    </span>
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span style={{ fontWeight: 600, fontSize: 12.5 }}>{step.title}</span>
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 700,
                            padding: "1px 6px",
                            borderRadius: 4,
                            background: meta.bg,
                            color: meta.color,
                            border: `1px solid ${meta.border}`,
                            fontFamily: "var(--font-mono)"
                          }}
                        >
                          {meta.label}
                        </span>
                        {step.transientRetry && (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: "1px 6px",
                              borderRadius: 4,
                              background: "rgba(245,158,11,0.18)",
                              color: "#fbbf24",
                              border: "1px solid rgba(245,158,11,0.4)",
                              fontFamily: "var(--font-mono)"
                            }}
                          >
                            RETRY 429/503
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11, color: "#94a3b8" }}>{step.why}</span>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11, fontFamily: "var(--font-mono)" }}>
                    {step.parentTokens != null || step.childTokens != null ? (
                      <span style={{ color: "#cbd5e1" }}>
                        {step.parentTokens ?? "—"} → {step.childTokens ?? "—"} tok
                        {dTok != null && dTok !== 0 && (
                          <span style={{ marginLeft: 4, color: dTok < 0 ? "#4ade80" : "#fca5a5" }}>
                            ({dTok > 0 ? `+${dTok}` : dTok})
                          </span>
                        )}
                      </span>
                    ) : null}
                    {step.reasoningTokens != null && (
                      <span style={{ color: "#c084fc" }}>🧠 {step.reasoningTokens}</span>
                    )}
                    {step.childPrompt && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onFocusSpan(step.childPrompt!.spanId);
                          onClose();
                        }}
                        style={{
                          fontSize: 10,
                          padding: "3px 7px",
                          borderRadius: 4,
                          border: "1px solid #334155",
                          background: "rgba(15,23,42,0.8)",
                          color: "#93c5fd",
                          cursor: "pointer",
                          fontFamily: "var(--font-sans)"
                        }}
                      >
                        Focus
                      </button>
                    )}
                    <span style={{ color: "#64748b", fontSize: 11 }}>{isOpen ? "▾" : "▸"}</span>
                  </div>
                </div>

                {/* Expanded Side-by-Side Diff */}
                {isOpen && (
                  <div
                    style={{
                      padding: "12px 14px",
                      borderTop: "1px solid rgba(148,163,184,0.12)",
                      background: "rgba(2,6,23,0.55)",
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: 12
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10, fontWeight: 700, color: "#94a3b8", textTransform: "uppercase", marginBottom: 6 }}>
                        Parent (Recorded)
                      </div>
                      <div style={{ fontSize: 10, color: "#64748b", marginBottom: 3 }}>Prompt / Input</div>
                      <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: "#0f172a", border: "1px solid #1e293b", fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 160, overflowY: "auto", color: "#cbd5e1" }}>
                        {getText(step.parentPrompt) || "—"}
                      </pre>
                      {step.parentResp && (
                        <>
                          <div style={{ fontSize: 10, color: "#64748b", margin: "8px 0 3px" }}>
                            Response {step.parentMs != null ? `· ${(step.parentMs / 1000).toFixed(2)}s` : ""}
                          </div>
                          <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: "#0f172a", border: "1px solid #1e293b", fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 200, overflowY: "auto", color: "#e2e8f0" }}>
                            {getText(step.parentResp) || "—"}
                          </pre>
                        </>
                      )}
                    </div>

                    <div>
                      <div style={{ fontSize: 10, fontWeight: 700, color: meta.color, textTransform: "uppercase", marginBottom: 6 }}>
                        Fork (Child Run) {step.promptChanged || step.responseChanged ? "· Changed" : "· Identical"}
                      </div>
                      <div style={{ fontSize: 10, color: "#64748b", marginBottom: 3 }}>Prompt / Input</div>
                      <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: "#0f172a", border: `1px solid ${step.promptChanged ? "rgba(56,189,248,0.45)" : "#1e293b"}`, fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 160, overflowY: "auto", color: step.promptChanged ? "#e0f2fe" : "#cbd5e1" }}>
                        {getText(step.childPrompt) || "—"}
                      </pre>
                      {step.childResp && (
                        <>
                          <div style={{ fontSize: 10, color: "#64748b", margin: "8px 0 3px" }}>
                            Response {step.childMs != null ? `· ${(step.childMs / 1000).toFixed(2)}s` : ""}
                          </div>
                          <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: "#0f172a", border: `1px solid ${step.responseChanged ? meta.border : "#1e293b"}`, fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 200, overflowY: "auto", color: "#f8fafc" }}>
                            {getText(step.childResp) || "—"}
                          </pre>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
