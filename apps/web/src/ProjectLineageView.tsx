import React, { useMemo, useState, useEffect } from "react";
import ReactFlow, {
  MarkerType,
  Handle,
  Position,
  useReactFlow,
  type NodeTypes,
  type Node,
  type Edge,
  Background,
  BackgroundVariant,
  Controls
} from "reactflow";
import dagre from "dagre";
import type { TraceMeta } from "@aerograph/contracts";
import { fmtClockTime, fmtDurationCompact } from "./utils";

function generateAlias(id: string, prefix = "ID") {
  if (!id) return `${prefix}-Unknown`;
  return `${prefix}-${id.replace(/[-_]/g, "").slice(-5).toUpperCase()}`;
}

interface LineageNodeData {
  trace: TraceMeta;
  alias: string;
  mode: "record" | "replay" | "fork";
  hasErrors: boolean;
  isDeleted: boolean;
}

function LineageTraceNode({ data }: { data: LineageNodeData }) {
  const { trace, alias, mode, hasErrors, isDeleted } = data;
  const durMs = trace.summary?.totalDurationMs ?? trace.summary?.wallClockMs ?? null;
  const totalTok = trace.summary?.totalTokens ?? null;

  const borderColor = isDeleted
    ? "var(--border-hairline)"
    : hasErrors
    ? "var(--signal-error)"
    : mode === "fork"
    ? "var(--signal-fork)"
    : mode === "replay"
    ? "var(--signal-cached)"
    : "var(--border-strong)";

  const dotColor = hasErrors
    ? "var(--signal-error)"
    : mode === "fork"
    ? "var(--signal-fork)"
    : "var(--signal-cached)";

  return (
    <div
      style={{
        width: 210,
        borderRadius: 8,
        background: isDeleted ? "var(--bg-panel)" : "var(--bg-surface)",
        border: isDeleted ? "1px dashed var(--border-hairline)" : `1px solid ${borderColor}`,
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
        cursor: isDeleted ? "not-allowed" : "pointer",
        opacity: isDeleted ? 0.5 : 1,
        fontFamily: "var(--font-sans)",
        boxShadow: "var(--shadow-sm)"
      }}
      title={`${trace.traceId}${trace.replayRun?.runId ? ` · Run: ${trace.replayRun.runId}` : ""}`}
    >
      <Handle type="target" position={Position.Left} style={{ background: "var(--border-strong)", border: "none", width: 5, height: 5 }} />
      <Handle type="source" position={Position.Right} style={{ background: "var(--border-strong)", border: "none", width: 5, height: 5 }} />

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          {!isDeleted && (
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: dotColor,
                flexShrink: 0
              }}
            />
          )}
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontVariantNumeric: "tabular-nums",
              fontSize: 12.5,
              fontWeight: 600,
              color: isDeleted ? "var(--text-muted)" : "var(--text-primary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap"
            }}
          >
            {isDeleted ? "Deleted Trace" : alias}
          </span>
        </div>

        {!isDeleted && (
          <span
            style={{
              fontSize: 9,
              fontWeight: 600,
              fontFamily: "var(--font-mono)",
              padding: "1px 5px",
              borderRadius: 4,
              background:
                mode === "fork"
                  ? "rgba(245, 158, 11, 0.12)"
                  : mode === "replay"
                  ? "rgba(16, 185, 129, 0.12)"
                  : "var(--bg-panel)",
              color:
                mode === "fork"
                  ? "var(--signal-fork)"
                  : mode === "replay"
                  ? "var(--signal-cached)"
                  : "var(--text-muted)",
              border: `1px solid ${
                mode === "fork"
                  ? "rgba(245, 158, 11, 0.35)"
                  : mode === "replay"
                  ? "rgba(16, 185, 129, 0.3)"
                  : "var(--border-hairline)"
              }`
            }}
          >
            {mode.toUpperCase()}
          </span>
        )}
      </div>

      {!isDeleted && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 10,
            fontFamily: "var(--font-mono)",
            fontVariantNumeric: "tabular-nums",
            color: "var(--text-muted)"
          }}
        >
          <span>
            {trace.eventCount} ev
            {durMs != null ? ` · ${fmtDurationCompact(durMs)}` : ""}
            {totalTok != null && totalTok > 0 ? ` · ${totalTok.toLocaleString()} tok` : ""}
          </span>
          <span>{fmtClockTime(trace.updatedAt)}</span>
        </div>
      )}
    </div>
  );
}

const nodeTypes: NodeTypes = { lineageNode: LineageTraceNode };

function AutoFitLineage({ count }: { count: number }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const t = setTimeout(() => {
      fitView({ padding: 0.2, minZoom: 0.45, maxZoom: 1.05 });
    }, 50);
    return () => clearTimeout(t);
  }, [count, fitView]);
  return null;
}

export type ProjectLineageViewProps = {
  traces: TraceMeta[];
  onSelectTrace: (traceId: string) => void;
};

export function ProjectLineageView({ traces, onSelectTrace }: ProjectLineageViewProps) {
  const [showDeleted, setShowDeleted] = useState(false);

  const { nodes, edges } = useMemo(() => {
    const filtered = showDeleted ? traces : traces.filter((t) => !t.isDeleted);
    const traceMap = new Set(filtered.map((t) => t.traceId));

    const dagreGraph = new dagre.graphlib.Graph();
    dagreGraph.setDefaultEdgeLabel(() => ({}));
    const nodeWidth = 210;
    const nodeHeight = 64;
    dagreGraph.setGraph({ rankdir: "LR", nodesep: 28, ranksep: 88 });

    const nodes: Node<LineageNodeData>[] = [];
    const edges: Edge[] = [];

    for (const t of filtered) {
      dagreGraph.setNode(t.traceId, { width: nodeWidth, height: nodeHeight });
    }

    for (const t of filtered) {
      const parentId = t.derivedFrom?.baseTraceId ?? t.replayRun?.sourceTraceId ?? null;
      if (parentId && traceMap.has(parentId)) {
        const mode = t.replayRun?.mode ?? (t.derivedFrom ? "fork" : "record");
        const strokeColor =
          mode === "fork" ? "#F59E0B" : mode === "replay" ? "#10B981" : "#3F3F46";
        dagreGraph.setEdge(parentId, t.traceId);
        edges.push({
          id: `e-${parentId}-${t.traceId}`,
          source: parentId,
          target: t.traceId,
          type: "smoothstep",
          label: mode === "replay" ? "replay" : "fork",
          labelStyle: {
            fill: mode === "fork" ? "#F59E0B" : mode === "replay" ? "#10B981" : "var(--text-muted)",
            fontSize: 9.5,
            fontWeight: 600,
            fontFamily: "var(--font-mono)"
          },
          labelBgStyle: { fill: "var(--bg-panel)", stroke: "var(--border-hairline)", rx: 4, ry: 4 },
          labelBgPadding: [4, 2],
          style: { stroke: strokeColor, strokeWidth: 1.5 },
          markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor, width: 12, height: 12 }
        });
      }
    }

    dagre.layout(dagreGraph);

    for (const t of filtered) {
      const pos = dagreGraph.node(t.traceId);
      const mode = t.replayRun?.mode ?? (t.derivedFrom ? "fork" : "record");
      nodes.push({
        id: t.traceId,
        type: "lineageNode",
        position: {
          x: (pos?.x ?? 0) - nodeWidth / 2,
          y: (pos?.y ?? 0) - nodeHeight / 2
        },
        data: {
          trace: t,
          alias: generateAlias(t.traceId, "Trace"),
          mode,
          hasErrors: (t.summary?.errorCount ?? 0) > 0,
          isDeleted: Boolean(t.isDeleted)
        }
      });
    }

    return { nodes, edges };
  }, [traces, showDeleted]);

  return (
    <div style={{ width: "100%", height: "100%", background: "var(--bg-canvas)", display: "flex", flexDirection: "column" }}>
      <div
        style={{
          padding: "14px 20px",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border-hairline)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12
        }}
      >
        <div>
          <h2 style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", margin: 0 }}>
            Project Lineage
          </h2>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3, marginBottom: 0 }}>
            Fork and replay ancestry across {nodes.length} trace{nodes.length !== 1 ? "s" : ""}. Click any card to open it.
          </p>
        </div>

        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--text-secondary)", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={showDeleted}
            onChange={(e) => setShowDeleted(e.target.checked)}
            style={{ accentColor: "var(--signal-fork)" }}
          />
          <span>Show deleted</span>
        </label>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodeClick={(_, node) => {
            const t = traces.find((tr) => tr.traceId === node.id);
            if (t && !t.isDeleted) {
              onSelectTrace(node.id);
            }
          }}
          fitView
          fitViewOptions={{ padding: 0.2, minZoom: 0.45, maxZoom: 1.05 }}
          minZoom={0.2}
          maxZoom={1.8}
          proOptions={{ hideAttribution: true }}
        >
          <AutoFitLineage count={nodes.length} />
          <Background color="var(--grid-color)" variant={BackgroundVariant.Dots} gap={20} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}
