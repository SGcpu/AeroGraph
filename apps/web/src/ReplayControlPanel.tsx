import React, { useState, useRef, useEffect } from "react";
import type { Api } from "./api";
import { RunStatusBadge } from "./RunStatusBadge";
import { HumanInputModal } from "./HumanInputModal";
import type { GetRunResponse } from "@aerograph/contracts";

export interface ReplayControlPanelProps {
  api: Api;
  activeTraceId: string | null;
  projectId?: string;
  hasCassette?: boolean;
  onTraceReplayed?: (newTraceId: string) => void;
}

export function ReplayControlPanel({
  api,
  activeTraceId,
  projectId,
  hasCassette = true,
  onTraceReplayed
}: ReplayControlPanelProps): JSX.Element {
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showReplayOpts, setShowReplayOpts] = useState(false);
  const [skipTransientErrors, setSkipTransientErrors] = useState(false);
  const [fastForwardSleeps, setFastForwardSleeps] = useState(false);
  const optsContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showReplayOpts) return;
    const handlePointerDown = (ev: MouseEvent) => {
      if (optsContainerRef.current && !optsContainerRef.current.contains(ev.target as Node)) {
        setShowReplayOpts(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setShowReplayOpts(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showReplayOpts]);

  const handleRecord = async () => {
    setLoading(true);
    setError(null);
    try {
      let opts: {
        command?: string[];
        projectRoot?: string;
        virtualEnv?: string | null;
        executablePath?: string | null;
      } | undefined;
      if (activeTraceId) {
        const meta = await api.getRuntimeMetadata(activeTraceId);
        if (meta && (meta.command?.length || meta.projectRoot)) {
          opts = {
            command: meta.command ?? undefined,
            projectRoot: meta.projectRoot ?? undefined,
            virtualEnv: meta.virtualEnv ?? undefined,
            executablePath: meta.executablePath ?? undefined
          };
        }
      }
      if (!opts && projectId) {
        const cfg = await api.getProjectConfig(projectId);
        if (cfg?.projectRoot || cfg?.config?.command) {
          opts = {
            projectRoot: cfg.projectRoot,
            command: cfg.config?.command
          };
        }
      }
      const res = await api.startRecordRun(opts);
      setActiveRunId(res.runId);
    } catch (err: any) {
      setError(err.message || "Failed to start record run (configure project command in Settings first)");
    } finally {
      setLoading(false);
    }
  };

  const handleReplay = async () => {
    if (!activeTraceId) return;
    setLoading(true);
    setError(null);
    setShowReplayOpts(false);
    try {
      const res = await api.replayTrace(activeTraceId, undefined, {
        skipTransientErrors,
        fastForwardSleeps
      });
      setActiveRunId(res.runId);
    } catch (err: any) {
      setError(err.message || "Failed to start replay");
    } finally {
      setLoading(false);
    }
  };

  const handleRunCompleted = (run: GetRunResponse) => {
    if (onTraceReplayed && run.traceId) {
      onTraceReplayed(run.traceId);
    }
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
      <button
        onClick={handleRecord}
        disabled={loading}
        title="Run and record configured project agent into a new deterministic cassette"
        className="btn"
        style={{
          padding: "5px 11px",
          backgroundColor: "var(--bg-surface)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-strong)",
          borderRadius: "6px",
          cursor: loading ? "wait" : "pointer",
          fontSize: "12px",
          fontWeight: 500,
          lineHeight: 1.4,
          display: "inline-flex",
          alignItems: "center",
          gap: "7px"
        }}
      >
        <span className="record-pulse-dot" aria-hidden="true" />
        <span>{loading ? "Starting..." : "Record Run"}</span>
      </button>

      {activeTraceId && (
        <div
          ref={optsContainerRef}
          style={{ position: "relative", display: "inline-flex", alignItems: "stretch" }}
        >
          <button
            onClick={handleReplay}
            disabled={loading || !hasCassette}
            title={!hasCassette ? "No cassette linked for this trace. Run must be recorded first." : "Replay trace deterministically from cassette"}
            style={{
              padding: "5px 12px",
              backgroundColor: "var(--cta-primary-bg)",
              color: "var(--cta-primary-fg)",
              opacity: hasCassette ? 1 : 0.4,
              border: "1px solid var(--cta-primary-bg)",
              borderRight: "none",
              borderRadius: "6px 0 0 6px",
              cursor: hasCassette ? "pointer" : "not-allowed",
              fontSize: "12px",
              fontWeight: 600,
              lineHeight: 1.4,
              display: "inline-flex",
              alignItems: "center",
              gap: "6px"
            }}
          >
            <span>▶</span>
            <span>{loading ? "Starting..." : "Replay Trace"}</span>
          </button>
          <button
            type="button"
            disabled={loading || !hasCassette}
            onClick={() => setShowReplayOpts((v) => !v)}
            aria-expanded={showReplayOpts}
            aria-label="Toggle replay options"
            title="Replay options (skip transient 429/503 retries, 0ms sleep fast-forward)"
            style={{
              padding: "5px 8px",
              backgroundColor: "var(--cta-primary-bg)",
              color: "var(--cta-primary-fg)",
              opacity: hasCassette ? (showReplayOpts ? 0.85 : 1) : 0.4,
              border: "1px solid var(--cta-primary-bg)",
              borderLeft: "1px solid var(--border-strong)",
              borderRadius: "0 6px 6px 0",
              cursor: hasCassette ? "pointer" : "not-allowed",
              fontSize: "11px",
              lineHeight: 1.4,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center"
            }}
          >
            {skipTransientErrors || fastForwardSleeps ? "▾•" : "▾"}
          </button>
          {showReplayOpts && (
            <div
              role="menu"
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                right: 0,
                zIndex: 100,
                minWidth: 270,
                background: "var(--bg-panel)",
                border: "1px solid var(--border-strong)",
                borderRadius: 8,
                padding: "12px 14px",
                boxShadow: "var(--shadow-md)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                fontSize: 12,
                color: "var(--text-primary)",
                whiteSpace: "normal"
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                Replay Options
              </div>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer", lineHeight: 1.35, color: "var(--text-secondary)" }}>
                <input
                  type="checkbox"
                  checked={skipTransientErrors}
                  onChange={(e) => setSkipTransientErrors(e.target.checked)}
                  style={{ marginTop: 2, cursor: "pointer", accentColor: "var(--signal-fork)" }}
                />
                <span>Skip transient errors (429/502/503/529)</span>
              </label>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer", lineHeight: 1.35, color: "var(--text-secondary)" }}>
                <input
                  type="checkbox"
                  checked={fastForwardSleeps}
                  onChange={(e) => setFastForwardSleeps(e.target.checked)}
                  style={{ marginTop: 2, cursor: "pointer", accentColor: "var(--signal-fork)" }}
                />
                <span>Fast-forward sleeps (0ms backoffs)</span>
              </label>
            </div>
          )}
        </div>
      )}

      {activeRunId && (
        <RunStatusBadge
          api={api}
          runId={activeRunId}
          onCompleted={handleRunCompleted}
        />
      )}

      <HumanInputModal api={api} runId={activeRunId} />

      {error && (
        <span style={{ color: "var(--signal-error)", fontSize: "12px" }}>
          {error}
        </span>
      )}
    </div>
  );
}
