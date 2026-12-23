import React, { memo } from "react";
import { Handle, Position, type NodeProps } from "reactflow";
import type { TopologyNodeData } from "./topology";
import {
  AgentIcon,
  ToolIcon,
  RetrieverIcon,
  ModelIcon,
  CheckpointIcon,
  StateIcon,
  LoopIcon,
  ClockIcon,
  CheckIcon,
  AlertTriangleIcon
} from "./icons";

const KIND_CONFIG: Record<
  TopologyNodeData["kind"],
  {
    IconComponent: React.ComponentType<{ size?: number; color?: string }>;
    label: string;
  }
> = {
  agent: { IconComponent: AgentIcon, label: "AGENT" },
  tool: { IconComponent: ToolIcon, label: "TOOL" },
  retriever: { IconComponent: RetrieverIcon, label: "RETRIEVER" },
  llm: { IconComponent: ModelIcon, label: "MODEL" },
  checkpoint: { IconComponent: CheckpointIcon, label: "CHECKPOINT" },
  state: { IconComponent: StateIcon, label: "STATE" }
};

export const WorkflowTopologyNode = memo(function WorkflowTopologyNode({
  data
}: NodeProps<TopologyNodeData>) {
  const config = KIND_CONFIG[data.kind] || KIND_CONFIG.state;
  const Icon = config.IconComponent;
  const isMultiRun = data.invocations > 1;
  const hasError = data.errorCount > 0;
  const isSelected = Boolean(data.selected);
  const isDimmed = Boolean(data.isDimmed);
  const isHighlighted = Boolean(data.isHighlighted);

  const borderColor = hasError
    ? "var(--signal-error)"
    : isSelected || isHighlighted
    ? "var(--signal-fork)"
    : "var(--border-hairline)";

  return (
    <div
      style={{
        width: 240,
        minHeight: 96,
        borderRadius: "8px",
        background: "var(--bg-surface)",
        border: `1px solid ${borderColor}`,
        boxShadow: "var(--shadow-sm)",
        opacity: isDimmed ? 0.45 : 1,
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        cursor: "pointer",
        transition: "border-color 0.15s ease, opacity 0.15s ease",
        color: "var(--text-primary)",
        fontFamily: "var(--font-sans)",
        position: "relative",
        overflow: "visible"
      }}
    >
      <Handle
        id="target-top"
        type="target"
        position={Position.Top}
        style={{ background: "var(--border-strong)", width: 6, height: 6, border: "none", top: -3 }}
      />
      <Handle
        id="target-left"
        type="target"
        position={Position.Left}
        style={{ background: "var(--border-strong)", width: 6, height: 6, border: "none", left: -3 }}
      />
      <Handle
        id="source-right"
        type="source"
        position={Position.Right}
        style={{ background: "var(--border-strong)", width: 6, height: 6, border: "none", right: -3 }}
      />
      <Handle
        id="source-bottom"
        type="source"
        position={Position.Bottom}
        style={{ background: "var(--border-strong)", width: 6, height: 6, border: "none", bottom: -3 }}
      />

      {/* Trajectory Step Badge */}
      {data.stepNumber && (
        <div
          style={{
            position: "absolute",
            top: -9,
            left: 10,
            background: "var(--bg-panel)",
            border: "1px solid var(--border-strong)",
            borderRadius: "4px",
            padding: "1px 6px",
            fontSize: "9px",
            fontFamily: "var(--font-mono)",
            fontVariantNumeric: "tabular-nums",
            fontWeight: 700,
            color: "var(--signal-fork)",
            letterSpacing: "0.05em"
          }}
        >
          STEP #{data.stepNumber < 10 ? `0${data.stepNumber}` : data.stepNumber}
        </div>
      )}

      {/* Header: Monochrome Icon Box + Name + Kind badge */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 22,
              height: 22,
              borderRadius: "5px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border-hairline)",
              color: hasError ? "var(--signal-error)" : "var(--text-secondary)",
              flexShrink: 0
            }}
          >
            <Icon size={12} color="currentColor" />
          </div>
          <span
            style={{
              fontWeight: 600,
              fontSize: "12.5px",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              color: "var(--text-primary)"
            }}
            title={data.label}
          >
            {data.label}
          </span>
        </div>
        <span
          style={{
            fontSize: "9px",
            fontWeight: 600,
            fontFamily: "var(--font-mono)",
            letterSpacing: "0.04em",
            padding: "1px 5px",
            borderRadius: "4px",
            background: "var(--bg-panel)",
            border: "1px solid var(--border-hairline)",
            color: "var(--text-muted)",
            flexShrink: 0
          }}
        >
          {config.label}
        </span>
      </div>

      {/* Metrics Row */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              fontSize: "10px",
              fontWeight: 600,
              fontFamily: "var(--font-mono)",
              fontVariantNumeric: "tabular-nums",
              padding: "2px 6px",
              borderRadius: "4px",
              background: "var(--bg-panel)",
              color: isMultiRun ? "var(--signal-fork)" : "var(--text-secondary)",
              border: `1px solid ${isMultiRun ? "rgba(245,158,11,0.35)" : "var(--border-hairline)"}`
            }}
            title={`${data.invocations} executions in this workflow`}
          >
            {isMultiRun && <LoopIcon size={10} color="var(--signal-fork)" />}
            <span>{isMultiRun ? `${data.invocations} runs` : "1 run"}</span>
          </div>

          {data.avgDurationMs > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 3,
                fontSize: "10px",
                fontFamily: "var(--font-mono)",
                fontVariantNumeric: "tabular-nums",
                color: "var(--text-muted)"
              }}
            >
              <ClockIcon size={10} color="currentColor" />
              <span>{data.avgDurationMs}ms</span>
            </div>
          )}
        </div>

        {/* Status Pill */}
        {hasError ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              fontSize: "9.5px",
              fontWeight: 600,
              fontFamily: "var(--font-mono)",
              padding: "1px 6px",
              borderRadius: "4px",
              background: "rgba(239, 68, 68, 0.12)",
              color: "var(--signal-error)",
              border: "1px solid rgba(239, 68, 68, 0.35)"
            }}
          >
            <AlertTriangleIcon size={10} color="currentColor" />
            <span>{data.errorCount} fail</span>
          </div>
        ) : (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 3,
              fontSize: "9.5px",
              fontWeight: 600,
              fontFamily: "var(--font-mono)",
              padding: "1px 6px",
              borderRadius: "4px",
              background: "rgba(16, 185, 129, 0.1)",
              color: "var(--signal-cached)",
              border: "1px solid rgba(16, 185, 129, 0.28)"
            }}
          >
            <CheckIcon size={10} color="currentColor" />
            <span>ok</span>
          </div>
        )}
      </div>

      {/* Triggers preview */}
      {data.triggers && data.triggers.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {data.triggers.slice(0, 2).map((t, idx) => (
            <span
              key={idx}
              style={{
                fontSize: "9px",
                fontFamily: "var(--font-mono)",
                padding: "1px 5px",
                borderRadius: "3px",
                background: "var(--bg-panel)",
                color: "var(--text-secondary)",
                border: "1px solid var(--border-hairline)"
              }}
            >
              ↳ {t}
            </span>
          ))}
        </div>
      )}
    </div>
  );
});
