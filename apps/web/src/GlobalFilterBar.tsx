import React from "react";

export type GlobalFilterBarProps = {
  projectId: string;
  environment: string;
  onFilterChange: (filters: { projectId: string; environment: string }) => void;
  onClearProject?: () => void;
};

export function GlobalFilterBar({ projectId, environment, onFilterChange, onClearProject }: GlobalFilterBarProps) {
  return (
    <div style={{
      display: "flex",
      flexDirection: "column",
      gap: "8px",
      alignItems: "stretch",
      padding: "10px 12px",
      background: "var(--bg-panel)",
      borderBottom: "1px solid var(--border-hairline)"
    }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
        <label style={{ fontSize: "11px", color: "var(--text-muted)", fontFamily: "var(--font-sans)" }}>Project</label>
        <input
          type="text"
          placeholder="All projects"
          value={projectId}
          onChange={(e) => onFilterChange({ projectId: e.target.value, environment })}
          style={{
            padding: "4px 8px",
            borderRadius: "5px",
            border: "1px solid var(--border-hairline)",
            background: "var(--bg-surface)",
            color: "var(--text-primary)",
            fontSize: "11.5px",
            fontFamily: "var(--font-mono)",
            outline: "none",
            width: "145px"
          }}
        />
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
        <label style={{ fontSize: "11px", color: "var(--text-muted)", fontFamily: "var(--font-sans)" }}>Environment</label>
        <input
          type="text"
          placeholder="All environments"
          value={environment}
          onChange={(e) => onFilterChange({ projectId, environment: e.target.value })}
          style={{
            padding: "4px 8px",
            borderRadius: "5px",
            border: "1px solid var(--border-hairline)",
            background: "var(--bg-surface)",
            color: "var(--text-primary)",
            fontSize: "11.5px",
            fontFamily: "var(--font-mono)",
            outline: "none",
            width: "145px"
          }}
        />
      </div>
      {onClearProject && (
        <button
          onClick={onClearProject}
          className="btn"
          style={{ marginTop: "2px", justifyContent: "center", fontSize: "11px", padding: "4px 8px" }}
        >
          ← Back to Projects
        </button>
      )}
    </div>
  );
}
