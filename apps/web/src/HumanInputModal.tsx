import React, { useState, useEffect } from "react";
import type { Api } from "./api";

export interface HumanInputModalProps {
  api: Api;
  runId: string | null;
}

export function HumanInputModal({ api, runId }: HumanInputModalProps): JSX.Element | null {
  const [waitingState, setWaitingState] = useState<{
    waiting: boolean;
    turn: number | null;
    prompt: string | null;
  }>({ waiting: false, turn: null, prompt: null });
  const [reply, setReply] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!runId) {
      setWaitingState({ waiting: false, turn: null, prompt: null });
      return;
    }
    let cancelled = false;
    const poll = async () => {
      const state = await api.getInputWait(runId);
      if (!cancelled) {
        setWaitingState(state);
      }
    };
    void poll();
    const timer = setInterval(poll, 400);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, runId]);

  if (!runId || !waitingState.waiting) {
    return null;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      await api.submitInput(runId, waitingState.turn ?? 0, reply);
      setReply("");
      setWaitingState({ waiting: false, turn: null, prompt: null });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.72)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 10001,
        backdropFilter: "blur(3px)"
      }}
    >
      <form
        onSubmit={handleSubmit}
        style={{
          backgroundColor: "var(--bg-panel)",
          border: "1px solid var(--signal-fork)",
          borderRadius: "10px",
          width: "460px",
          maxWidth: "92vw",
          padding: "20px",
          color: "var(--text-primary)",
          boxShadow: "var(--shadow-md)",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
          fontFamily: "var(--font-sans)"
        }}
      >
        <div style={{ fontSize: "13.5px", fontWeight: 600, color: "var(--signal-fork)", display: "flex", alignItems: "center", gap: 6 }}>
          <span>●</span>
          <span>Agent Waiting for Input (Turn {(waitingState.turn ?? 0) + 1})</span>
        </div>
        <div
          style={{
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-hairline)",
            padding: "10px 12px",
            borderRadius: "6px",
            fontFamily: "var(--font-mono)",
            fontSize: "12.5px",
            color: "var(--text-primary)"
          }}
        >
          {waitingState.prompt || "Enter input:"}
        </div>
        <input
          type="text"
          autoFocus
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder="Type your response..."
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            border: "1px solid var(--border-strong)",
            backgroundColor: "var(--bg-surface)",
            color: "var(--text-primary)",
            fontSize: "13px",
            outline: "none"
          }}
        />
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
          <button
            type="submit"
            disabled={submitting}
            className="btn-primary-cta"
            style={{ cursor: submitting ? "wait" : "pointer" }}
          >
            {submitting ? "Sending..." : "Send Input"}
          </button>
        </div>
      </form>
    </div>
  );
}
