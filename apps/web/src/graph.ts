import { sortTraceEventsDeterministic, type TraceEvent } from "@aerograph/contracts";
import { MarkerType, type Node, type Edge } from "reactflow";

import dagre from "dagre";

export function buildGraph(events: TraceEvent[]): { nodes: Node[]; edges: Edge[] } {
  const dagreGraph = new dagre.graphlib.Graph();
  dagreGraph.setDefaultEdgeLabel(() => ({}));

  const nodeWidth = 248;
  const nodeHeight = 128;
  dagreGraph.setGraph({ rankdir: "TB", nodesep: 48, ranksep: 104 });

  const nodes: Node[] = [];
  const edges: Edge[] = [];

  // 1. Filter out visual noise (e.g., chain_end events)
  const visualEvents = events.filter((e) => {
    const p = (e as any).payload;
    if (e.kind === "note" && p?.event === "chain_end") return false;
    return true;
  });

  const visualEventIds = new Set(visualEvents.map((e) => e.spanId));

  // 2. Build nodes and add to dagre
  for (const event of visualEvents) {
    nodes.push({
      id: event.spanId,
      position: { x: 0, y: 0 },
      data: { event },
      type: "default",
      style: {
        background: "transparent",
        border: "none",
        padding: 0,
        boxShadow: "none"
      }
    });

    dagreGraph.setNode(event.spanId, { width: nodeWidth, height: nodeHeight });
  }

  // 3. Build clean smoothstep orthogonal edges
  const childrenByParent = new Map<string, TraceEvent[]>();
  for (const event of visualEvents) {
    if (event.parentSpanId && visualEventIds.has(event.parentSpanId)) {
      if (!childrenByParent.has(event.parentSpanId)) {
        childrenByParent.set(event.parentSpanId, []);
      }
      childrenByParent.get(event.parentSpanId)!.push(event);
    }
  }

  for (const siblings of childrenByParent.values()) {
    siblings.sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime());
  }

  for (const [parentId, siblings] of childrenByParent.entries()) {
    for (let i = 0; i < siblings.length; i++) {
      const child = siblings[i];
      const isForkPath = Boolean(child.overridden || (child as any).decision === "live_fork");

      // A. Parent -> Child edge
      edges.push({
        id: `h-${parentId}-${child.spanId}`,
        source: parentId,
        target: child.spanId,
        type: "smoothstep",
        style: {
          stroke: isForkPath ? "#F59E0B" : "#3F3F46",
          strokeWidth: 1.5
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: isForkPath ? "#F59E0B" : "#3F3F46",
          width: 12,
          height: 12
        }
      });
      dagreGraph.setEdge(parentId, child.spanId, { weight: 1 });

      // B. Sibling -> Sibling control flow edge
      if (i > 0) {
        const prevChild = siblings[i - 1];
        let edgeLabel: string | undefined = undefined;
        const p = (child as any).payload;
        if (p?.kind === "langgraph_node" && Array.isArray(p?.triggers) && p.triggers.length > 0) {
          edgeLabel = p.triggers.join(" → ");
        }

        edges.push({
          id: `c-${prevChild.spanId}-${child.spanId}`,
          source: prevChild.spanId,
          target: child.spanId,
          type: "smoothstep",
          label: edgeLabel,
          labelStyle: {
            fill: "var(--text-secondary)",
            fontWeight: 600,
            fontSize: 10,
            fontFamily: "var(--font-mono)"
          },
          labelBgStyle: {
            fill: "var(--bg-panel)",
            stroke: "var(--border-hairline)"
          },
          style: {
            stroke: isForkPath ? "#F59E0B" : "#52525B",
            strokeWidth: 1.5
          },
          zIndex: 1000,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: isForkPath ? "#F59E0B" : "#52525B",
            width: 14,
            height: 14
          }
        });

        dagreGraph.setEdge(prevChild.spanId, child.spanId, { weight: 10 });
      }
    }
  }

  // C. Fork -> Resumed execution root edge (Signal Amber along forked path)
  const forkEvent = visualEvents.find(
    (e) => e.kind === "note" && (e as any).payload?.event === "trace_fork"
  );
  if (forkEvent) {
    const forkTime = new Date(forkEvent.occurredAt).getTime();
    const postForkRoots = visualEvents.filter((e) => {
      if (e.spanId === forkEvent.spanId) return false;
      const eTime = new Date(e.occurredAt).getTime();
      if (eTime < forkTime) return false;
      return !e.parentSpanId || !visualEventIds.has(e.parentSpanId);
    });

    for (const postRoot of postForkRoots) {
      edges.push({
        id: `fork-${forkEvent.spanId}-${postRoot.spanId}`,
        source: forkEvent.spanId,
        target: postRoot.spanId,
        type: "smoothstep",
        label: "⑂ fork resume",
        labelStyle: {
          fill: "#F59E0B",
          fontWeight: 600,
          fontSize: 10,
          fontFamily: "var(--font-mono)"
        },
        labelBgStyle: {
          fill: "var(--bg-panel)",
          stroke: "#F59E0B"
        },
        style: {
          stroke: "#F59E0B",
          strokeWidth: 1.75
        },
        zIndex: 1000,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: "#F59E0B",
          width: 14,
          height: 14
        }
      });
      dagreGraph.setEdge(forkEvent.spanId, postRoot.spanId, { weight: 10 });
    }
  }

  // 4. Compute layout
  dagre.layout(dagreGraph);

  // 5. Apply computed coordinates
  nodes.forEach((node) => {
    const nodeWithPosition = dagreGraph.node(node.id);
    node.position = {
      x: nodeWithPosition.x - nodeWidth / 2,
      y: nodeWithPosition.y - nodeHeight / 2
    };
  });

  return { nodes, edges };
}

export function computePlaybackState(events: TraceEvent[], cursorIndex: number): TraceEvent[] {
  const sorted = sortTraceEventsDeterministic(events);
  return sorted.slice(0, cursorIndex + 1);
}

/**
 * Apply signal-amber diff highlighting deterministically.
 */
export function applyDiffHighlighting(
  nodes: Node[],
  changedSpanIds: Set<string>
): Node[] {
  return nodes.map((node) => {
    if (!changedSpanIds.has(node.id)) return node;
    return {
      ...node,
      className: (node.className ?? "") + " node-diff-highlight",
      data: {
        ...node.data,
        diffHighlighted: true
      }
    };
  });
}

/**
 * Apply signal-error loop highlighting deterministically.
 */
export function applyLoopHighlighting(
  nodes: Node[],
  loopSpanIds: Set<string>
): Node[] {
  return nodes.map((node) => {
    if (!loopSpanIds.has(node.id)) return node;
    return {
      ...node,
      className: (node.className ?? "") + " node-loop-highlight",
      data: {
        ...node.data,
        loopHighlighted: true
      }
    };
  });
}
