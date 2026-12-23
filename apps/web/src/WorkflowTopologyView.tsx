import React, { useMemo, useState, useEffect, useCallback } from "react";
import ReactFlow, {
  Background,
  BackgroundVariant,
  Controls,
  useReactFlow,
  type NodeTypes,
  type Node
} from "reactflow";
import type { TraceEvent } from "@aerograph/contracts";
import {
  buildTopologyGraph,
  buildTrajectoryPathGraph,
  type TopologyNodeData,
  type StateIteration
} from "./topology";
import { WorkflowTopologyNode } from "./WorkflowTopologyNode";
import {
  CompassIcon,
  NetworkIcon,
  PathIcon,
  LoopIcon,
  AlertTriangleIcon,
  CheckIcon
} from "./icons";

const nodeTypes: NodeTypes = {
  topologyNode: WorkflowTopologyNode
};

function AutoFitOnViewChange({ keyProp }: { keyProp: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const timer = setTimeout(() => {
      fitView({ padding: 0.18, minZoom: 0.75, maxZoom: 1.05 });
    }, 60);
    return () => clearTimeout(timer);
  }, [keyProp, fitView]);
  return null;
}

export interface WorkflowTopologyViewProps {
  events: TraceEvent[];
  traceId: string;
  isDark: boolean;
  onSelectSpanId?: (spanId: string) => void;
}

type FilterKind = "all" | "errors" | "agent" | "tool";

export function WorkflowTopologyView({
  events,
  traceId,
  isDark,
  onSelectSpanId
}: WorkflowTopologyViewProps) {
  const [viewType, setViewType] = useState<"graph" | "path">("graph");
  const [graphOrientation, setGraphOrientation] = useState<"LR" | "TB">("LR");
  const [activeFilter, setActiveFilter] = useState<FilterKind>("all");

  const [selectedStateKey, setSelectedStateKey] = useState<string | null>(null);
  const [focusedStateKey, setFocusedStateKey] = useState<string | null>(null);
  const [selectedIterationIndex, setSelectedIterationIndex] = useState<number>(0);
  const [currentStepIndex, setCurrentStepIndex] = useState<number>(0);

  const { nodes: rawNodes, edges, summary } = useMemo(() => {
    if (viewType === "path") {
      return buildTrajectoryPathGraph(events, selectedStateKey, 4);
    }
    return buildTopologyGraph(events, selectedStateKey, focusedStateKey, graphOrientation);
  }, [events, viewType, selectedStateKey, focusedStateKey, graphOrientation]);

  const nodes = useMemo(() => {
    if (activeFilter === "all") return rawNodes;
    return rawNodes.map((n) => {
      let matches = true;
      if (activeFilter === "errors") matches = n.data.errorCount > 0;
      else if (activeFilter === "agent") matches = n.data.kind === "agent";
      else if (activeFilter === "tool") matches = n.data.kind === "tool";

      return {
        ...n,
        data: {
          ...n.data,
          isDimmed: !matches,
          isHighlighted: matches && !n.data.selected
        }
      };
    });
  }, [rawNodes, activeFilter]);

  const selectedNode = useMemo(() => {
    if (!selectedStateKey) return null;
    const found = nodes.find((n) => n.id === selectedStateKey || n.data.id === selectedStateKey);
    return found?.data ?? null;
  }, [nodes, selectedStateKey]);

  useEffect(() => {
    if (selectedNode && selectedNode.iterations && selectedNode.iterations.length > 0) {
      const latestIndex = selectedNode.iterations.length - 1;
      setSelectedIterationIndex(latestIndex);
      if (onSelectSpanId) {
        onSelectSpanId(selectedNode.iterations[latestIndex].spanId);
      }
    }
  }, [selectedNode?.id]);

  const handleStepJump = useCallback((index: number) => {
    if (index >= 0 && index < nodes.length) {
      setCurrentStepIndex(index);
      const targetNode = nodes[index];
      if (targetNode) {
        setSelectedStateKey(targetNode.id);
        if (targetNode.data.spanIds[0] && onSelectSpanId) {
          onSelectSpanId(targetNode.data.spanIds[targetNode.data.spanIds.length - 1]);
        }
      }
    }
  }, [nodes, onSelectSpanId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedStateKey(null);
        setFocusedStateKey(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  if (!events || events.length === 0 || nodes.length === 0) {
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          gap: 12,
          color: "var(--text-muted)",
          background: "var(--bg-canvas)"
        }}
      >
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: "10px",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-hairline)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-secondary)"
          }}
        >
          <CompassIcon size={22} color="currentColor" />
        </div>
        <div style={{ fontSize: "15px", fontWeight: 600, color: "var(--text-primary)" }}>
          No Workflow Topology Available
        </div>
        <div style={{ fontSize: "12px", maxWidth: 340, textAlign: "center", lineHeight: 1.5, color: "var(--text-secondary)" }}>
          This trace does not contain enough events to construct a topology graph or trajectory storyboard.
        </div>
      </div>
    );
  }

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", background: "var(--bg-canvas)" }}>
      {/* Top Controls Toolbar */}
      <div
        style={{
          position: "absolute",
          top: 14,
          left: 16,
          zIndex: 25,
          background: "var(--bg-panel)",
          border: "1px solid var(--border-hairline)",
          borderRadius: 8,
          padding: "6px 10px",
          display: "flex",
          alignItems: "center",
          gap: 10,
          fontSize: 12,
          color: "var(--text-primary)",
          boxShadow: "var(--shadow-sm)"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
          <CompassIcon size={14} color="var(--text-secondary)" />
          <span>Topology</span>
        </div>

        <div style={{ height: 14, width: 1, background: "var(--border-hairline)" }} />

        {/* View Mode Toggle */}
        <div className="nav-segmented">
          <button
            type="button"
            onClick={() => {
              setViewType("graph");
              setSelectedStateKey(null);
            }}
            className={`nav-tab ${viewType === "graph" ? "active" : ""}`}
            style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, padding: "3px 8px" }}
            title="State Machine DAG with aggregated loops"
          >
            <NetworkIcon size={11} color="currentColor" />
            <span>State Graph</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setViewType("path");
              setSelectedStateKey(null);
            }}
            className={`nav-tab ${viewType === "path" ? "active" : ""}`}
            style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, padding: "3px 8px" }}
            title="Storyboard multi-column trajectory steps"
          >
            <PathIcon size={11} color="currentColor" />
            <span>Trajectory Path</span>
          </button>
        </div>

        {/* Orientation Toggle */}
        {viewType === "graph" && (
          <div className="nav-segmented">
            {(["LR", "TB"] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setGraphOrientation(dir)}
                className={`nav-tab ${graphOrientation === dir ? "active" : ""}`}
                style={{ fontSize: 10, padding: "2px 7px", fontFamily: "var(--font-mono)" }}
              >
                {dir}
              </button>
            ))}
          </div>
        )}

        <div style={{ height: 14, width: 1, background: "var(--border-hairline)" }} />

        {/* Node Filters */}
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {(["all", "errors", "agent", "tool"] as FilterKind[]).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setActiveFilter(f)}
              className={`quick-filter-pill ${activeFilter === f ? "active" : ""}`}
              style={{ textTransform: "capitalize" }}
            >
              {f === "errors" ? "Failures" : f}
            </button>
          ))}
        </div>

        <div style={{ height: 14, width: 1, background: "var(--border-hairline)" }} />

        {/* Metrics Counters */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: "11px", fontVariantNumeric: "tabular-nums" }}>
          <div>
            <span style={{ color: "var(--text-muted)" }}>States: </span>
            <span style={{ fontWeight: 600, fontFamily: "var(--font-mono)" }}>{summary.totalStates}</span>
          </div>

          <div>
            <span style={{ color: "var(--text-muted)" }}>Transitions: </span>
            <span style={{ fontWeight: 600, fontFamily: "var(--font-mono)" }}>{summary.totalTransitions}</span>
          </div>

          {summary.totalLoops > 0 && viewType === "graph" && (
            <div style={{ display: "flex", alignItems: "center", gap: 4, color: "var(--signal-fork)" }}>
              <LoopIcon size={11} color="currentColor" />
              <span style={{ fontWeight: 600, fontFamily: "var(--font-mono)" }}>{summary.totalLoops} cycles</span>
            </div>
          )}

          {summary.hasErrors && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                color: "var(--signal-error)",
                background: "rgba(239, 68, 68, 0.1)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                padding: "1px 6px",
                borderRadius: 4,
                fontWeight: 600,
                fontSize: "10px"
              }}
            >
              <AlertTriangleIcon size={10} color="currentColor" />
              <span>Failures</span>
            </div>
          )}

          {(selectedStateKey || focusedStateKey) && (
            <>
              <div style={{ height: 14, width: 1, background: "var(--border-hairline)" }} />
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSelectedStateKey(null);
                  setFocusedStateKey(null);
                }}
                style={{ fontSize: "10.5px", padding: "2px 7px" }}
                title="Clear selection and reset node focus (Esc)"
              >
                ✕ Reset Focus
              </button>
            </>
          )}
        </div>
      </div>

      {/* ReactFlow Canvas */}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, node: Node<TopologyNodeData>) => {
          if (selectedStateKey === node.id) {
            setSelectedStateKey(null);
            setFocusedStateKey(null);
          } else {
            setSelectedStateKey(node.id);
            setFocusedStateKey(node.id);
            if (node.data.spanIds && node.data.spanIds.length > 0 && onSelectSpanId) {
              const latestSpanId = node.data.spanIds[node.data.spanIds.length - 1];
              onSelectSpanId(latestSpanId);
            }
          }
        }}
        onPaneClick={() => {
          setSelectedStateKey(null);
          setFocusedStateKey(null);
        }}
        fitView
        fitViewOptions={{ padding: 0.18, minZoom: 0.75, maxZoom: 1.05 }}
        minZoom={0.5}
        maxZoom={2.2}
        proOptions={{ hideAttribution: true }}
      >
        <AutoFitOnViewChange keyProp={`${traceId}-${viewType}-${graphOrientation}`} />
        <Background
          color={isDark ? "#1C1C1E" : "#E4E4E7"}
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1}
        />
        <Controls showInteractive={false} />
      </ReactFlow>

      {/* Trajectory Step Scrubber Bar */}
      {viewType === "path" && nodes.length > 1 && (
        <div
          style={{
            position: "absolute",
            bottom: 16,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 30,
            background: "var(--bg-panel)",
            border: "1px solid var(--border-strong)",
            borderRadius: 8,
            padding: "7px 14px",
            display: "flex",
            alignItems: "center",
            gap: 10,
            boxShadow: "var(--shadow-md)"
          }}
        >
          <button
            type="button"
            className="btn"
            onClick={() => handleStepJump(currentStepIndex - 1)}
            disabled={currentStepIndex <= 0}
            style={{ fontSize: 11, padding: "3px 9px" }}
          >
            ◀ Prev
          </button>

          <div style={{ display: "flex", alignItems: "center", gap: 6, fontVariantNumeric: "tabular-nums" }}>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>Step</span>
            <span style={{ fontSize: "12px", fontWeight: 700, color: "var(--signal-fork)", fontFamily: "var(--font-mono)" }}>
              {currentStepIndex + 1}
            </span>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>/ {nodes.length}</span>
            {nodes[currentStepIndex] && (
              <span
                style={{
                  fontSize: "11px",
                  fontWeight: 600,
                  color: "var(--text-primary)",
                  background: "var(--bg-surface)",
                  padding: "2px 8px",
                  borderRadius: 4,
                  border: "1px solid var(--border-hairline)"
                }}
              >
                {nodes[currentStepIndex].data.label}
              </span>
            )}
          </div>

          <button
            type="button"
            className="btn"
            onClick={() => handleStepJump(currentStepIndex + 1)}
            disabled={currentStepIndex >= nodes.length - 1}
            style={{ fontSize: 11, padding: "3px 9px" }}
          >
            Next ▶
          </button>
        </div>
      )}

      {/* Iteration Drilldown Drawer */}
      {viewType === "graph" && selectedNode && selectedNode.iterations && selectedNode.iterations.length > 1 && (
        <div
          style={{
            position: "absolute",
            bottom: 16,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 30,
            background: "var(--bg-panel)",
            border: "1px solid var(--border-strong)",
            borderRadius: 8,
            padding: "8px 12px",
            display: "flex",
            alignItems: "center",
            gap: 10,
            boxShadow: "var(--shadow-md)",
            maxWidth: "90%",
            overflowX: "auto"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <LoopIcon size={12} color="var(--signal-fork)" />
            <span style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-primary)" }}>
              {selectedNode.label}
            </span>
            <span style={{ fontSize: "11px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
              ({selectedNode.iterations.length} runs):
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto" }}>
            {selectedNode.iterations.map((iter: StateIteration, idx: number) => {
              const isCurrent = idx === selectedIterationIndex;
              const hasErr = iter.status === "error";

              return (
                <button
                  key={iter.spanId}
                  type="button"
                  onClick={() => {
                    setSelectedIterationIndex(idx);
                    if (onSelectSpanId) onSelectSpanId(iter.spanId);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                    border: isCurrent
                      ? "1px solid var(--signal-fork)"
                      : hasErr
                      ? "1px solid rgba(239, 68, 68, 0.4)"
                      : "1px solid var(--border-hairline)",
                    background: isCurrent
                      ? "rgba(245, 158, 11, 0.12)"
                      : hasErr
                      ? "rgba(239, 68, 68, 0.08)"
                      : "var(--bg-surface)",
                    color: isCurrent
                      ? "var(--signal-fork)"
                      : hasErr
                      ? "var(--signal-error)"
                      : "var(--text-primary)",
                    padding: "3px 8px",
                    borderRadius: 5,
                    fontSize: "10px",
                    fontWeight: 600,
                    fontFamily: "var(--font-mono)",
                    fontVariantNumeric: "tabular-nums",
                    cursor: "pointer",
                    whiteSpace: "nowrap"
                  }}
                  title={`Jump to run #${idx + 1} (${iter.durationMs}ms)`}
                >
                  {hasErr ? (
                    <AlertTriangleIcon size={10} color="var(--signal-error)" />
                  ) : (
                    <CheckIcon size={10} color="var(--signal-cached)" />
                  )}
                  <span>Run #{idx + 1}</span>
                  {iter.durationMs > 0 && (
                    <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                      {iter.durationMs}ms
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
