import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import ReactFlow, {
  Background,
  BackgroundVariant,
  Controls,
  useReactFlow,
  type NodeTypes,
  type Node,
  type Edge,
} from "reactflow";
import {
  sortTraceEventsDeterministic,
  type TraceEvent,
  type TraceLineageGraph,
  type TraceMeta,
  type TraceDiffResult,
  type TraceAnalysis,
} from "@aerograph/contracts";
import { createApi } from "./api";
import {
  buildGraph,
  computePlaybackState,
  applyDiffHighlighting,
  applyLoopHighlighting,
} from "./graph";
import {
  buildLineageBreadcrumb,
  getForkPointSpanId,
  listSiblingTraceIds,
} from "./lineage";
import { getDiffChangedSpanIds } from "./diff";
import { getLoopWarningSpanIds, getFirstLoopSpanId } from "./loops";
import { StateInspector } from "./StateInspector";
import { StreamingMetrics } from "./StreamingMetrics";
import { RetrieverInspector } from "./RetrieverInspector";
import { CheckpointView } from "./CheckpointView";
import { JsonView } from "./JsonView";
import { ConfigDiffStrip } from "./ConfigDiffStrip";
import { ForkCompareModal } from "./ForkCompareModal";
import { TraceAnalyticsPanel } from "./TraceAnalyticsPanel";
import { TraceNode } from "./TraceNode";
import { WaterfallView } from "./WaterfallView";
import { GlobalFilterBar } from "./GlobalFilterBar";
import { ProjectLineageView } from "./ProjectLineageView";
import { WorkflowTopologyView } from "./WorkflowTopologyView";
import { ReplayControlPanel } from "./ReplayControlPanel";
import { ForkResumeModal } from "./ForkResumeModal";
import { ProjectConfigModal } from "./ProjectConfigModal";
import {
  fmtDuration,
  fmtDurationCompact,
  fmtClockTime,
  getSpanFinishReason,
  isTruncatedFinishReason,
} from "./utils";
import { estimateQuickSavedUsd, formatUsd } from "./pricing";
import {
  SettingsIcon,
  SunIcon,
  MoonIcon,
  AlertTriangleIcon,
  CheckIcon,
  EventKindIcon
} from "./icons";
import type { TraceStats } from "@aerograph/contracts";

export function generateAlias(id: string, prefix = "ID") {
  if (!id) return `${prefix}-Unknown`;
  return `${prefix}-${id.replace(/[-_]/g, "").slice(-5).toUpperCase()}`;
}

// ─── Kind labels ───────────────────────────────────────────────────────────────
const KIND_META: Record<string, { label: string }> = {
  prompt: { label: "Prompt" },
  response: { label: "Response" },
  tool_call: { label: "Tool Call" },
  tool_result: { label: "Tool Result" },
  error: { label: "Error" },
  handoff: { label: "Handoff" },
  note: { label: "Note" },
  state_snapshot: { label: "State" },
  retriever: { label: "Retriever" },
  checkpoint: { label: "Checkpoint" },
  human_input: { label: "Human Input" },
};

const nodeTypes: NodeTypes = { afrNode: TraceNode };

// ─── Graph builder override (uses custom node type) ───────────────────────────
function buildPremiumGraph(
  events: TraceEvent[],
  selectedSpanId: string | null,
  diffSpanIds?: Set<string>,
  loopSpanIds?: Set<string>,
  orphanedSpanIds?: Set<string>,
  malformedSpanIds?: Set<string>,
): { nodes: Node[]; edges: Edge[] } {
  // Use the advanced dagre-based graph builder from graph.ts
  const base = buildGraph(events);

  // Map the base nodes (which already have correct dagre positions and filtering)
  let finalNodes: Node[] = base.nodes.map((node) => {
    // The base node data contains the event
    const event = node.data.event as TraceEvent;
    return {
      ...node,
      type: "afrNode",
      data: {
        event,
        selected: event.spanId === selectedSpanId,
        orphanedToolCall: orphanedSpanIds?.has(event.spanId) ?? false,
        malformedToolArgs: malformedSpanIds?.has(event.spanId) ?? false,
      },
    };
  });

  // Apply diff and loop highlighting (deterministic: based on set membership)
  if (diffSpanIds && diffSpanIds.size > 0) {
    finalNodes = applyDiffHighlighting(finalNodes, diffSpanIds);
  }
  if (loopSpanIds && loopSpanIds.size > 0) {
    finalNodes = applyLoopHighlighting(finalNodes, loopSpanIds);
  }

  // Preserve the edges exactly as returned by buildGraph to keep Dual-Edge layout styles
  const edges = base.edges;

  return { nodes: finalNodes, edges };
}

// ─── Main App ─────────────────────────────────────────────────────────────────
type Selected = { event: TraceEvent };

function FitViewOnUpdate({ traceId }: { traceId: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (traceId) {
      const timeoutId = setTimeout(() => {
        fitView({ padding: 0.15, maxZoom: 1 });
      }, 50);
      return () => clearTimeout(timeoutId);
    }
  }, [traceId, fitView]);
  return null;
}

function HumanReadableState({ data }: { data: any }) {
  if (!data || typeof data !== "object") return <JsonView data={data} />;
  
  const entries = Object.entries(data);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px", marginTop: "8px" }}>
      {entries.map(([key, val]) => {
        // Special case for LangGraph/LangChain messages
        if ((key === "messages" || key === "history") && Array.isArray(val)) {
          return (
            <div key={key}>
              <div style={{ fontWeight: 600, fontSize: "11px", color: "var(--text-muted)", marginBottom: "4px", textTransform: "uppercase" }}>{key}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {val.map((msg: any, i: number) => {
                  let role = "Unknown";
                  let content = "";
                  if (typeof msg === "object" && msg !== null) {
                    if (msg.type === "constructor" && msg.id && Array.isArray(msg.id)) {
                      role = msg.id[msg.id.length - 1].replace("Message", "");
                      content = typeof msg.kwargs?.content === "string" ? msg.kwargs.content : JSON.stringify(msg.kwargs?.content || msg.kwargs, null, 2);
                    } else if (msg.type === "human" || msg.type === "ai" || msg.type === "system" || msg.type === "tool") {
                      role = msg.type.charAt(0).toUpperCase() + msg.type.slice(1);
                      content = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content || msg, null, 2);
                    } else {
                      role = msg.role || msg.type || "Message";
                      content = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content || msg, null, 2);
                    }
                  } else {
                    content = String(msg);
                  }
                  
                  const isHuman = role.toLowerCase() === "human" || role.toLowerCase() === "user";
                  const isAI = role.toLowerCase() === "ai" || role.toLowerCase() === "assistant";
                  
                  return (
                    <div key={i} style={{
                      padding: "8px 10px",
                      borderRadius: "6px",
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-hairline)",
                      fontSize: "12px",
                      lineHeight: "1.5"
                    }}>
                      <div style={{ fontWeight: 600, marginBottom: "4px", fontSize: "10px", fontFamily: "var(--font-mono)", color: isAI ? "var(--signal-fork)" : isHuman ? "var(--text-primary)" : "var(--text-muted)", textTransform: "uppercase" }}>{role}</div>
                      <div style={{ whiteSpace: "pre-wrap", fontFamily: "var(--font-sans)", wordBreak: "break-word", color: "var(--text-primary)" }}>{content}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        }
        
        // Default rendering for other keys
        return (
          <div key={key}>
            <div style={{ fontWeight: 600, fontSize: "11px", color: "var(--text-muted)", marginBottom: "4px", textTransform: "uppercase" }}>{key}</div>
            <div style={{ 
              padding: "8px 12px", 
              background: "var(--bg-base)", 
              border: "1px solid var(--border-subtle)",
              borderRadius: "6px",
              fontSize: "11px",
              fontFamily: "var(--font-mono)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all"
            }}>
              {typeof val === "string" ? val : JSON.stringify(val, null, 2)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CollapsibleSection({ title, defaultOpen = true, children, titleColor = "var(--text-muted)" }: any) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  return (
    <div className="detail-section" style={{ padding: 0 }}>
      <div
        onClick={() => setIsOpen(!isOpen)}
        style={{ display: "flex", alignItems: "center", gap: "6px", padding: "10px 16px", cursor: "pointer", userSelect: "none" }}
      >
        <div style={{ fontSize: "9px", color: "var(--text-muted)", transition: "transform 0.15s", transform: isOpen ? "rotate(180deg)" : "rotate(0deg)" }}>▼</div>
        <div className="detail-section-label" style={{ margin: 0, color: titleColor }}>{title}</div>
      </div>
      {isOpen && (
        <div style={{ padding: "0 16px 14px 16px" }}>
          {children}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const api = useMemo(() => createApi(), []);

  const initialUrlParams = useMemo(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const rawView = (sp.get("view") || "").toLowerCase();
      const mappedView: "projects" | "trace" | "waterfall" | "topology" | "lineage" | null =
        rawView === "waterfall" || rawView === "topology" || rawView === "lineage" || rawView === "projects"
          ? rawView
          : rawView === "trace" || rawView === "graph"
            ? "trace"
            : null;
      return {
        traceId: sp.get("traceId") || sp.get("trace") || "",
        projectId: sp.get("projectId") || sp.get("project") || "",
        view: mappedView
      };
    } catch {
      return { traceId: "", projectId: "", view: null };
    }
  }, []);
  const urlViewAppliedRef = useRef(false);

  const [traces, setTraces] = useState<TraceMeta[]>([]);
  const [traceId, setTraceId] = useState<string>(() => initialUrlParams.traceId);
  const [activeMeta, setActiveMeta] = useState<TraceMeta | null>(null);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [lineage, setLineage] = useState<TraceLineageGraph | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [error, setError] = useState<string>("");
  const [liveUpdating, setLiveUpdating] = useState(true);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true);
  const [traceSearch, setTraceSearch] = useState("");
  const [traceFilter, setTraceFilter] = useState<"all" | "errors" | "loops" | "forks">("all");
  const [isDark, setIsDark] = useState(true); 
  const [rightTab, setRightTab] = useState<"inspector" | "analytics">("analytics");
  const [lineageOpen, setLineageOpen] = useState(false);
  const [loopWarningsOpen, setLoopWarningsOpen] = useState(true);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const headerMenuRef = useRef<HTMLDivElement | null>(null);
  const [filterProjectId, setFilterProjectId] = useState(
    () => initialUrlParams.projectId || localStorage.getItem("aero_filterProjectId") || ""
  );
  const [filterEnvironment, setFilterEnvironment] = useState("");
  const [stateViewMode, setStateViewMode] = useState<"human" | "raw">("human");

  useEffect(() => {
    if (!headerMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(e.target as globalThis.Node)) {
        setHeaderMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHeaderMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [headerMenuOpen]);

  useEffect(() => {
    if (filterProjectId) localStorage.setItem("aero_filterProjectId", filterProjectId);
    else localStorage.removeItem("aero_filterProjectId");
  }, [filterProjectId]);
  const [viewMode, setViewMode] = useState<"projects" | "trace" | "waterfall" | "topology" | "lineage">(() => {
    if (initialUrlParams.view) return initialUrlParams.view;
    if (initialUrlParams.traceId) return "trace";
    return "projects";
  });

  useEffect(() => {
    if (!urlViewAppliedRef.current && (initialUrlParams.view || initialUrlParams.traceId)) {
      urlViewAppliedRef.current = true;
      return;
    }
    if (filterProjectId) setViewMode("trace");
    else setViewMode("projects");
  }, [filterProjectId, initialUrlParams.view, initialUrlParams.traceId]);

  const uniqueProjects = useMemo(() => {
    const projs = new Set<string>();
    traces.forEach(t => { if (t.projectId) projs.add(t.projectId); });
    return Array.from(projs);
  }, [traces]);

  useEffect(() => {
    if (isDark) document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, [isDark]);

  const [playbackCursor, setPlaybackCursor] = useState<number>(-1);
  const [diffResult, setDiffResult] = useState<TraceDiffResult | null>(null);
  const [compareTargetId, setCompareTargetId] = useState<string>("");
  const [compareModalOpen, setCompareModalOpen] = useState<boolean>(false);
  const [comparePair, setComparePair] = useState<{
    parentTraceId: string;
    childTraceId: string;
    parentEvents: TraceEvent[];
    childEvents: TraceEvent[];
  } | null>(null);
  const [analysis, setAnalysis] = useState<TraceAnalysis | null>(null);
  const [traceStats, setTraceStats] = useState<TraceStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [forkInProgress, setForkInProgress] = useState(false);
  const [forkModalSpanId, setForkModalSpanId] = useState<string | null>(null);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);

  const diffSpanIds = useMemo(
    () => (diffResult ? getDiffChangedSpanIds(diffResult) : new Set<string>()),
    [diffResult],
  );
  const loopSpanIds = useMemo(
    () => (analysis ? getLoopWarningSpanIds(analysis) : new Set<string>()),
    [analysis],
  );

  const visibleEvents = useMemo(() => {
    if (playbackCursor === -1 || playbackCursor >= events.length) return events;
    return computePlaybackState(events, playbackCursor);
  }, [events, playbackCursor]);

  const orphanedSpanIds = useMemo(
    () => new Set((analysis?.toolIntegrity?.orphanedToolCalls ?? []).map((o) => o.spanId)),
    [analysis?.toolIntegrity?.orphanedToolCalls],
  );
  const malformedSpanIds = useMemo(
    () => new Set((analysis?.toolIntegrity?.malformedToolArgs ?? []).map((m) => m.spanId)),
    [analysis?.toolIntegrity?.malformedToolArgs],
  );

  const graph = useMemo(
    () =>
      buildPremiumGraph(
        visibleEvents,
        selected?.event.spanId ?? null,
        diffSpanIds,
        loopSpanIds,
        orphanedSpanIds,
        malformedSpanIds,
      ),
    [visibleEvents, selected, diffSpanIds, loopSpanIds, orphanedSpanIds, malformedSpanIds],
  );

  const refreshTraces = useCallback(async () => {
    try {
      setError("");
      const res = await api.listTraces({
        projectId: filterProjectId || undefined,
        environment: filterEnvironment || undefined
      });
      setTraces(res.traces);
      if (!traceId && res.traces[0]) {
        setTraceId(res.traces[0].traceId);
      }
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }, [api, traceId, filterProjectId, filterEnvironment]);

  const loadTrace = useCallback(
    async (id: string, isBackgroundRefresh = false) => {
      if (!id) return;
      try {
        if (!isBackgroundRefresh) {
          setError("");
          setDiffResult(null);
          setCompareTargetId("");
          setCompareModalOpen(false);
          setComparePair(null);
          setTraceStats(null);
          setStatsLoading(true);
        }
        
        const [trace, lineageGraph, analysisResult] = await Promise.all([
          api.getTrace(id),
          api.getLineage(id).catch(() => null),
          api.getAnalysis(id).catch(() => null),
        ]);
        
        setActiveMeta(trace.meta);
        setLineage(lineageGraph);
        setEvents(trace.events);
        setAnalysis(analysisResult);
        setPlaybackCursor((prev) => {
          if (prev === -1) return -1;
          const maxIndex = trace.events.length - 1;
          if (maxIndex < 0) return -1;
          return Math.min(prev, maxIndex);
        });

        if (!isBackgroundRefresh) {
          setStatsLoading(true);
        }
        
        api.getStats(id)
          .then(setTraceStats)
          .catch(() => { if (!isBackgroundRefresh) setTraceStats(null); })
          .finally(() => { if (!isBackgroundRefresh) setStatsLoading(false); });
      } catch (e: any) {
        setError(e?.message ?? String(e));
      }
    },
    [api],
  );

  useEffect(() => {
    refreshTraces();
  }, [refreshTraces]);
  useEffect(() => {
    loadTrace(traceId);
    setSelected(null);
    setRightTab("analytics");
  }, [traceId]);

  const selectSpan = useCallback((event: TraceEvent) => {
    setSelected({ event });
    setRightTab("inspector");
    setRightSidebarOpen(true);
  }, []);

  // Polling
  useEffect(() => {
    if (!liveUpdating) return;
    const id = setInterval(() => {
      refreshTraces();
      // Pass `true` so the function knows it's a stealth background update
      if (traceId) loadTrace(traceId, true);
    }, 2000);
    return () => clearInterval(id);
  }, [liveUpdating, traceId, refreshTraces, loadTrace]);

  const currentStep =
    playbackCursor === -1 ? events.length : playbackCursor + 1;
  const totalSteps = events.length;

  const forkPointSpanId = useMemo(() => {
    if (activeMeta?.derivedFrom?.forkedFromSpanId)
      return activeMeta.derivedFrom.forkedFromSpanId;
    if (lineage && traceId) return getForkPointSpanId(lineage, traceId);
    return null;
  }, [activeMeta, lineage, traceId]);

  const jumpToForkPoint = useCallback(() => {
    if (!forkPointSpanId) return;
    const sorted = sortTraceEventsDeterministic(events);
    const idx = sorted.findIndex((e) => e.spanId === forkPointSpanId);
    if (idx >= 0) setPlaybackCursor(idx);
  }, [events, forkPointSpanId]);

  const loadDiff = useCallback(
    async (compareId: string, openModal = false) => {
      if (!traceId || !compareId) return;
      try {
        setError("");
        const currentParentId =
          activeMeta?.derivedFrom?.baseTraceId ?? activeMeta?.replayRun?.sourceTraceId ?? null;
        const compareIsParent = currentParentId === compareId;
        const aId = compareIsParent ? compareId : traceId;
        const bId = compareIsParent ? traceId : compareId;

        const [result, otherTrace] = await Promise.all([
          api.getDiff(aId, bId),
          api.getTrace(compareId).catch(() => null),
        ]);
        setDiffResult(result);
        setComparePair({
          parentTraceId: aId,
          childTraceId: bId,
          parentEvents: compareIsParent ? (otherTrace?.events ?? []) : events,
          childEvents: compareIsParent ? events : (otherTrace?.events ?? []),
        });
        if (openModal) setCompareModalOpen(true);
      } catch (e: any) {
        setError(e?.message ?? String(e));
      }
    },
    [api, traceId, activeMeta, events],
  );

  const jumpToFirstLoop = useCallback(() => {
    if (!analysis) return;
    const firstSpanId = getFirstLoopSpanId(analysis);
    if (!firstSpanId) return;
    const sorted = sortTraceEventsDeterministic(events);
    const idx = sorted.findIndex((e) => e.spanId === firstSpanId);
    if (idx >= 0) setPlaybackCursor(idx);
  }, [analysis, events]);

  // ── Fork from a specific span ─────────────────────────────────────────────
  const doForkFromSpan = useCallback((spanId: string) => {
    setForkModalSpanId(spanId);
  }, []);

  const handleForkCompleted = useCallback(
    async (childId: string, parentId: string) => {
      await refreshTraces();
      setTraceId(childId);
      try {
        const [diff, parentTrace, childTrace] = await Promise.all([
          api.getDiff(parentId, childId),
          api.getTrace(parentId).catch(() => null),
          api.getTrace(childId).catch(() => null),
        ]);
        setDiffResult(diff);
        setCompareTargetId(parentId);
        setComparePair({
          parentTraceId: parentId,
          childTraceId: childId,
          parentEvents: parentTrace?.events ?? [],
          childEvents: childTrace?.events ?? [],
        });
      } catch (e) {
        // non-blocking
      }
    },
    [refreshTraces, api],
  );

  // ── Sidebar detail renderer ────────────────────────────────────────────────
  const renderDetail = () => {
    if (!selected) {
      return (
        <div className="side-empty">
          <span className="side-empty-icon"></span>
          <div>
            Click a node in the graph
            <br />
            to inspect its payload
          </div>
        </div>
      );
    }
    const e = selected.event;
    const p = (e as any).payload ?? {};

    // For LangGraph Nodes, find the associated chain_end event to show state_update
    let stateUpdate = p.state_update;
    let endPayload: any = null;
    if (e.kind === "note" && p?.kind === "langgraph_node" && !stateUpdate) {
      const endEvent = events.find((ev: any) => ev.parentSpanId === e.spanId && ev.payload?.event === "chain_end");
      if (endEvent) {
         endPayload = (endEvent as any).payload;
         stateUpdate = endPayload?.state_update;
      }
    }

    return (
      <>
        {/* Meta strip */}
        <div className="trace-meta-strip">
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span className={`kind-badge kind-${e.kind}`} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <EventKindIcon kind={e.kind} size={12} />
                <span>{KIND_META[e.kind]?.label ?? e.kind}</span>
              </span>
              <span className={`status-badge status-${e.status}`}>
                {e.status}
              </span>
            </div>
            <div className="trace-meta-id">{generateAlias(e.spanId, "Span")}</div>
          </div>

          {e.title && (
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", fontFamily: "var(--font-sans)" }}>
              {e.title}
            </div>
          )}

          {/* Prominent pinned Fork CTA at top of Inspector */}
          <button
            className="btn btn-fork"
            disabled={forkInProgress}
            onClick={() => doForkFromSpan(e.spanId)}
            title={`Fork trace from span ${e.spanId}`}
          >
            {forkInProgress ? "Forking…" : e.kind === "prompt" ? "⑂ Fork & Override Prompt" : "⑂ Fork from This Span"}
          </button>
        </div>

        <div className="detail-body">
          {/* Trace Timing & Tokens (complete span breakdown) */}
          {(() => {
            const finishReason = getSpanFinishReason(e);
            const truncated = isTruncatedFinishReason(finishReason);
            const inTok = p?.usage?.inputTokens;
            const outTok = p?.usage?.outputTokens;
            const totTok = p?.usage?.totalTokens;
            const cachedTok = p?.usage?.cachedInputTokens ?? p?.usage?.cachedTokens;
            const reasTok = p?.usage?.reasoningTokens;
            const durMs = (e as any).durationMs;
            const hasAny =
              p?.model?.name ||
              durMs != null ||
              inTok != null ||
              outTok != null ||
              totTok != null ||
              cachedTok != null ||
              reasTok != null ||
              finishReason != null;

            if (!hasAny) return null;

            return (
              <CollapsibleSection title="Trace Timing & Tokens">
                <div className="kv-grid">
                  <div className="kv-row">
                    <span className="kv-key">model</span>
                    <span className="kv-val" style={{ fontFamily: "var(--font-mono)", color: p?.model?.name ? "var(--accent-blue)" : "var(--text-muted)" }}>
                      {p?.model?.name ? `${p.model.name}${p.model.provider ? ` · ${p.model.provider}` : ""}` : "—"}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">duration</span>
                    <span className="kv-val">{fmtDuration(durMs)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">in / out</span>
                    <span className="kv-val">
                      {inTok != null ? inTok.toLocaleString() : "—"} / {outTok != null ? outTok.toLocaleString() : "—"}
                      {totTok != null ? ` (${totTok.toLocaleString()} total)` : ""}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">cached</span>
                    <span className="kv-val" style={{ color: cachedTok != null && cachedTok > 0 ? "var(--signal-cached)" : "var(--text-muted)" }}>
                      {cachedTok != null ? `${Number(cachedTok).toLocaleString()} tok` : "—"}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">reasoning</span>
                    <span className="kv-val" style={{ color: reasTok != null && reasTok > 0 ? "var(--signal-fork)" : "var(--text-muted)" }}>
                      {reasTok != null ? `${Number(reasTok).toLocaleString()} tok` : "—"}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">finish reason</span>
                    <span className="kv-val" style={{ color: truncated ? "var(--amber)" : finishReason ? "var(--text-primary)" : "var(--text-muted)", fontWeight: truncated ? 700 : 400 }}>
                      {finishReason ?? "—"}
                    </span>
                  </div>
                </div>
              </CollapsibleSection>
            );
          })()}

          {/* Metadata */}
          <CollapsibleSection title="Span Info">
            <div className="kv-grid">
              {[
                ["project", (e as any).projectId || "—"],
                ["env", (e as any).environment || "—"],
                [
                  "actor",
                  `${(e as any).actor?.kind} · ${(e as any).actor?.name ?? (e as any).actor?.id}`,
                ],
                [
                  "time",
                  new Date(e.occurredAt).toLocaleTimeString([], {
                    hour12: false,
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    fractionalSecondDigits: 3,
                  }),
                ],
              ].map(([k, v]) => (
                <div className="kv-row" key={k}>
                  <span className="kv-key">{k}</span>
                  <span className="kv-val">{v}</span>
                </div>
              ))}
            </div>
            <details style={{ marginTop: 12, cursor: "pointer" }}>
              <summary style={{ fontSize: 11, color: "var(--text-muted)" }}>Advanced Details (Raw IDs)</summary>
              <div className="kv-grid" style={{ marginTop: 8, padding: "8px", background: "var(--bg-base)", border: "1px solid var(--border-subtle)", borderRadius: 4 }}>
                <div className="kv-row"><span className="kv-key">trace id</span><span className="kv-val">{e.traceId}</span></div>
                <div className="kv-row"><span className="kv-key">span id</span><span className="kv-val">{e.spanId}</span></div>
                <div className="kv-row"><span className="kv-key">parent id</span><span className="kv-val">{e.parentSpanId ?? "— root"}</span></div>
              </div>
            </details>
          </CollapsibleSection>

          {/* Text content if present */}
          {p.text && (
            <CollapsibleSection title="Content">
              <div className="kv-val-text">{p.text}</div>
            </CollapsibleSection>
          )}
          {p.message && (
            <CollapsibleSection title="Message" titleColor="var(--red)">
              <div className="kv-val-text" style={{ color: "var(--red)" }}>
                {p.message}
              </div>
            </CollapsibleSection>
          )}

          {/* Per-span Tool-Call Integrity Warning */}
          {(() => {
            const orphan = analysis?.toolIntegrity?.orphanedToolCalls.find((o) => o.spanId === e.spanId);
            const badArg = analysis?.toolIntegrity?.malformedToolArgs.find((m) => m.spanId === e.spanId);
            if (!orphan && !badArg) return null;
            return (
              <div className="detail-section" style={{ borderLeft: "2px solid var(--signal-error)" }}>
                <div style={{ fontWeight: 600, fontSize: 11, color: "var(--signal-error)" }}>⚠ Tool-Call Integrity Warning</div>
                {orphan && (
                  <div style={{ color: "var(--signal-error)", fontFamily: "var(--font-mono)", fontSize: 10.5 }}>
                    Orphaned tool call: <strong>{orphan.toolName || orphan.toolCallId}</strong> has no matching tool_result.
                  </div>
                )}
                {badArg && (
                  <div style={{ color: "var(--signal-error)", fontFamily: "var(--font-mono)", fontSize: 10.5 }}>
                    {badArg.error}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Replay Metadata */}
          {(e.replaySource || e.requestKey || e.replayLatencyMs != null || e.tokensSaved != null || e.streamingPreserved !== undefined || e.decision || e.runSeq != null || e.transientRetry || e.toolSchemaDrift || (e.kind === "response" && p?.usage && (p.usage.cachedInputTokens != null || p.usage.cachedTokens != null || p.usage.reasoningTokens != null))) && (
            <CollapsibleSection title="Replay Metadata" titleColor={e.replaySource === "cache" ? "var(--signal-cached)" : "var(--text-muted)"}>
              <div className="kv-grid">
                {e.runSeq != null && (
                  <div className="kv-row">
                    <span className="kv-key">run seq</span>
                    <span className="kv-val">#{e.runSeq}</span>
                  </div>
                )}
                {e.transientRetry && (
                  <div className="kv-row">
                    <span className="kv-key">transient retry</span>
                    <span className="kv-val" style={{ color: "var(--signal-fork)", fontWeight: 600, fontSize: 11 }}>
                      Yes (429 / 502 / 503 / 529)
                    </span>
                  </div>
                )}
                {e.toolSchemaDrift && (
                  <div className="kv-row">
                    <span className="kv-key">schema drift</span>
                    <span className="kv-val" style={{ color: "var(--signal-fork)", fontSize: 10.5 }}>
                      {String(e.recordedToolsHash || "").slice(0, 8)} → {String(e.currentToolsHash || "").slice(0, 8)}
                    </span>
                  </div>
                )}
                {e.kind === "response" && p?.usage && (p.usage.cachedInputTokens != null || p.usage.cachedTokens != null) && (
                  <div className="kv-row">
                    <span className="kv-key">prompt cache</span>
                    <span className="kv-val" style={{ color: "var(--signal-cached)" }}>
                      {Number(p.usage.cachedInputTokens ?? p.usage.cachedTokens).toLocaleString()} cached input
                    </span>
                  </div>
                )}
                {e.kind === "response" && p?.usage && p.usage.reasoningTokens != null && (
                  <div className="kv-row">
                    <span className="kv-key">reasoning</span>
                    <span className="kv-val" style={{ color: "var(--signal-fork)" }}>
                      {Number(p.usage.reasoningTokens).toLocaleString()} tokens
                    </span>
                  </div>
                )}
                {e.replaySource && (
                  <div className="kv-row">
                    <span className="kv-key">replay source</span>
                    <span className="kv-val">
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "1px 6px",
                          borderRadius: "4px",
                          fontSize: "10.5px",
                          fontWeight: 600,
                          background: e.replaySource === "cache" ? "rgba(16,185,129,0.12)" : "var(--bg-surface)",
                          color: e.replaySource === "cache" ? "var(--signal-cached)" : "var(--text-primary)",
                          border: `1px solid ${e.replaySource === "cache" ? "rgba(16,185,129,0.3)" : "var(--border-hairline)"}`
                        }}
                      >
                        {e.replaySource === "cache" ? "✓ CACHE" : "● LIVE"}
                      </span>
                    </span>
                  </div>
                )}
                {(e as any).decision && (
                  <div className="kv-row">
                    <span className="kv-key">decision</span>
                    <span className="kv-val">
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          padding: "1px 6px",
                          borderRadius: "4px",
                          fontSize: "10px",
                          fontWeight: 600,
                          textTransform: "uppercase",
                          background:
                            (e as any).decision === "cache_hit"
                              ? "rgba(16,185,129,0.12)"
                              : (e as any).decision === "must_execute"
                                ? "rgba(239,68,68,0.12)"
                                : "rgba(245,158,11,0.12)",
                          color:
                            (e as any).decision === "cache_hit"
                              ? "var(--signal-cached)"
                              : (e as any).decision === "must_execute"
                                ? "var(--signal-error)"
                                : "var(--signal-fork)",
                        }}
                      >
                        {(e as any).decision.replace(/_/g, " ")}
                      </span>
                    </span>
                  </div>
                )}
                {(e as any).matchedPattern ? (
                  <div className="kv-row">
                    <span className="kv-key">rule match</span>
                    <span className="kv-val" style={{ fontSize: "10.5px" }}>
                      {(e as any).matchedPattern}
                    </span>
                  </div>
                ) : (e as any).decision === "must_execute" ? (
                  <div className="kv-row">
                    <span className="kv-key">rule match</span>
                    <span className="kv-val" style={{ color: "var(--signal-fork)", fontSize: "10.5px", display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <AlertTriangleIcon size={12} color="var(--signal-fork)" />
                      <span>No match (defaulted to must_execute)</span>
                    </span>
                  </div>
                ) : null}
                {(e as any).effectiveClass && (
                  <div className="kv-row">
                    <span className="kv-key">safety class</span>
                    <span className="kv-val" style={{ fontSize: "10.5px" }}>
                      {(e as any).effectiveClass}
                    </span>
                  </div>
                )}
                {e.requestKey && (
                  <div className="kv-row">
                    <span className="kv-key">request key</span>
                    <span className="kv-val" style={{ fontSize: "10.5px" }} title={e.requestKey}>
                      {e.requestKey.slice(0, 16)}…
                    </span>
                  </div>
                )}
                {e.replayLatencyMs != null && (
                  <div className="kv-row">
                    <span className="kv-key">replay latency</span>
                    <span className="kv-val">{fmtDuration(e.replayLatencyMs)}</span>
                  </div>
                )}
                {e.tokensSaved != null && (
                  <div className="kv-row">
                    <span className="kv-key">tokens saved</span>
                    <span className="kv-val" style={{ color: "var(--signal-cached)", fontWeight: 600 }}>
                      {e.tokensSaved.toLocaleString()}
                    </span>
                  </div>
                )}
                {e.streamingPreserved !== undefined && (
                  <div className="kv-row">
                    <span className="kv-key">streaming</span>
                    <span className="kv-val">
                      {e.streamingPreserved ? (
                        <span style={{ color: "var(--signal-cached)", fontSize: "11px", display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <CheckIcon size={12} color="var(--signal-cached)" />
                          <span>Chunks Preserved</span>
                        </span>
                      ) : (
                        <span
                          style={{
                            fontSize: 9.5,
                            padding: "1px 6px",
                            borderRadius: 4,
                            fontWeight: 600,
                            background: "rgba(245,158,11,0.12)",
                            color: "var(--signal-fork)",
                            border: "1px solid rgba(245,158,11,0.3)",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4
                          }}
                          title="SSE/chunked response was flattened into a single body during replay"
                        >
                          <AlertTriangleIcon size={11} color="var(--signal-fork)" />
                          <span>Flattened</span>
                        </span>
                      )}
                    </span>
                  </div>
                )}
                {e.overridden && (
                  <div className="kv-row">
                    <span className="kv-key">overridden</span>
                    <span className="kv-val" style={{ color: "var(--signal-fork)" }}>true</span>
                  </div>
                )}
              </div>
            </CollapsibleSection>
          )}

          {e.kind === "state_snapshot" ? (
            <StateInspector event={e} />
          ) : e.kind === "retriever" ? (
            <RetrieverInspector event={e} />
          ) : e.kind === "checkpoint" ? (
            <CheckpointView event={e} />
          ) : e.kind === "note" && p?.kind === "langgraph_node" ? (
            <>
              <div className="detail-section">
                <div className="detail-section-label">
                  ◈ LangGraph Node {p.event === "chain_end" ? "(End)" : ""}
                </div>
                <div className="kv-grid">
                  <div className="kv-row">
                    <span className="kv-key">node</span>
                    <span className="kv-val" style={{ fontWeight: 600 }}>
                      {p.node}
                    </span>
                  </div>
                  {p.step != null && (
                    <div className="kv-row">
                      <span className="kv-key">step</span>
                      <span className="kv-val">{p.step}</span>
                    </div>
                  )}
                  {Array.isArray(p.triggers) && p.triggers.length > 0 && (
                    <div className="kv-row">
                      <span className="kv-key">triggered by</span>
                      <span className="kv-val" style={{ fontSize: 11 }}>
                        {(p.triggers as string[]).join(" → ")}
                      </span>
                    </div>
                  )}
                  {Array.isArray(p.path) && p.path.length > 0 && (
                    <div className="kv-row">
                      <span className="kv-key">path</span>
                      <span className="kv-val" style={{ fontSize: 10.5 }}>
                        {(p.path as string[]).join(" / ")}
                      </span>
                    </div>
                  )}
                  {p.checkpointNs && (
                    <div className="kv-row">
                      <span className="kv-key">checkpoint ns</span>
                      <span className="kv-val" style={{ fontSize: 10.5 }}>{p.checkpointNs}</span>
                    </div>
                  )}
                </div>
              </div>
              
              {(p.state_before || stateUpdate) && (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 16px 4px 16px" }}>
                  <div className="detail-section-label" style={{ margin: 0 }}>State Views</div>
                  <div className="nav-segmented">
                    <button
                      type="button"
                      onClick={() => setStateViewMode("human")}
                      className={`nav-tab ${stateViewMode === "human" ? "active" : ""}`}
                      style={{ fontSize: "10px", padding: "2px 7px" }}
                    >
                      Human
                    </button>
                    <button
                      type="button"
                      onClick={() => setStateViewMode("raw")}
                      className={`nav-tab ${stateViewMode === "raw" ? "active" : ""}`}
                      style={{ fontSize: "10px", padding: "2px 7px" }}
                    >
                      Raw JSON
                    </button>
                  </div>
                </div>
              )}

              {p.state_before && (
                <CollapsibleSection title="State Before (Inputs)">
                  {stateViewMode === "human" ? <HumanReadableState data={p.state_before} /> : <JsonView data={p.state_before} />}
                </CollapsibleSection>
              )}
              
              {stateUpdate && (
                <CollapsibleSection title="State Update (Outputs)">
                  {stateViewMode === "human" ? <HumanReadableState data={stateUpdate} /> : <JsonView data={stateUpdate} />}
                </CollapsibleSection>
              )}

              <CollapsibleSection title="Raw Payload" defaultOpen={false}>
                <div style={{ marginBottom: 8, fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase" }}>Start Payload</div>
                <JsonView data={p} />
                {endPayload && (
                  <>
                    <div style={{ marginTop: 12, marginBottom: 8, fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase" }}>End Payload</div>
                    <JsonView data={endPayload} />
                  </>
                )}
              </CollapsibleSection>
            </>
          ) : (
            <>
              {e.kind === "response" && p?.streamingTelemetry && (
                <StreamingMetrics event={e} />
              )}
              <CollapsibleSection title="Raw Payload">
                <JsonView data={p} />
              </CollapsibleSection>
            </>
          )}
        </div>
      </>
    );
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="layout">
      {/* Header */}
      <header className="header">
        <div className="header-brand">
          <div className="header-logo" style={{ width: "34px", height: "34px", overflow: "hidden", border: "none", background: "transparent" }}>
            <img src="https://res.cloudinary.com/decbdlnqg/image/upload/v1782286461/aerograph-logo_2_uwysko.png" alt="Logo" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
          </div>
          <span className="title">AeroGraph</span>
        </div>

        {viewMode !== "projects" && (
          <nav className="nav-segmented" aria-label="Workspace views">
            <button
              type="button"
              className={`nav-tab ${viewMode === "trace" ? "active" : ""}`}
              onClick={() => setViewMode("trace")}
            >
              Trace Graph
            </button>
            <button
              type="button"
              className={`nav-tab ${viewMode === "waterfall" ? "active" : ""}`}
              onClick={() => setViewMode("waterfall")}
            >
              Waterfall
            </button>
            <button
              type="button"
              className={`nav-tab ${viewMode === "topology" ? "active" : ""}`}
              onClick={() => setViewMode("topology")}
            >
              Workflow Topology
            </button>
            <button
              type="button"
              className={`nav-tab ${viewMode === "lineage" ? "active" : ""}`}
              onClick={() => setViewMode("lineage")}
            >
              Project Lineage
            </button>
          </nav>
        )}

        <div className="controls">
          {/* Live toggle */}
          <label className="live-toggle">
            <input
              type="checkbox"
              checked={liveUpdating}
              onChange={(e) => setLiveUpdating(e.target.checked)}
            />
            <span className={`live-dot ${liveUpdating ? "active" : ""}`} />
            {liveUpdating ? "Live" : "Paused"}
          </label>

          {/* Replay Control Panel */}
          {(viewMode === "trace" || viewMode === "waterfall" || viewMode === "topology") && (
            <ReplayControlPanel
              api={api}
              activeTraceId={traceId}
              projectId={filterProjectId || undefined}
              hasCassette={Boolean(activeMeta?.replayRun)}
              onTraceReplayed={(newId) => {
                refreshTraces();
                setTraceId(newId);
              }}
            />
          )}

          {/* Project Config */}
          <button
            className="btn"
            onClick={() => setProjectConfigOpen(true)}
            title="Project Agent Configuration"
          >
            <SettingsIcon size={13} />
            <span>Config</span>
          </button>

          {/* Theme toggle */}
          <button
            className="theme-toggle btn"
            onClick={() => setIsDark(!isDark)}
            title="Toggle theme"
          >
            {isDark ? <SunIcon size={14} /> : <MoonIcon size={14} />}
          </button>

          {/* Refresh */}
          <button
            className="btn"
            onClick={() => {
              refreshTraces();
              if (traceId) loadTrace(traceId);
            }}
            title="Refresh traces"
          >
            ↻ Refresh
          </button>

          {/* Far-right subtle overflow menu (holds destructive Delete Trace) */}
          {traceId && (viewMode === "trace" || viewMode === "waterfall" || viewMode === "topology") && (
            <div ref={headerMenuRef} style={{ position: "relative" }}>
              <button
                type="button"
                className="btn"
                aria-label="More trace actions"
                aria-expanded={headerMenuOpen}
                onClick={() => setHeaderMenuOpen((v) => !v)}
                title="More actions"
                style={{ padding: "5px 9px", fontWeight: 700, letterSpacing: "0.05em" }}
              >
                ⋯
              </button>
              {headerMenuOpen && (
                <div
                  role="menu"
                  style={{
                    position: "absolute",
                    top: "calc(100% + 6px)",
                    right: 0,
                    zIndex: 100,
                    minWidth: 168,
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 8,
                    padding: 4,
                    boxShadow: "var(--shadow-md)",
                    display: "flex",
                    flexDirection: "column"
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={async () => {
                      setHeaderMenuOpen(false);
                      if (window.confirm("Are you sure you want to delete this trace? This action cannot be undone.")) {
                        try {
                          await api.deleteTrace(traceId);
                          setTraceId("");
                          refreshTraces();
                        } catch (err: any) {
                          setError(err.message ?? "Failed to delete trace");
                        }
                      }
                    }}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "7px 10px",
                      borderRadius: 6,
                      border: "none",
                      background: "transparent",
                      color: "var(--accent-alert)",
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: 8
                    }}
                  >
                    <span>Delete Trace</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>
      {/* Error bar */}
      {error && (
        <div className="error" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <AlertTriangleIcon size={14} color="var(--signal-error)" />
          <span>{error}</span>
        </div>
      )}

      {/* Body */}
      {viewMode === "projects" ? (
        <main className="main" style={{ display: "flex", flexDirection: "column", padding: 48, alignItems: "center", overflowY: "auto", background: "var(--bg-canvas)" }}>
          <h2 style={{ color: "var(--text-primary)", marginBottom: 20, fontSize: 20, fontWeight: 600 }}>Select a Project Workspace</h2>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14, justifyContent: "center", maxWidth: 800 }}>
            {uniqueProjects.length === 0 && <div style={{ color: "var(--text-muted)" }}>No projects found in database.</div>}
            {uniqueProjects.map(proj => (
              <div
                key={proj}
                onClick={() => { setFilterProjectId(proj); setViewMode("trace"); }}
                style={{
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border-hairline)",
                  padding: "20px 28px",
                  borderRadius: 8,
                  cursor: "pointer",
                  minWidth: 200,
                  textAlign: "center",
                  transition: "border-color 0.15s ease"
                }}
                onMouseOver={(e) => (e.currentTarget.style.borderColor = "var(--border-strong)")}
                onMouseOut={(e) => (e.currentTarget.style.borderColor = "var(--border-hairline)")}
              >
                <div style={{ fontSize: 15, color: "var(--text-primary)", fontWeight: 600, fontFamily: "var(--font-mono)" }}>{proj}</div>
              </div>
            ))}
          </div>
        </main>
      ) : (
      <main className="main" style={{ gridTemplateColumns: `${leftSidebarOpen ? '280px' : '0px'} 1fr ${rightSidebarOpen ? '380px' : '0px'}`, transition: 'grid-template-columns 0.25s ease' }}>
        {/* Left Sidebar: Traces */}
        <aside className="side side-left">
          <div className="side-header" style={{ padding: "12px 14px" }}>
            <span className="side-title">Traces</span>
          </div>
          <GlobalFilterBar
            projectId={filterProjectId}
            environment={filterEnvironment}
            onFilterChange={(filters) => {
              setFilterProjectId(filters.projectId);
              setFilterEnvironment(filters.environment);
            }}
            onClearProject={() => setFilterProjectId("")}
          />
          <div style={{ padding: "10px 12px", borderBottom: "1px solid var(--border-hairline)", background: "var(--bg-panel)", display: "flex", flexDirection: "column", gap: 8 }}>
            <input
              type="text"
              placeholder="Search traces..."
              value={traceSearch}
              onChange={(e) => setTraceSearch(e.target.value)}
              style={{
                width: "100%", padding: "6px 10px", borderRadius: "6px",
                border: "1px solid var(--border-hairline)", background: "var(--bg-surface)",
                color: "var(--text-primary)", fontSize: "12px", fontFamily: "var(--font-sans)",
                outline: "none"
              }}
            />
            {(() => {
              const activeList = traces.filter((t) => !t.isDeleted);
              const errTotal = activeList.filter((t) => {
                if (t.traceId === traceId && analysis?.failures?.length) return true;
                return (t.summary?.errorCount ?? 0) > 0;
              }).length;
              const loopTotal = activeList.filter((t) => {
                if (t.traceId === traceId && analysis?.loops?.length) return true;
                return (t.summary?.loopCount ?? 0) > 0;
              }).length;
              const forkTotal = activeList.filter((t) => t.replayRun?.mode === "fork" || Boolean(t.derivedFrom)).length;

              return (
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                  {[
                    { id: "all" as const, label: "All", count: activeList.length },
                    { id: "errors" as const, label: "Errors", count: errTotal },
                    { id: "loops" as const, label: "Loops", count: loopTotal },
                    { id: "forks" as const, label: "Forks", count: forkTotal },
                  ].map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      className={`quick-filter-pill ${traceFilter === pill.id ? "active" : ""}`}
                      onClick={() => setTraceFilter(pill.id)}
                    >
                      <span>{pill.label}</span>
                      {pill.count > 0 && pill.id !== "all" && (
                        <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, opacity: 0.85 }}>
                          {pill.count}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              );
            })()}
          </div>
          <div style={{ flex: 1, overflowY: "auto" }}>
            {(() => {
              const activeTraces = traces.filter(t => !t.isDeleted);
              const traceMap = new Set(activeTraces.map(t => t.traceId));
              const rootTraces = activeTraces.filter(t => !t.derivedFrom?.baseTraceId || !traceMap.has(t.derivedFrom.baseTraceId));
              const childrenByParent: Record<string, TraceMeta[]> = {};
              activeTraces.forEach(t => {
                if (t.derivedFrom?.baseTraceId && traceMap.has(t.derivedFrom.baseTraceId)) {
                  childrenByParent[t.derivedFrom.baseTraceId] = childrenByParent[t.derivedFrom.baseTraceId] || [];
                  childrenByParent[t.derivedFrom.baseTraceId].push(t);
                }
              });

              const matchesFilter = (t: TraceMeta): boolean => {
                const alias = generateAlias(t.traceId, "Trace").toLowerCase();
                const searchTerms = traceSearch.toLowerCase().trim();
                if (searchTerms && !t.traceId.toLowerCase().includes(searchTerms) && !alias.includes(searchTerms) && !(t.replayRun?.runId?.toLowerCase().includes(searchTerms))) {
                  return false;
                }
                const errCount = t.traceId === traceId && analysis ? analysis.failures.length : (t.summary?.errorCount ?? 0);
                const loopCount = t.traceId === traceId && analysis ? analysis.loops.length : (t.summary?.loopCount ?? 0);
                const isFork = t.replayRun?.mode === "fork" || Boolean(t.derivedFrom);
                if (traceFilter === "errors") return errCount > 0;
                if (traceFilter === "loops") return loopCount > 0;
                if (traceFilter === "forks") return isFork;
                return true;
              };

              const renderTraceRow = (t: TraceMeta, depth = 0) => {
                const alias = generateAlias(t.traceId, "Trace");
                const isCurrent = t.traceId === traceId;
                const errCount = isCurrent && analysis ? Math.max(analysis.failures.length, t.summary?.errorCount ?? 0) : (t.summary?.errorCount ?? 0);
                const durationMs = isCurrent && traceStats
                  ? (traceStats.totalDurationMs ?? (traceStats.traceStartedAt && traceStats.traceEndedAt ? Math.max(0, new Date(traceStats.traceEndedAt).getTime() - new Date(traceStats.traceStartedAt).getTime()) : t.summary?.totalDurationMs))
                  : (t.summary?.totalDurationMs ?? t.summary?.wallClockMs ?? null);
                const totalTokens = isCurrent && traceStats?.totalTokens != null
                  ? traceStats.totalTokens
                  : (t.summary?.totalTokens ?? null);
                const cachedTokens = isCurrent && traceStats?.cachedTotalTokens != null
                  ? traceStats.cachedTotalTokens
                  : (t.summary?.cachedTokens ?? 0);
                const primaryModel = isCurrent && traceStats?.modelBreakdown?.[0]?.modelName
                  ? traceStats.modelBreakdown[0].modelName
                  : t.summary?.primaryModel;
                const savedUsd = cachedTokens > 0 ? estimateQuickSavedUsd(primaryModel, cachedTokens) : 0;
                const mode = t.replayRun?.mode ?? (t.derivedFrom ? "fork" : "record");
                const tooltip = `${t.traceId}${t.replayRun?.runId ? ` · Run: ${t.replayRun.runId}` : ""}`;

                return (
                  <div
                    key={t.traceId}
                    className={`trace-list-item ${isCurrent ? "active" : ""} ${mode === "fork" ? "is-fork" : ""}`}
                    onClick={() => setTraceId(t.traceId)}
                    title={tooltip}
                    style={{
                      paddingLeft: `${12 + depth * 14}px`,
                      display: "flex",
                      flexDirection: "column",
                      gap: 4
                    }}
                  >
                    {/* Line 1: Status dot + Trace Name + Monochrome/Signal Mode Tag */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 6, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: "50%",
                            flexShrink: 0,
                            background: errCount > 0 ? "var(--signal-error)" : mode === "fork" ? "var(--signal-fork)" : "var(--signal-cached)"
                          }}
                          title={errCount > 0 ? `${errCount} error(s)` : mode === "fork" ? "Fork branch" : "Healthy"}
                        />
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontVariantNumeric: "tabular-nums",
                            fontSize: "12px",
                            color: "var(--text-primary)",
                            fontWeight: depth === 0 ? 600 : 500,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis"
                          }}
                        >
                          {depth > 0 ? "↳ " : ""}{alias}
                        </span>
                      </div>

                      {mode === "replay" ? (
                        <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, fontWeight: 600, fontFamily: "var(--font-mono)", background: "rgba(16,185,129,0.1)", color: "var(--signal-cached)", border: "1px solid rgba(16,185,129,0.3)", flexShrink: 0 }}>
                          REPLAY
                        </span>
                      ) : mode === "fork" ? (
                        <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, fontWeight: 600, fontFamily: "var(--font-mono)", background: isCurrent ? "rgba(245,158,11,0.12)" : "var(--bg-surface)", color: isCurrent ? "var(--signal-fork)" : "var(--text-secondary)", border: `1px solid ${isCurrent ? "rgba(245,158,11,0.35)" : "var(--border-hairline)"}`, flexShrink: 0 }}>
                          FORK
                        </span>
                      ) : (
                        <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, fontWeight: 600, fontFamily: "var(--font-mono)", background: "var(--bg-surface)", color: "var(--text-muted)", border: "1px solid var(--border-hairline)", flexShrink: 0 }}>
                          RECORD
                        </span>
                      )}
                    </div>

                    {/* Line 2: events · duration · tokens + saved pill + clock time */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 6, fontSize: 10.5, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", color: "var(--text-muted)", minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, overflow: "hidden" }}>
                        <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {t.eventCount} ev
                          {durationMs != null ? ` · ${fmtDurationCompact(durationMs)}` : ""}
                          {totalTokens != null && totalTokens > 0 ? ` · ${totalTokens.toLocaleString()} tok` : ""}
                        </span>
                        {cachedTokens > 0 && (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 600,
                              padding: "0px 4px",
                              borderRadius: 4,
                              background: "rgba(16,185,129,0.1)",
                              color: "var(--signal-cached)",
                              border: "1px solid rgba(16,185,129,0.28)",
                              flexShrink: 0
                            }}
                            title={`${cachedTokens.toLocaleString()} cached tokens`}
                          >
                            {formatUsd(savedUsd)} saved
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 10, flexShrink: 0 }}>
                        {fmtClockTime(t.updatedAt)}
                      </span>
                    </div>
                  </div>
                );
              };

              if (traceFilter !== "all" || traceSearch.trim() !== "") {
                const flatMatches = activeTraces.filter(matchesFilter);
                if (flatMatches.length === 0) {
                  return <div style={{ padding: 16, fontSize: 12, color: "var(--text-muted)" }}>No matching traces.</div>;
                }
                return flatMatches.map((t) => renderTraceRow(t, t.derivedFrom?.baseTraceId ? 1 : 0));
              }

              const renderTree = (t: TraceMeta, depth = 0): JSX.Element => (
                <div key={t.traceId}>
                  {renderTraceRow(t, depth)}
                  {(childrenByParent[t.traceId] || []).map((child) => renderTree(child, depth + 1))}
                </div>
              );
              return rootTraces.map((t) => renderTree(t, 0));
            })()}
          </div>
        </aside>
        {/* Graph canvas */}
        <section className="graph">
          {viewMode === "lineage" ? (
            <ProjectLineageView 
              traces={traces} 
              onSelectTrace={(id) => {
                setTraceId(id);
                setViewMode("trace");
              }} 
            />
          ) : (
            <>
              <button 
                className={`sidebar-toggle-btn sidebar-toggle-left ${!leftSidebarOpen ? 'closed' : ''}`}
                onClick={() => setLeftSidebarOpen(!leftSidebarOpen)}
                title="Toggle Traces Sidebar"
              >
                {leftSidebarOpen ? '◀' : '▶'}
              </button>
              
              <button 
                className={`sidebar-toggle-btn sidebar-toggle-right ${!rightSidebarOpen ? 'closed' : ''}`}
                onClick={() => setRightSidebarOpen(!rightSidebarOpen)}
                title="Toggle Inspector Sidebar"
              >
                {rightSidebarOpen ? '▶' : '◀'}
              </button>

              {/* Replay or Fork Notice Banner */}
              {activeMeta?.replayRun?.mode === "replay" && (
                <div
                  style={{
                    position: "absolute",
                    top: 14,
                    left: "50%",
                    transform: "translateX(-50%)",
                    zIndex: 25,
                    background: "var(--bg-panel)",
                    border: "1px solid rgba(16, 185, 129, 0.38)",
                    borderRadius: 8,
                    padding: "6px 12px",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    fontSize: 12,
                    color: "var(--text-primary)",
                    boxShadow: "var(--shadow-sm)",
                    pointerEvents: "auto"
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "rgba(16, 185, 129, 0.12)", color: "var(--signal-cached)", border: "1px solid rgba(16, 185, 129, 0.28)", padding: "1px 6px", borderRadius: 4, fontWeight: 600, fontSize: 10.5, fontFamily: "var(--font-mono)" }}>
                    ▶ REPLAY
                  </span>
                  <span style={{ color: "var(--text-secondary)", fontSize: 11.5 }}>
                    Run <code style={{ color: "var(--text-primary)", fontWeight: 600 }}>{activeMeta.replayRun.runId}</code>
                    {activeMeta.replayRun.cassetteRunId && (
                      <> · Cassette <code style={{ color: "var(--text-secondary)" }}>{activeMeta.replayRun.cassetteRunId}</code></>
                    )}
                    {activeMeta.replayRun.sourceTraceId && (
                      <>
                        {" "}· Source:{" "}
                        <button
                          onClick={() => setTraceId(activeMeta.replayRun!.sourceTraceId!)}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "var(--signal-cached)",
                            cursor: "pointer",
                            textDecoration: "underline",
                            fontFamily: "var(--font-mono)",
                            fontSize: 11,
                            padding: 0
                          }}
                        >
                          {activeMeta.replayRun.sourceTraceId}
                        </button>
                      </>
                    )}
                  </span>
                </div>
              )}

              {activeMeta?.replayRun?.mode === "fork" && (
                <div
                  style={{
                    position: "absolute",
                    top: 14,
                    left: "50%",
                    transform: "translateX(-50%)",
                    zIndex: 25,
                    background: "var(--bg-panel)",
                    border: "1px solid rgba(245, 158, 11, 0.45)",
                    borderRadius: 8,
                    padding: "6px 12px",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    fontSize: 12,
                    color: "var(--text-primary)",
                    boxShadow: "var(--shadow-sm)",
                    pointerEvents: "auto"
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "rgba(245, 158, 11, 0.12)", color: "var(--signal-fork)", border: "1px solid rgba(245, 158, 11, 0.35)", padding: "1px 6px", borderRadius: 4, fontWeight: 600, fontSize: 10.5, fontFamily: "var(--font-mono)" }}>
                    ⑂ FORKED RUN
                  </span>
                  <span style={{ color: "var(--text-secondary)", fontSize: 11.5 }}>
                    Run <code style={{ color: "var(--text-primary)", fontWeight: 600 }}>{activeMeta.replayRun.runId}</code>
                    {activeMeta.replayRun.sourceTraceId && (
                      <>
                        {" "}· From:{" "}
                        <button
                          onClick={() => setTraceId(activeMeta.replayRun!.sourceTraceId!)}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "var(--signal-fork)",
                            cursor: "pointer",
                            textDecoration: "underline",
                            fontFamily: "var(--font-mono)",
                            fontSize: 11,
                            padding: 0
                          }}
                        >
                          {activeMeta.replayRun.sourceTraceId}
                        </button>
                      </>
                    )}
                  </span>
                </div>
              )}

              {viewMode === "waterfall" ? (
                <WaterfallView
                  events={visibleEvents}
                  selectedSpanId={selected?.event.spanId ?? null}
                  onSelectSpan={selectSpan}
                />
              ) : viewMode === "topology" ? (
                <WorkflowTopologyView
                  events={visibleEvents}
                  traceId={traceId}
                  isDark={isDark}
                  onSelectSpanId={(spanId) => {
                    const ev = events.find((e) => e.spanId === spanId);
                    if (ev) selectSpan(ev);
                  }}
                />
              ) : (
                <>
                  {/* Playback controls */}
                  <div
                    className="playback-controls"
                    style={{
                      top:
                        activeMeta?.replayRun?.mode === "replay" || activeMeta?.replayRun?.mode === "fork"
                          ? 60
                          : 14
                    }}
                  >
                    <button
                      className="playback-btn"
                      disabled={currentStep <= 1}
                      onClick={() =>
                        setPlaybackCursor((p) => (p === -1 ? events.length - 2 : p - 1))
                      }
                      title="Step backward"
                    >
                      ‹
                    </button>
                    <div className="playback-counter">
                      <span>{currentStep}</span> / {totalSteps}
                    </div>
                    <button
                      className="playback-btn"
                      disabled={
                        playbackCursor === -1 || playbackCursor >= events.length - 1
                      }
                      onClick={() =>
                        setPlaybackCursor((p) => (p >= events.length - 1 ? -1 : p + 1))
                      }
                      title="Step forward"
                    >
                      ›
                    </button>
                    <button
                      className="playback-live"
                      onClick={() => setPlaybackCursor(-1)}
                    >
                      LIVE
                    </button>
                  </div>

                  <ReactFlow
                    nodes={graph.nodes}
                    edges={graph.edges}
                    nodeTypes={nodeTypes}
                    onNodeClick={(_, node) => {
                      const event = events.find((e) => e.spanId === node.id);
                      if (event) selectSpan(event);
                    }}
                    fitView
                    fitViewOptions={{ padding: 0.15 }}
                    minZoom={0.2}
                    maxZoom={2}
                    proOptions={{ hideAttribution: true }}
                  >
                    <FitViewOnUpdate traceId={traceId} />
                    <Background color={isDark ? "#1C1C1E" : "#E4E4E7"} variant={BackgroundVariant.Dots} gap={20} size={1} />
                    <Controls showInteractive={false} />
                  </ReactFlow>
                </>
              )}
            </>
          )}

        </section>

        {/* Right Sidebar: Sticky 2-Tab Switcher (Inspector | Analytics) */}
        <aside className="side side-right">
          <div
            style={{
              position: "sticky",
              top: 0,
              zIndex: 10,
              background: "var(--bg-surface)",
              borderBottom: "1px solid var(--border-subtle)",
              padding: "10px 14px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexShrink: 0
            }}
          >
            <div className="nav-segmented" role="tablist" aria-label="Right panel tabs">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "inspector"}
                className={`nav-tab ${rightTab === "inspector" ? "active" : ""}`}
                onClick={() => setRightTab("inspector")}
              >
                Inspector{selected ? " •" : ""}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "analytics"}
                className={`nav-tab ${rightTab === "analytics" ? "active" : ""}`}
                onClick={() => setRightTab("analytics")}
              >
                Analytics
              </button>
            </div>

            {activeMeta && (
              <span
                style={{
                  fontSize: 11,
                  fontFamily: "var(--font-mono)",
                  color: "var(--text-muted)",
                  whiteSpace: "nowrap"
                }}
              >
                {activeMeta.eventCount} events
              </span>
            )}
          </div>

          {rightTab === "inspector" ? (
            renderDetail()
          ) : (
            <div style={{ display: "flex", flexDirection: "column" }}>
              <TraceAnalyticsPanel
                stats={traceStats}
                events={events}
                analysis={analysis}
                routingSummary={analysis?.routingSummary}
                toolIntegrity={analysis?.toolIntegrity}
                parentTraceId={activeMeta?.derivedFrom?.baseTraceId ?? activeMeta?.replayRun?.sourceTraceId ?? null}
                onCompareWithParent={(parentId) => {
                  setCompareTargetId(parentId);
                  loadDiff(parentId, true);
                }}
                onSelectSpan={(spanId) => {
                  const ev = events.find((item) => item.spanId === spanId);
                  if (ev) selectSpan(ev);
                }}
                loading={statsLoading}
              />

              {/* Collapsible Lineage & Diff Compare */}
              <div
                className="side-header hover:bg-bg-hover transition-colors"
                style={{ cursor: "pointer", userSelect: "none", borderTop: "1px solid var(--border-subtle)" }}
                onClick={() => setLineageOpen(!lineageOpen)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="side-title">Lineage &amp; Compare</span>
                  <span style={{ fontSize: "10px", color: "var(--text-muted)", transition: "transform 0.3s", transform: lineageOpen ? "rotate(180deg)" : "rotate(0deg)" }}>▼</span>
                </div>
                {forkPointSpanId && (
                  <button
                    className="btn"
                    onClick={(e) => { e.stopPropagation(); jumpToForkPoint(); }}
                  >
                    Jump to fork
                  </button>
                )}
              </div>
              <div
                className={`accordion-content ${lineageOpen ? "open" : ""}`}
                style={{ borderBottom: lineageOpen ? "1px solid var(--border-subtle)" : "none" }}
              >
                <div className="accordion-inner">
                  <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
                    <div>
                      <div className="detail-section-label">Breadcrumb</div>
                      {!lineage || !traceId ? (
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>—</div>
                      ) : (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          {buildLineageBreadcrumb(lineage, traceId).map((id) => (
                            <button
                              key={id}
                              className="btn"
                              disabled={id === traceId}
                              onClick={() => setTraceId(id)}
                              style={{
                                fontFamily: "var(--font-mono)",
                                maxWidth: 150,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                              title={id}
                            >
                              {id.slice(0, 14)}…
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="detail-section-label">Siblings</div>
                      {!lineage || !traceId ? (
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>—</div>
                      ) : (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          {listSiblingTraceIds(lineage, traceId).length === 0 ? (
                            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>None</div>
                          ) : (
                            listSiblingTraceIds(lineage, traceId).map((id) => (
                              <button
                                key={id}
                                className="btn"
                                onClick={() => setTraceId(id)}
                                style={{ fontFamily: "var(--font-mono)" }}
                                title={id}
                              >
                                {id}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="detail-section-label">Derived From</div>
                      {!activeMeta?.derivedFrom ? (
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>—</div>
                      ) : (
                        <div style={{ fontSize: 12, color: "var(--text-secondary)", fontFamily: "var(--font-mono)", display: "flex", flexDirection: "column", gap: 6 }}>
                          <div>base: {activeMeta.derivedFrom.baseTraceId}</div>
                          <div>forkSpan: {activeMeta.derivedFrom.forkedFromSpanId}</div>
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="detail-section-label">Compare with</div>
                      {!traceId ? (
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>—</div>
                      ) : (() => {
                        const lineageOptions = lineage ? lineage.nodes.filter((n) => n.traceId !== traceId) : [];
                        const allOtherOptions = traces.filter((t) => t.traceId !== traceId);
                        const useOptions = lineageOptions.length > 0 ? lineageOptions.map((n) => ({ traceId: n.traceId })) : allOtherOptions;
                        return (
                          <>
                            {lineageOptions.length === 0 && allOtherOptions.length > 0 && (
                              <div style={{ fontSize: 10, color: "var(--text-muted)", marginBottom: 6, fontStyle: "italic" }}>
                                No forks yet — comparing against any trace
                              </div>
                            )}
                            {useOptions.length === 0 ? (
                              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>No other traces.</div>
                            ) : (
                              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                <select
                                  id="diff-compare-select"
                                  className="trace-select"
                                  value={compareTargetId}
                                  onChange={(e) => setCompareTargetId(e.target.value)}
                                  style={{ fontSize: 11, minWidth: 0, flex: 1 }}
                                >
                                  <option value="">— pick a branch —</option>
                                  {useOptions.map((n) => (
                                    <option key={n.traceId} value={n.traceId}>
                                      {n.traceId.slice(0, 18)}…
                                    </option>
                                  ))}
                                </select>
                                <button
                                  className="btn btn-accent"
                                  disabled={!compareTargetId}
                                  onClick={() => loadDiff(compareTargetId)}
                                  style={{ fontSize: 11, padding: "4px 10px" }}
                                >
                                  Diff
                                </button>
                                {diffResult && (
                                  <button className="btn" onClick={() => setDiffResult(null)} style={{ fontSize: 11 }}>
                                    ✕
                                  </button>
                                )}
                              </div>
                            )}
                          </>
                        );
                      })()}
                      {diffResult && (
                        <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8, background: "var(--bg-base)", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "8px 10px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span style={{ fontSize: 11, fontWeight: 600, color: diffResult.changed.length === 0 ? "var(--signal-cached)" : "var(--text-primary)" }}>
                              {diffResult.changed.length === 0
                                ? "✓ Identical Traces"
                                : `${diffResult.changed.length} span change${diffResult.changed.length !== 1 ? "s" : ""}`}
                            </span>
                            {diffResult.divergence?.forkPointSpanId && (
                              <span style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                                Diverges at {diffResult.divergence.forkPointSpanId.slice(0, 8)}…
                              </span>
                            )}
                          </div>

                          <ConfigDiffStrip diffResult={diffResult} />

                          {diffResult.statsDelta && (
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                              <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-hairline)", padding: "5px 8px", borderRadius: 4 }}>
                                <div style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase" }}>Tokens Delta</div>
                                <div style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  fontFamily: "var(--font-mono)",
                                  fontVariantNumeric: "tabular-nums",
                                  color: diffResult.statsDelta.totalTokensDelta < 0 ? "var(--signal-cached)" : diffResult.statsDelta.totalTokensDelta > 0 ? "var(--signal-error)" : "var(--text-secondary)",
                                }}>
                                  {diffResult.statsDelta.totalTokensDelta > 0 ? `+${diffResult.statsDelta.totalTokensDelta}` : diffResult.statsDelta.totalTokensDelta}
                                </div>
                              </div>
                              <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-hairline)", padding: "5px 8px", borderRadius: 4 }}>
                                <div style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase" }}>Duration Delta</div>
                                <div style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  fontFamily: "var(--font-mono)",
                                  fontVariantNumeric: "tabular-nums",
                                  color: diffResult.statsDelta.durationDeltaMs < 0 ? "var(--signal-cached)" : "var(--text-secondary)",
                                }}>
                                  {diffResult.statsDelta.durationDeltaMs > 0
                                    ? `+${(diffResult.statsDelta.durationDeltaMs / 1000).toFixed(2)}s`
                                    : `${(diffResult.statsDelta.durationDeltaMs / 1000).toFixed(2)}s`}
                                </div>
                              </div>
                            </div>
                          )}

                          {diffResult.loopDelta && diffResult.loopDelta.resolved && (
                            <div style={{ fontSize: 10, color: "var(--signal-cached)", background: "rgba(16,185,129,0.1)", padding: "3px 6px", borderRadius: 4, display: "flex", alignItems: "center", gap: 4 }}>
                              <CheckIcon size={12} color="var(--signal-cached)" />
                              <span>{diffResult.loopDelta.aLoopCount} loop{diffResult.loopDelta.aLoopCount > 1 ? "s" : ""} resolved in this run!</span>
                            </div>
                          )}
                          {diffResult.loopDelta && diffResult.loopDelta.bLoopCount > diffResult.loopDelta.aLoopCount && (
                            <div style={{ fontSize: 10, color: "var(--signal-error)", background: "rgba(239,68,68,0.1)", padding: "3px 6px", borderRadius: 4, display: "flex", alignItems: "center", gap: 4 }}>
                              <AlertTriangleIcon size={12} color="var(--signal-error)" />
                              <span>Introduced {diffResult.loopDelta.bLoopCount - diffResult.loopDelta.aLoopCount} new loop(s)</span>
                            </div>
                          )}

                          {comparePair && (
                            <button
                              type="button"
                              className="btn btn-accent"
                              onClick={() => setCompareModalOpen(true)}
                              style={{ fontSize: 11, padding: "5px 10px", width: "100%", justifyContent: "center" }}
                            >
                              ⑂ Open Visual Compare (Side-by-Side)
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Loop warnings panel */}
              <div
                className="side-header hover:bg-bg-hover transition-colors"
                style={{ cursor: "pointer", userSelect: "none", borderTop: "1px solid var(--border-subtle)" }}
                onClick={() => setLoopWarningsOpen(!loopWarningsOpen)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
                  <span className="side-title">Loop Warnings</span>
                  {analysis && analysis.loops.length > 0 && (
                    <button
                      className="btn"
                      onClick={(e) => { e.stopPropagation(); jumpToFirstLoop(); }}
                      style={{ fontSize: 11, marginLeft: "auto", marginRight: 8 }}
                    >
                      Jump to first
                    </button>
                  )}
                  <span style={{ fontSize: "10px", color: "var(--text-muted)", transition: "transform 0.3s", transform: loopWarningsOpen ? "rotate(180deg)" : "rotate(0deg)" }}>▼</span>
                </div>
              </div>
              <div
                className={`accordion-content ${loopWarningsOpen ? "open" : ""}`}
                style={{ borderBottom: loopWarningsOpen ? "1px solid var(--border-subtle)" : "none" }}
              >
                <div className="accordion-inner">
                  {!analysis || analysis.loops.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "14px 16px" }}>
                      No loop warnings detected
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "14px 16px" }}>
                      {analysis.loops.map((w, i) => (
                        <div
                          key={i}
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid rgba(239, 68, 68, 0.35)",
                            borderRadius: 6,
                            padding: "8px 10px",
                            fontSize: 11,
                          }}
                        >
                          <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 4 }}>
                            <span
                              style={{
                                fontSize: 9,
                                padding: "1px 5px",
                                borderRadius: 4,
                                fontFamily: "var(--font-mono)",
                                background:
                                  w.severity === "high"
                                    ? "rgba(239,68,68,0.14)"
                                    : w.severity === "medium"
                                    ? "rgba(245,158,11,0.14)"
                                    : "var(--bg-panel)",
                                color:
                                  w.severity === "high"
                                    ? "var(--signal-error)"
                                    : w.severity === "medium"
                                    ? "var(--signal-fork)"
                                    : "var(--text-secondary)",
                                fontWeight: 600,
                                textTransform: "uppercase",
                                letterSpacing: "0.05em",
                              }}
                            >
                              {w.severity}
                            </span>
                            <span style={{ color: "var(--text-muted)", fontSize: 9.5, fontFamily: "var(--font-mono)" }}>{w.kind}</span>
                          </div>
                          <div style={{ color: "var(--text-secondary)", lineHeight: 1.4 }}>{w.reason}</div>
                          <div style={{ marginTop: 4, color: "var(--text-muted)", fontSize: 9 }}>
                            {w.spanIds.length} span{w.spanIds.length !== 1 ? "s" : ""}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </aside>
      </main>
      )}

      {forkModalSpanId && traceId && (() => {
        const targetEvt = events.find((ev) => ev.spanId === forkModalSpanId);
        const initialPrompt =
          (targetEvt as any)?.payload?.text ||
          (targetEvt as any)?.payload?.promptText ||
          "";
        return (
          <ForkResumeModal
            api={api}
            baseTraceId={traceId}
            forkFromSpanId={forkModalSpanId}
            initialPromptText={initialPrompt}
            forkSpanKind={targetEvt?.kind}
            humanInputTurn={(targetEvt as any)?.payload?.turn}
            onClose={() => setForkModalSpanId(null)}
            onForkCompleted={handleForkCompleted}
          />
        );
      })()}

      {compareModalOpen && comparePair && diffResult && (
        <ForkCompareModal
          parentTraceId={comparePair.parentTraceId}
          childTraceId={comparePair.childTraceId}
          parentEvents={comparePair.parentEvents}
          childEvents={comparePair.childEvents}
          diffResult={diffResult}
          onFocusSpan={(spanId) => {
            const ev = events.find((item) => item.spanId === spanId);
            if (ev) setSelected({ event: ev });
          }}
          onClose={() => setCompareModalOpen(false)}
        />
      )}

      {projectConfigOpen && (
        <ProjectConfigModal
          api={api}
          projectId={filterProjectId || undefined}
          onClose={() => setProjectConfigOpen(false)}
        />
      )}
    </div>
  );
}
