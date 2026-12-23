/**
 * TraceAnalyticsPanel.tsx — Industrial-Minimalist Trace Telemetry & Cost Analytics
 */

import { useMemo } from "react";
import type { TraceStats, TraceAnalysis, TraceEvent } from "@aerograph/contracts";
import { computeTimeBreakdown, extractSilentFailures, fmtDuration } from "./utils";
import { estimateTraceCosts, formatUsd, lookupModelRate } from "./pricing";

function fmt(n: number | null | undefined): string {
  if (n == null) return "—";
  return n.toLocaleString();
}

// ── Flat Metric Row ───────────────────────────────────────────────────────────
function MetricRow({
  label,
  value,
  sub,
  valueColor
}: {
  label: string;
  value: string;
  sub?: string;
  valueColor?: string;
}) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, padding: "2px 0" }}>
      <span style={{ fontSize: 11.5, color: "var(--text-secondary)", display: "flex", alignItems: "baseline", gap: 6, minWidth: 0 }}>
        <span>{label}</span>
        {sub && (
          <span style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
            ({sub})
          </span>
        )}
      </span>
      <span
        style={{
          fontSize: 12.5,
          fontWeight: 600,
          color: valueColor ?? "var(--text-primary)",
          fontFamily: "var(--font-mono)",
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap"
        }}
      >
        {value}
      </span>
    </div>
  );
}

// ── Stacked Horizontal Bar ────────────────────────────────────────────────────
interface BarSegment {
  key: string;
  label: string;
  value: number;
  displayValue: string;
  color: string;
}

function StackedCompositionBar({
  title,
  segments,
  emptyLabel
}: {
  title: string;
  segments: BarSegment[];
  emptyLabel: string;
}) {
  const positive = segments.filter((s) => s.value > 0);
  const total = positive.reduce((sum, s) => sum + s.value, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span
        style={{
          fontSize: 10,
          fontWeight: 600,
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.06em"
        }}
      >
        {title}
      </span>

      {total <= 0 ? (
        <div
          style={{
            height: 7,
            borderRadius: 999,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-hairline)"
          }}
          title={emptyLabel}
        />
      ) : (
        <div
          style={{
            display: "flex",
            height: 8,
            borderRadius: 999,
            overflow: "hidden",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-hairline)",
            gap: positive.length > 1 ? 1 : 0
          }}
        >
          {positive.map((seg) => {
            const pct = (seg.value / total) * 100;
            return (
              <div
                key={seg.key}
                title={`${seg.label}: ${seg.displayValue} (${pct.toFixed(1)}%)`}
                style={{
                  width: `${Math.max(pct, 2)}%`,
                  background: seg.color,
                  transition: "width 0.2s ease"
                }}
              />
            );
          })}
        </div>
      )}

      {positive.length > 0 ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 10px" }}>
          {positive.map((seg) => {
            const pct = Math.round((seg.value / total) * 100);
            return (
              <span
                key={seg.key}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 10,
                  color: "var(--text-secondary)",
                  fontFamily: "var(--font-mono)",
                  fontVariantNumeric: "tabular-nums"
                }}
              >
                <span style={{ width: 7, height: 7, borderRadius: 2, background: seg.color, flexShrink: 0 }} />
                <span>{seg.label}</span>
                <span style={{ color: "var(--text-muted)" }}>{pct}%</span>
              </span>
            );
          })}
        </div>
      ) : (
        <span style={{ fontSize: 10, color: "var(--text-muted)" }}>{emptyLabel}</span>
      )}
    </div>
  );
}

// ── Model breakdown table ─────────────────────────────────────────────────────
function ModelBreakdown({ entries, executionMode }: { entries: TraceStats["modelBreakdown"]; executionMode?: string }) {
  if (!entries || entries.length === 0) {
    return (
      <div style={{ fontSize: 11, color: "var(--text-muted)", padding: "2px 0" }}>
        No model data in this trace.
      </div>
    );
  }

  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
        <thead>
          <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
            {["Model", "Source", "Spans", "In", "Out", "Est. $"].map((h, idx) => (
              <th
                key={h}
                style={{
                  padding: "4px 4px 6px",
                  fontWeight: 600,
                  fontFamily: "var(--font-sans)",
                  fontSize: 9.5,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  borderBottom: "1px solid var(--border-hairline)",
                  textAlign: idx >= 2 ? "right" : "left"
                }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => {
            const isCached = e.cachedTokens != null && e.cachedTokens > 0 && (!e.liveTokens || e.liveTokens === 0);
            const isLive = e.liveTokens != null && e.liveTokens > 0 && (!e.cachedTokens || e.cachedTokens === 0);
            const isMixed = e.liveTokens != null && e.liveTokens > 0 && e.cachedTokens != null && e.cachedTokens > 0;
            const rate = lookupModelRate(e.modelName);
            let estUsd: number | null = null;
            if (rate) {
              const liveRatio =
                executionMode === "record"
                  ? 1
                  : (e.totalTokens ?? 0) > 0
                  ? (e.liveTokens ?? 0) / (e.totalTokens ?? 1)
                  : 0;
              estUsd =
                (((e.inputTokens ?? 0) * liveRatio) / 1_000_000) * rate.inputPer1M +
                (((e.outputTokens ?? 0) * liveRatio) / 1_000_000) * rate.outputPer1M;
            }

            return (
              <tr key={i} style={{ color: "var(--text-primary)", borderBottom: "1px solid var(--border-hairline)" }}>
                <td
                  style={{
                    padding: "5px 4px",
                    fontFamily: "var(--font-mono)",
                    color: "var(--text-primary)",
                    maxWidth: 112,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  }}
                  title={e.modelName}
                >
                  {e.modelName}
                </td>
                <td style={{ padding: "5px 4px" }}>
                  {isCached ? (
                    <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, background: "rgba(16, 185, 129, 0.12)", color: "var(--signal-cached)", fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                      Cached
                    </span>
                  ) : isLive ? (
                    <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, background: "var(--bg-surface)", border: "1px solid var(--border-hairline)", color: "var(--text-secondary)", fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                      Live
                    </span>
                  ) : isMixed ? (
                    <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, background: "rgba(245, 158, 11, 0.12)", color: "var(--signal-fork)", fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                      Mixed
                    </span>
                  ) : (
                    <span style={{ color: "var(--text-muted)", fontSize: 10 }}>—</span>
                  )}
                </td>
                <td style={{ padding: "5px 4px", fontFamily: "var(--font-mono)", textAlign: "right" }}>{e.spanCount}</td>
                <td style={{ padding: "5px 4px", fontFamily: "var(--font-mono)", textAlign: "right" }}>{fmt(e.inputTokens)}</td>
                <td style={{ padding: "5px 4px", fontFamily: "var(--font-mono)", textAlign: "right" }}>{fmt(e.outputTokens)}</td>
                <td style={{ padding: "5px 4px", fontFamily: "var(--font-mono)", fontWeight: 600, textAlign: "right" }}>{formatUsd(estUsd)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ── Main panel ────────────────────────────────────────────────────────────────
export function TraceAnalyticsPanel({
  stats,
  events,
  analysis,
  routingSummary,
  toolIntegrity,
  parentTraceId,
  onCompareWithParent,
  onSelectSpan,
  loading
}: {
  stats: TraceStats | null;
  events?: TraceEvent[];
  analysis?: TraceAnalysis | null;
  routingSummary?: TraceAnalysis["routingSummary"];
  toolIntegrity?: TraceAnalysis["toolIntegrity"];
  parentTraceId?: string | null;
  onCompareWithParent?: (parentId: string) => void;
  onSelectSpan?: (spanId: string) => void;
  loading?: boolean;
}) {
  const timeBreakdown = useMemo(() => computeTimeBreakdown(events ?? []), [events]);
  const costSummary = useMemo(() => estimateTraceCosts(stats, events), [stats, events]);
  const silentFailures = useMemo(
    () => extractSilentFailures(events ?? [], analysis ?? null),
    [events, analysis]
  );

  if (loading) {
    return (
      <div style={{ padding: "14px 16px", fontSize: 12, color: "var(--text-muted)" }}>
        Loading stats…
      </div>
    );
  }

  if (!stats) {
    return (
      <div style={{ padding: "14px 16px", fontSize: 12, color: "var(--text-muted)" }}>
        No stats available.
      </div>
    );
  }

  const wallClockMs = (stats.traceStartedAt && stats.traceEndedAt)
    ? Math.max(0, new Date(stats.traceEndedAt).getTime() - new Date(stats.traceStartedAt).getTime())
    : null;
  const wallClockDisplay = stats.rootSpanDurationMs != null
    ? fmtDuration(stats.rootSpanDurationMs)
    : (wallClockMs != null ? fmtDuration(wallClockMs) : "—");

  const mode = stats.executionMode ?? "record";
  const liveIn = mode === "record" ? (stats.totalInputTokens ?? 0) : (stats.liveInputTokens ?? 0);
  const kvCachedIn = Math.min(liveIn, stats.promptCacheHitTokens ?? 0);
  const uncachedLiveIn = Math.max(0, liveIn - kvCachedIn);
  const liveOut = mode === "record" ? (stats.totalOutputTokens ?? 0) : (stats.liveOutputTokens ?? 0);
  const reasoningTok = stats.totalReasoningTokens ?? 0;
  const visibleOut = Math.max(0, liveOut - Math.min(liveOut, reasoningTok));
  const replaySavedTok = mode === "record" ? 0 : (stats.cachedTotalTokens ?? 0);

  // Monochrome zinc + signal amber (live/forked) + signal emerald (cached/saved)
  const tokenSegments: BarSegment[] = [
    { key: "live_in", label: "Live In", value: uncachedLiveIn, displayValue: fmt(uncachedLiveIn), color: "#52525B" },
    { key: "kv_cache", label: "KV Cached", value: kvCachedIn, displayValue: fmt(kvCachedIn), color: "#10B981" },
    { key: "output", label: "Output", value: visibleOut, displayValue: fmt(visibleOut), color: "#A1A1AA" },
    { key: "reasoning", label: "Reasoning", value: reasoningTok, displayValue: fmt(reasoningTok), color: "#F59E0B" },
    { key: "replay_saved", label: "Replay Saved", value: replaySavedTok, displayValue: fmt(replaySavedTok), color: "#10B981" }
  ];

  const timeSegments: BarSegment[] = [
    { key: "llm", label: "LLM", value: timeBreakdown.llmMs, displayValue: fmtDuration(timeBreakdown.llmMs), color: "#A1A1AA" },
    { key: "tool", label: "Tool", value: timeBreakdown.toolMs, displayValue: fmtDuration(timeBreakdown.toolMs), color: "#F59E0B" },
    { key: "retrieval", label: "Retrieval", value: timeBreakdown.retrievalMs, displayValue: fmtDuration(timeBreakdown.retrievalMs), color: "#52525B" },
    { key: "human", label: "Human Wait", value: timeBreakdown.humanWaitMs, displayValue: fmtDuration(timeBreakdown.humanWaitMs), color: "#3F3F46" }
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {/* Silent Failure Callouts Banner */}
      {silentFailures.length > 0 && (
        <div className="detail-section">
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--signal-error)", display: "flex", alignItems: "center", gap: 6 }}>
            <span>⚠</span>
            <span>Silent Failure Callouts ({silentFailures.length})</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {silentFailures.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectSpan?.(c.spanId)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  width: "100%",
                  textAlign: "left",
                  padding: "5px 8px",
                  borderRadius: 5,
                  background: "var(--bg-surface)",
                  border: "1px solid rgba(239, 68, 68, 0.3)",
                  cursor: onSelectSpan ? "pointer" : "default",
                  color: "var(--text-primary)",
                  fontSize: 11
                }}
                title={`Jump to span ${c.spanId}`}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <span style={{
                    fontSize: 9,
                    fontWeight: 600,
                    fontFamily: "var(--font-mono)",
                    padding: "1px 5px",
                    borderRadius: 4,
                    flexShrink: 0,
                    background: "rgba(239,68,68,0.12)",
                    color: "var(--signal-error)"
                  }}>
                    {c.title}
                  </span>
                  <span style={{ color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {c.detail}
                  </span>
                </span>
                <span style={{ fontSize: 10, color: "var(--signal-fork)", flexShrink: 0, fontFamily: "var(--font-mono)" }}>
                  Inspect →
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Scenario Mode Strip */}
      {stats.executionMode && (
        <div className="detail-section" style={{ gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{
              fontSize: 11,
              fontWeight: 600,
              fontFamily: "var(--font-mono)",
              color: stats.executionMode === "replay"
                ? "var(--signal-cached)"
                : stats.executionMode === "fork"
                ? "var(--signal-fork)"
                : "var(--text-primary)"
            }}>
              {stats.executionMode === "replay"
                ? "▶ STRICT REPLAY"
                : stats.executionMode === "fork"
                ? "⑂ FORK & RESUME"
                : "● RECORD RUN"}
            </span>
            <span style={{ fontSize: 10.5, color: "var(--text-secondary)", fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
              {stats.executionMode === "replay"
                ? "100% Cached ($0.00)"
                : stats.executionMode === "fork"
                ? `${stats.savingsPercentage ?? 0}% Saved by Cache`
                : "Live Network"}
            </span>
          </div>

          {routingSummary && (routingSummary.cacheHits > 0 || routingSummary.liveCalls > 0) && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10.5, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", color: "var(--text-muted)" }}>
              <span>Proxy Routing</span>
              <div style={{ display: "flex", gap: 10 }}>
                <span style={{ color: "var(--signal-cached)" }}>✓ {routingSummary.cacheHits} Cache</span>
                {routingSummary.liveCalls > 0 && (
                  <span style={{ color: stats.executionMode === "fork" ? "var(--signal-fork)" : "var(--text-secondary)" }}>
                    {routingSummary.liveCalls} Live
                  </span>
                )}
                {routingSummary.unclassifiedWarnings > 0 && (
                  <span style={{ color: "var(--signal-fork)" }}>
                    ⚠ {routingSummary.unclassifiedWarnings} Unclassified
                  </span>
                )}
              </div>
            </div>
          )}

          {parentTraceId && onCompareWithParent && (stats.executionMode === "replay" || stats.executionMode === "fork") && (
            <button
              type="button"
              onClick={() => onCompareWithParent(parentTraceId)}
              className="btn"
              style={{ width: "100%", justifyContent: "center", fontSize: 11.5 }}
              title={`Compare against base trace ${parentTraceId}`}
            >
              ⚖ Compare with Base
            </button>
          )}
        </div>
      )}

      {/* Token Distribution & Estimated USD Cost */}
      <div className="detail-section">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="detail-section-label">Token Distribution &amp; Cost</span>
          {stats.savingsPercentage != null && stats.savingsPercentage > 0 && (
            <span style={{ fontSize: 10, color: "var(--signal-cached)", fontWeight: 600, fontFamily: "var(--font-mono)" }}>
              {stats.savingsPercentage}% Saved
            </span>
          )}
        </div>

        <StackedCompositionBar
          title="Token Distribution"
          segments={tokenSegments}
          emptyLabel="No token usage recorded"
        />

        <div style={{ display: "flex", flexDirection: "column", gap: 2, paddingTop: 2 }}>
          {stats.executionMode && stats.executionMode !== "record" && stats.cachedTotalTokens != null ? (
            <>
              <MetricRow label="Live Billed" value={fmt(stats.liveTotalTokens)} sub="actual spend" />
              <MetricRow label="Cached / Saved" value={fmt(stats.cachedTotalTokens)} sub="$0.00" valueColor="var(--signal-cached)" />
              <MetricRow label="Total Work" value={fmt(stats.totalTokens)} />
            </>
          ) : (
            <>
              <MetricRow label="Input Tokens" value={fmt(stats.totalInputTokens)} />
              <MetricRow label="Output Tokens" value={fmt(stats.totalOutputTokens)} />
              <MetricRow label="Total Tokens" value={fmt(stats.totalTokens)} />
            </>
          )}
          <MetricRow
            label="Est. Live Spend"
            value={formatUsd(costSummary.liveSpendUsd)}
            sub={costSummary.hasKnownPricing ? undefined : "custom model"}
          />
          <MetricRow
            label="Saved by Replay"
            value={formatUsd(costSummary.savedByReplayUsd)}
            valueColor={costSummary.savedByReplayUsd != null && costSummary.savedByReplayUsd > 0 ? "var(--signal-cached)" : undefined}
          />
          <MetricRow
            label="Prompt Cache Hit"
            value={stats.promptCacheHitRate != null ? `${stats.promptCacheHitRate}%` : "—"}
            sub={stats.promptCacheHitTokens != null ? `${fmt(stats.promptCacheHitTokens)} tok` : undefined}
          />
          <MetricRow label="Reasoning Tokens" value={fmt(stats.totalReasoningTokens)} />
        </div>
      </div>

      {/* Timing & Time-Spent Breakdown */}
      <div className="detail-section">
        <div className="detail-section-label">Timing &amp; Time-Spent Breakdown</div>
        <StackedCompositionBar
          title="Time-Spent Breakdown"
          segments={timeSegments}
          emptyLabel="No span duration breakdown available"
        />
        <div style={{ display: "flex", flexDirection: "column", gap: 2, paddingTop: 2 }}>
          <MetricRow label="Events" value={String(stats.eventCount)} />
          <MetricRow label="Actors" value={String(stats.actorCount)} />
          <MetricRow label="Span Duration" value={fmtDuration(stats.totalDurationMs)} sub="sum of spans" />
          <MetricRow label="Wall-Clock" value={wallClockDisplay} sub="real elapsed" />
        </div>
      </div>

      {/* Tool Schema Drift Notice (if any) */}
      {toolIntegrity?.schemaDriftWarnings && toolIntegrity.schemaDriftWarnings.length > 0 && (
        <div className="detail-section">
          <div style={{ fontSize: 11, color: "var(--signal-fork)", fontFamily: "var(--font-mono)" }}>
            ⚠ Tool-schema drift detected ({toolIntegrity.schemaDriftWarnings.length}): tools[] changed since recording
          </div>
        </div>
      )}

      {/* Per-model breakdown */}
      <div className="detail-section">
        <div className="detail-section-label">Model Breakdown</div>
        <ModelBreakdown entries={stats.modelBreakdown} executionMode={stats.executionMode} />
      </div>

      {/* Trace window */}
      {(stats.traceStartedAt || stats.traceEndedAt) && (
        <div className="detail-section" style={{ fontSize: 10.5, color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", gap: 2 }}>
          {stats.traceStartedAt && <MetricRow label="Started" value={new Date(stats.traceStartedAt).toLocaleTimeString()} />}
          {stats.traceEndedAt && <MetricRow label="Ended" value={new Date(stats.traceEndedAt).toLocaleTimeString()} />}
        </div>
      )}
    </div>
  );
}
