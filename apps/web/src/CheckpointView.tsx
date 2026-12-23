import React from "react";
import type { TraceEvent } from "@aerograph/contracts";
import { JsonView } from "./JsonView";

export function CheckpointView({ event }: { event: TraceEvent }) {
  if (event.kind !== "checkpoint") return null;

  const payload = (event as any).payload;
  if (!payload) return null;

  const { checkpointId, reason, state } = payload;

  return (
    <div className="checkpoint-inspector" style={{ display: "flex", flexDirection: "column" }}>
      <div className="detail-section" style={{ borderLeft: "2px solid var(--signal-fork)" }}>
        <div className="detail-section-label" style={{ color: "var(--signal-fork)" }}>Human Checkpoint (Interrupt)</div>
        <div className="kv-grid">
          <div className="kv-row">
            <span className="kv-key">ID</span>
            <span className="kv-val">{checkpointId}</span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Reason</span>
            <span className="kv-val" style={{ color: "var(--text-secondary)", fontFamily: "var(--font-sans)" }}>{reason}</span>
          </div>
        </div>
      </div>

      {state && Object.keys(state).length > 0 && (
        <div className="detail-section">
          <div className="detail-section-label">Checkpoint State</div>
          <JsonView data={state} maxLines={15} />
        </div>
      )}
    </div>
  );
}
