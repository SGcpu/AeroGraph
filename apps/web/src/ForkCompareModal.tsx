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

type StepStatus = "cache" | "fork_target" | "rippled_live" | "not_executed" | "unchanged";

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
    if (!c && p) {
      status = "not_executed";
      why = "Did not execute in forked trace (run stopped early or branched away).";
    } else if (isCache) {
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

function statusMeta(status: StepStatus): { label: string; bg: string; color: string; border: string } {
  switch (status) {
    case "cache":
      return {
        label: "CACHE · $0.00",
        bg: "rgba(16, 185, 129, 0.12)",
        color: "var(--signal-cached)",
        border: "rgba(16, 185, 129, 0.35)"
      };
    case "fork_target":
      return {
        label: "⑂ FORK TARGET",
        bg: "rgba(245, 158, 11, 0.12)",
        color: "var(--signal-fork)",
        border: "rgba(245, 158, 11, 0.45)"
      };
    case "rippled_live":
      return {
        label: "LIVE · POST-FORK",
        bg: "rgba(245, 158, 11, 0.08)",
        color: "var(--signal-fork)",
        border: "rgba(245, 158, 11, 0.3)"
      };
    case "not_executed":
      return {
        label: "NOT EXECUTED",
        bg: "rgba(239, 68, 68, 0.08)",
        color: "var(--signal-error)",
        border: "rgba(239, 68, 68, 0.28)"
      };
    default:
      return {
        label: "UNCHANGED",
        bg: "var(--bg-surface)",
        color: "var(--text-muted)",
        border: "var(--border-hairline)"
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

  const visibleSteps = filter === "changed" ? steps.filter((s) => s.status === "fork_target" || s.status === "rippled_live") : steps;
  const tokDelta = diffResult.statsDelta?.totalTokensDelta ?? 0;
  const durDelta = diffResult.statsDelta?.durationDeltaMs ?? 0;
  const savingsPct = diffResult.statsDelta?.savingsPercentageB;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9500,
        background: "rgba(0, 0, 0, 0.72)",
        backdropFilter: "blur(4px)",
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
          background: "var(--bg-panel)",
          border: "1px solid var(--border-strong)",
          borderRadius: 10,
          boxShadow: "var(--shadow-md)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: "var(--text-primary)",
          fontFamily: "var(--font-sans)"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-hairline)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap"
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600 }}>
              <span>⑂ Record vs. Fork Comparison</span>
              <span style={{ fontSize: 11, fontWeight: 500, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                {parentTraceId.slice(0, 12)} → {childTraceId.slice(0, 12)}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
              <span style={{ padding: "2px 7px", borderRadius: 4, background: "rgba(16,185,129,0.1)", color: "var(--signal-cached)", border: "1px solid rgba(16,185,129,0.3)" }}>
                ✓ {counts.cache} Cached ($0)
              </span>
              <span style={{ padding: "2px 7px", borderRadius: 4, background: "rgba(245,158,11,0.12)", color: "var(--signal-fork)", border: "1px solid rgba(245,158,11,0.35)" }}>
                ⑂ {counts.fork} Forked
              </span>
              <span style={{ padding: "2px 7px", borderRadius: 4, background: "var(--bg-surface)", color: "var(--text-secondary)", border: "1px solid var(--border-hairline)" }}>
                ↻ {counts.live} Post-Fork Live
              </span>
              {savingsPct != null && (
                <span style={{ color: "var(--signal-cached)", fontWeight: 600 }}>
                  {savingsPct}% Saved by Cache
                </span>
              )}
              <span style={{ color: tokDelta < 0 ? "var(--signal-cached)" : tokDelta > 0 ? "var(--signal-error)" : "var(--text-muted)" }}>
                Δ {tokDelta > 0 ? `+${tokDelta}` : tokDelta} tok
              </span>
              <span style={{ color: durDelta < 0 ? "var(--signal-cached)" : "var(--text-muted)" }}>
                Δ {durDelta > 0 ? `+${(durDelta / 1000).toFixed(2)}s` : `${(durDelta / 1000).toFixed(2)}s`}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div className="nav-segmented">
              {(["all", "changed"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`nav-tab ${filter === f ? "active" : ""}`}
                  style={{ fontSize: 11, padding: "3px 9px" }}
                >
                  {f === "all" ? `All Steps (${steps.length})` : `Live / Forked (${counts.fork + counts.live})`}
                </button>
              ))}
            </div>
            <button type="button" onClick={onClose} className="btn">
              ✕ Close
            </button>
          </div>
        </div>

        {/* Config Diff Strip */}
        {(diffResult.configDiff?.length || diffResult.appliedInferenceOverrides) && (
          <div style={{ padding: "8px 18px", borderBottom: "1px solid var(--border-hairline)" }}>
            <ConfigDiffStrip diffResult={diffResult} />
          </div>
        )}

        {/* Step-by-Step Timeline (scrollable flex child with minHeight: 0) */}
        <div
          style={{
            flex: "1 1 auto",
            minHeight: 0,
            padding: "14px 18px",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 10
          }}
        >
          {visibleSteps.map((step, i) => {
            const meta = statusMeta(step.status);
            const isOpen = expandedKey === step.key;
            const dTok =
              step.parentTokens != null && step.childTokens != null ? step.childTokens - step.parentTokens : null;

            return (
              <div
                key={step.key}
                style={{
                  flexShrink: 0,
                  borderRadius: 8,
                  border: `1px solid ${isOpen ? meta.border : "var(--border-hairline)"}`,
                  background: "var(--bg-surface)"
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
                        fontFamily: "var(--font-mono)",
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
                            fontWeight: 600,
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
                              fontWeight: 600,
                              padding: "1px 6px",
                              borderRadius: 4,
                              background: "rgba(239,68,68,0.1)",
                              color: "var(--signal-error)",
                              border: "1px solid rgba(239,68,68,0.35)",
                              fontFamily: "var(--font-mono)"
                            }}
                          >
                            RETRY 429/503
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>{step.why}</span>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
                    {step.parentTokens != null || step.childTokens != null ? (
                      <span style={{ color: "var(--text-secondary)" }}>
                        {step.parentTokens ?? "—"} → {step.childTokens ?? "—"} tok
                        {dTok != null && dTok !== 0 && (
                          <span style={{ marginLeft: 4, color: dTok < 0 ? "var(--signal-cached)" : "var(--signal-error)" }}>
                            ({dTok > 0 ? `+${dTok}` : dTok})
                          </span>
                        )}
                      </span>
                    ) : null}
                    {step.reasoningTokens != null && (
                      <span style={{ color: "var(--signal-fork)" }}>reasoning: {step.reasoningTokens}</span>
                    )}
                    {step.childPrompt && (
                      <button
                        type="button"
                        className="btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onFocusSpan(step.childPrompt!.spanId);
                          onClose();
                        }}
                        style={{ fontSize: 10, padding: "2px 7px" }}
                      >
                        Focus
                      </button>
                    )}
                    <span style={{ color: "var(--text-muted)", fontSize: 11 }}>{isOpen ? "▾" : "▸"}</span>
                  </div>
                </div>

                {/* Expanded Side-by-Side Diff (muted crimson deletions / emerald additions) */}
                {isOpen && (
                  <div
                    style={{
                      padding: "12px 14px",
                      borderTop: "1px solid var(--border-hairline)",
                      background: "var(--bg-panel)",
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: 12
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", marginBottom: 6 }}>
                        Parent (Recorded)
                      </div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)", marginBottom: 3 }}>Prompt / Input</div>
                      <pre
                        style={{
                          margin: 0,
                          padding: 8,
                          borderRadius: 6,
                          background: step.promptChanged ? "rgba(239, 68, 68, 0.06)" : "var(--bg-surface)",
                          border: `1px solid ${step.promptChanged ? "rgba(239, 68, 68, 0.25)" : "var(--border-hairline)"}`,
                          fontSize: 11,
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          maxHeight: 160,
                          overflowY: "auto",
                          color: "var(--text-secondary)"
                        }}
                      >
                        {getText(step.parentPrompt) || "—"}
                      </pre>
                      {step.parentResp && (
                        <>
                          <div style={{ fontSize: 10, color: "var(--text-muted)", margin: "8px 0 3px" }}>
                            Response {step.parentMs != null ? `· ${(step.parentMs / 1000).toFixed(2)}s` : ""}
                          </div>
                          <pre
                            style={{
                              margin: 0,
                              padding: 8,
                              borderRadius: 6,
                              background: step.responseChanged ? "rgba(239, 68, 68, 0.06)" : "var(--bg-surface)",
                              border: `1px solid ${step.responseChanged ? "rgba(239, 68, 68, 0.25)" : "var(--border-hairline)"}`,
                              fontSize: 11,
                              whiteSpace: "pre-wrap",
                              wordBreak: "break-word",
                              maxHeight: 200,
                              overflowY: "auto",
                              color: "var(--text-primary)"
                            }}
                          >
                            {getText(step.parentResp) || "—"}
                          </pre>
                        </>
                      )}
                    </div>

                    <div>
                      <div style={{ fontSize: 10, fontWeight: 600, color: meta.color, textTransform: "uppercase", marginBottom: 6 }}>
                        Fork (Child Run) {step.status === "not_executed" ? "· Not Executed" : step.promptChanged || step.responseChanged ? "· Changed" : "· Identical"}
                      </div>
                      <div style={{ fontSize: 10, color: "var(--text-muted)", marginBottom: 3 }}>Prompt / Input</div>
                      <pre
                        style={{
                          margin: 0,
                          padding: 8,
                          borderRadius: 6,
                          background: step.promptChanged ? "rgba(16, 185, 129, 0.07)" : "var(--bg-surface)",
                          border: `1px solid ${step.promptChanged ? "rgba(16, 185, 129, 0.3)" : "var(--border-hairline)"}`,
                          fontSize: 11,
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          maxHeight: 160,
                          overflowY: "auto",
                          color: step.childPrompt ? "var(--text-primary)" : "var(--text-muted)"
                        }}
                      >
                        {step.childPrompt ? (getText(step.childPrompt) || "—") : "— (did not run in forked trace)"}
                      </pre>
                      {step.childResp && (
                        <>
                          <div style={{ fontSize: 10, color: "var(--text-muted)", margin: "8px 0 3px" }}>
                            Response {step.childMs != null ? `· ${(step.childMs / 1000).toFixed(2)}s` : ""}
                          </div>
                          <pre
                            style={{
                              margin: 0,
                              padding: 8,
                              borderRadius: 6,
                              background: step.responseChanged ? "rgba(16, 185, 129, 0.07)" : "var(--bg-surface)",
                              border: `1px solid ${step.responseChanged ? "rgba(16, 185, 129, 0.3)" : "var(--border-hairline)"}`,
                              fontSize: 11,
                              whiteSpace: "pre-wrap",
                              wordBreak: "break-word",
                              maxHeight: 200,
                              overflowY: "auto",
                              color: "var(--text-primary)"
                            }}
                          >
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
