import React, { useEffect, useState } from "react";
import type { Api } from "./api";
import type { GetRunResponse, RunStatus } from "@aerograph/contracts";

export interface RunStatusBadgeProps {
  api: Api;
  runId: string;
  onCompleted?: (run: GetRunResponse) => void;
}

export function RunStatusBadge({ api, runId, onCompleted }: RunStatusBadgeProps): JSX.Element {
  const [run, setRun] = useState<GetRunResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let timer: any = null;
    let isMounted = true;

    async function checkStatus() {
      try {
        const data = await api.getRun(runId);
        if (!isMounted) return;
        setRun(data);

        if (data.status === "completed" || data.status === "failed" || data.status === "crashed") {
          if (data.status === "completed" && onCompleted) {
            onCompleted(data);
          }
          return;
        }

        timer = setTimeout(checkStatus, 2000);
      } catch (err: any) {
        if (!isMounted) return;
        setError(err.message || String(err));
      }
    }

    checkStatus();

    return () => {
      isMounted = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, runId, onCompleted]);

  if (error) {
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "5px",
          padding: "2px 8px",
          borderRadius: "999px",
          fontSize: "11px",
          fontFamily: "var(--font-mono)",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid rgba(239, 68, 68, 0.4)",
          color: "var(--signal-error)"
        }}
        title={error}
      >
        Error polling run
      </span>
    );
  }

  if (!run) {
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "5px",
          padding: "2px 8px",
          borderRadius: "999px",
          fontSize: "11px",
          fontFamily: "var(--font-mono)",
          backgroundColor: "var(--bg-surface)",
          border: "1px solid var(--border-hairline)",
          color: "var(--text-secondary)"
        }}
      >
        Initializing...
      </span>
    );
  }

  const statusConfig: Record<RunStatus, { color: string; border: string; icon: string }> = {
    pending: { color: "var(--signal-fork)", border: "rgba(245, 158, 11, 0.35)", icon: "•" },
    running: { color: "var(--signal-fork)", border: "rgba(245, 158, 11, 0.45)", icon: "●" },
    completed: { color: "var(--signal-cached)", border: "rgba(16, 185, 129, 0.35)", icon: "✓" },
    failed: { color: "var(--signal-error)", border: "rgba(239, 68, 68, 0.4)", icon: "✕" },
    crashed: { color: "var(--signal-error)", border: "rgba(239, 68, 68, 0.4)", icon: "✕" }
  };

  const cfg = statusConfig[run.status] || {
    color: "var(--text-secondary)",
    border: "var(--border-hairline)",
    icon: "•"
  };

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "5px",
        padding: "2px 9px",
        borderRadius: "999px",
        fontSize: "11px",
        fontFamily: "var(--font-mono)",
        fontWeight: 500,
        backgroundColor: "var(--bg-surface)",
        border: `1px solid ${cfg.border}`,
        color: cfg.color
      }}
      title={run.errorMessage || `Mode: ${run.mode}, Run: ${run.runId}`}
    >
      <span>{cfg.icon}</span>
      <span style={{ textTransform: "capitalize" }}>{run.status}</span>
      {run.status === "running" && (
        <span style={{ fontSize: "10px", opacity: 0.85 }}>(live)</span>
      )}
    </span>
  );
}
