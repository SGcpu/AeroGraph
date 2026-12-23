import { useMemo, useState } from "react";
import { sortTraceEventsDeterministic, type TraceEvent } from "@aerograph/contracts";
import { fmtDuration, fmtDurationCompact, getSpanFinishReason, isTruncatedFinishReason } from "./utils";
import { EventKindIcon } from "./icons";

export interface WaterfallViewProps {
  events: TraceEvent[];
  selectedSpanId: string | null;
  onSelectSpan: (event: TraceEvent) => void;
}

interface WaterfallRow {
  event: TraceEvent;
  depth: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  barColor: string;
  isError: boolean;
  isForkSignal: boolean;
  kindLabel: string;
  isInstant: boolean;
}

const KIND_LABELS: Record<string, string> = {
  prompt: "Prompt",
  response: "Response",
  tool_call: "Tool Call",
  tool_result: "Tool Result",
  retriever: "Retriever",
  human_input: "Human Input",
  error: "Error",
  handoff: "Handoff",
  note: "Note",
  state_snapshot: "State",
  checkpoint: "Checkpoint"
};

export function WaterfallView({ events, selectedSpanId, onSelectSpan }: WaterfallViewProps) {
  const [kindFilter, setKindFilter] = useState<string>("all");

  const { rows, traceStartMs, totalSpanMs } = useMemo(() => {
    const visible = sortTraceEventsDeterministic(events).filter((e) => {
      const p = (e as any).payload;
      return !(e.kind === "note" && p?.event === "chain_end");
    });

    if (visible.length === 0) {
      return { rows: [] as WaterfallRow[], traceStartMs: 0, totalSpanMs: 1 };
    }

    const bySpanId = new Map<string, TraceEvent>();
    const childrenByParent = new Map<string, TraceEvent[]>();
    for (const ev of visible) {
      bySpanId.set(ev.spanId, ev);
      if (ev.parentSpanId) {
        const list = childrenByParent.get(ev.parentSpanId) ?? [];
        list.push(ev);
        childrenByParent.set(ev.parentSpanId, list);
      }
    }

    const getDepth = (ev: TraceEvent): number => {
      let depth = 0;
      let cur = ev.parentSpanId;
      const seen = new Set<string>([ev.spanId]);
      while (cur && bySpanId.has(cur) && !seen.has(cur) && depth < 5) {
        seen.add(cur);
        depth++;
        cur = bySpanId.get(cur)!.parentSpanId;
      }
      return depth;
    };

    const computed: WaterfallRow[] = visible.map((ev, idx) => {
      const ts = new Date(ev.occurredAt).getTime();
      const explicitDur = typeof (ev as any).durationMs === "number" ? Math.max(0, (ev as any).durationMs) : null;
      let startMs = ts;
      let endMs = ts;
      let isInstant = true;

      if (explicitDur != null && explicitDur > 0) {
        endMs = ts;
        startMs = ts - explicitDur;
        isInstant = false;
      } else if (ev.kind === "prompt") {
        const childResp = (childrenByParent.get(ev.spanId) ?? []).find((c) => c.kind === "response");
        if (childResp) {
          const respEnd = new Date(childResp.occurredAt).getTime();
          if (respEnd > ts) {
            startMs = ts;
            endMs = respEnd;
            isInstant = false;
          }
        }
      } else if (ev.kind === "tool_call") {
        const childRes = (childrenByParent.get(ev.spanId) ?? []).find((c) => c.kind === "tool_result");
        if (childRes) {
          const resEnd = new Date(childRes.occurredAt).getTime();
          if (resEnd > ts) {
            startMs = ts;
            endMs = resEnd;
            isInstant = false;
          }
        }
      } else if (ev.kind === "tool_result" && ev.parentSpanId && bySpanId.has(ev.parentSpanId)) {
        const pTs = new Date(bySpanId.get(ev.parentSpanId)!.occurredAt).getTime();
        if (ts > pTs) {
          startMs = pTs;
          endMs = ts;
          isInstant = false;
        }
      } else if (ev.kind === "human_input" && idx > 0) {
        const prevTs = new Date(visible[idx - 1].occurredAt).getTime();
        if (ts > prevTs) {
          startMs = prevTs;
          endMs = ts;
          isInstant = false;
        }
      } else if (ev.kind === "note" && ev.parentSpanId == null) {
        const allEnds = visible.map((x) => new Date(x.occurredAt).getTime());
        const maxEnd = Math.max(...allEnds);
        if (maxEnd > ts) {
          startMs = ts;
          endMs = maxEnd;
          isInstant = false;
        }
      }

      const isError = ev.status === "error" || ev.kind === "error";
      const isForkSignal = Boolean(
        ev.overridden || (ev as any).appliedInferenceOverrides || (ev as any).decision === "live_fork"
      );
      const barColor = isError
        ? "#EF4444"
        : ev.replaySource === "cache"
        ? "#10B981"
        : isForkSignal
        ? "#F59E0B"
        : ev.kind === "response" || ev.kind === "prompt"
        ? "#71717A"
        : "#52525B";

      return {
        event: ev,
        depth: getDepth(ev),
        startMs,
        endMs,
        durationMs: Math.max(0, endMs - startMs),
        barColor,
        isError,
        isForkSignal,
        kindLabel: KIND_LABELS[ev.kind] ?? ev.kind,
        isInstant
      };
    });

    computed.sort((a, b) => {
      if (a.startMs !== b.startMs) return a.startMs - b.startMs;
      const aSeq = a.event.runSeq ?? Number.MAX_SAFE_INTEGER;
      const bSeq = b.event.runSeq ?? Number.MAX_SAFE_INTEGER;
      if (aSeq !== bSeq) return aSeq - bSeq;
      if (a.depth !== b.depth) return a.depth - b.depth;
      return b.durationMs - a.durationMs;
    });

    const minStart = Math.min(...computed.map((r) => r.startMs));
    const maxEnd = Math.max(...computed.map((r) => r.endMs));
    return {
      rows: computed,
      traceStartMs: minStart,
      totalSpanMs: Math.max(1, maxEnd - minStart)
    };
  }, [events]);

  const filteredRows = useMemo(() => {
    if (kindFilter === "all") return rows;
    if (kindFilter === "llm") return rows.filter((r) => r.event.kind === "prompt" || r.event.kind === "response");
    if (kindFilter === "tool") return rows.filter((r) => r.event.kind === "tool_call" || r.event.kind === "tool_result");
    if (kindFilter === "retriever") return rows.filter((r) => r.event.kind === "retriever");
    if (kindFilter === "human") return rows.filter((r) => r.event.kind === "human_input");
    return rows;
  }, [rows, kindFilter]);

  if (rows.length === 0) {
    return (
      <div className="side-empty" style={{ height: "100%" }}>
        No spans available for waterfall timeline.
      </div>
    );
  }

  return (
    <div
      style={{
        height: "100%",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-canvas)",
        overflow: "hidden"
      }}
    >
      {/* Top toolbar */}
      <div
        style={{
          padding: "10px 18px",
          borderBottom: "1px solid var(--border-hairline)",
          background: "var(--bg-panel)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)" }}>
            Execution Waterfall
          </span>
          <span
            style={{
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              fontVariantNumeric: "tabular-nums",
              color: "var(--text-secondary)",
              background: "var(--bg-surface)",
              border: "1px solid var(--border-hairline)",
              borderRadius: 6,
              padding: "2px 8px"
            }}
          >
            {filteredRows.length} span{filteredRows.length !== 1 ? "s" : ""} · {fmtDuration(totalSpanMs)} total
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {[
            { id: "all", label: "All" },
            { id: "llm", label: "LLM" },
            { id: "tool", label: "Tools" },
            { id: "retriever", label: "Retrieval" },
            { id: "human", label: "Human Wait" }
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setKindFilter(f.id)}
              className={`quick-filter-pill ${kindFilter === f.id ? "active" : ""}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Ruler Header */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "280px 1fr 124px",
          alignItems: "center",
          padding: "6px 18px",
          borderBottom: "1px solid var(--border-hairline)",
          background: "var(--bg-panel)",
          fontSize: 10,
          fontFamily: "var(--font-mono)",
          fontVariantNumeric: "tabular-nums",
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.05em"
        }}
      >
        <span>Span</span>
        <div style={{ display: "flex", justifyContent: "space-between", paddingRight: 12 }}>
          <span>0 ms</span>
          <span>{fmtDurationCompact(totalSpanMs * 0.25)}</span>
          <span>{fmtDurationCompact(totalSpanMs * 0.5)}</span>
          <span>{fmtDurationCompact(totalSpanMs * 0.75)}</span>
          <span>{fmtDurationCompact(totalSpanMs)}</span>
        </div>
        <span style={{ textAlign: "right" }}>Duration</span>
      </div>

      {/* Rows */}
      <div style={{ flex: 1, overflowY: "auto", overflowX: "hidden" }}>
        {filteredRows.map((row) => {
          const ev = row.event;
          const isSelected = ev.spanId === selectedSpanId;
          const p = (ev as any).payload ?? {};
          const modelName = p?.model?.name;
          const tokens = p?.usage?.totalTokens;
          const finishReason = getSpanFinishReason(ev);
          const truncated = isTruncatedFinishReason(finishReason);
          const leftPct = Math.max(0, Math.min(100, ((row.startMs - traceStartMs) / totalSpanMs) * 100));
          const rawWidthPct = ((row.endMs - row.startMs) / totalSpanMs) * 100;
          const widthPct = Math.max(row.isInstant ? 0.8 : 1.2, Math.min(100 - leftPct, rawWidthPct));
          const startOffsetMs = row.startMs - traceStartMs;

          return (
            <div
              key={ev.spanId}
              onClick={() => onSelectSpan(ev)}
              title={`${ev.title || row.kindLabel} (+${fmtDuration(startOffsetMs)} → ${fmtDuration(row.durationMs)})${modelName ? ` · ${modelName}` : ""}${tokens != null ? ` · ${tokens} tok` : ""}`}
              style={{
                display: "grid",
                gridTemplateColumns: "280px 1fr 124px",
                alignItems: "center",
                padding: "7px 18px",
                borderBottom: "1px solid var(--border-hairline)",
                cursor: "pointer",
                background: isSelected ? "var(--bg-surface)" : "transparent",
                borderLeft: isSelected
                  ? "2px solid var(--signal-fork)"
                  : "2px solid transparent",
                transition: "background 0.12s ease"
              }}
            >
              {/* Left Span Name Column */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                  paddingLeft: row.depth * 14,
                  paddingRight: 10
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    flexShrink: 0,
                    color: row.isError ? "var(--signal-error)" : "var(--text-secondary)"
                  }}
                >
                  <EventKindIcon kind={ev.kind} size={12} color="currentColor" />
                </span>
                <div style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: isSelected ? 600 : 500,
                      color: "var(--text-primary)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis"
                    }}
                  >
                    {ev.title || p?.node || row.kindLabel}
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      fontFamily: "var(--font-mono)",
                      color: "var(--text-muted)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis"
                    }}
                  >
                    {row.kindLabel}
                    {modelName ? ` · ${modelName}` : ""}
                    {truncated ? ` · ${finishReason}` : ""}
                  </span>
                </div>
              </div>

              {/* Center Timeline Bar */}
              <div
                style={{
                  position: "relative",
                  height: 20,
                  marginRight: 12,
                  background: "var(--bg-surface)",
                  borderRadius: 4,
                  border: "1px solid var(--border-hairline)",
                  overflow: "hidden"
                }}
              >
                {[25, 50, 75].map((pct) => (
                  <div
                    key={pct}
                    style={{
                      position: "absolute",
                      left: `${pct}%`,
                      top: 0,
                      bottom: 0,
                      width: 1,
                      background: "var(--border-hairline)"
                    }}
                  />
                ))}

                <div
                  style={{
                    position: "absolute",
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    minWidth: 4,
                    top: 3,
                    bottom: 3,
                    borderRadius: 2,
                    background: isSelected ? "#F59E0B" : row.barColor,
                    opacity: row.isInstant ? 0.7 : 0.95,
                    display: "flex",
                    alignItems: "center",
                    paddingLeft: 5,
                    overflow: "hidden"
                  }}
                >
                  {widthPct > 14 && (
                    <span
                      style={{
                        fontSize: 9,
                        fontFamily: "var(--font-mono)",
                        fontVariantNumeric: "tabular-nums",
                        fontWeight: 600,
                        color: "#FAFAFA",
                        textShadow: "0 1px 2px rgba(0, 0, 0, 0.55)",
                        whiteSpace: "nowrap"
                      }}
                    >
                      {fmtDurationCompact(row.durationMs)}
                    </span>
                  )}
                </div>
              </div>

              {/* Right Metrics / Source */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  gap: 6,
                  fontFamily: "var(--font-mono)",
                  fontVariantNumeric: "tabular-nums",
                  fontSize: 10
                }}
              >
                {ev.replaySource && (
                  <span
                    style={{
                      fontSize: 9,
                      fontWeight: 600,
                      padding: "1px 5px",
                      borderRadius: 4,
                      background:
                        ev.replaySource === "cache"
                          ? "rgba(16,185,129,0.12)"
                          : "var(--bg-surface)",
                      color:
                        ev.replaySource === "cache"
                          ? "var(--signal-cached)"
                          : row.isForkSignal
                          ? "var(--signal-fork)"
                          : "var(--text-secondary)",
                      border: `1px solid ${
                        ev.replaySource === "cache"
                          ? "rgba(16,185,129,0.3)"
                          : row.isForkSignal
                          ? "rgba(245,158,11,0.35)"
                          : "var(--border-hairline)"
                      }`
                    }}
                  >
                    {ev.replaySource === "cache" ? "CACHE" : "LIVE"}
                  </span>
                )}
                <span style={{ color: "var(--text-secondary)", minWidth: 50, textAlign: "right" }}>
                  {row.isInstant ? "0 ms" : fmtDurationCompact(row.durationMs)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
