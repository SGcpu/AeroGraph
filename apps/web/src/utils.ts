import { sortTraceEventsDeterministic, type TraceAnalysis, type TraceEvent } from "@aerograph/contracts";

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function fmtDurationCompact(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs >= 60) return `${secs.toFixed(0)}s`;
  return `${secs.toFixed(1)}s`;
}

export function fmtClockTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function getSpanFinishReason(event: TraceEvent): string | null {
  const p = (event as any)?.payload;
  const tags = (event as any)?.tags;
  const raw =
    p?.finishReason ??
    p?.finish_reason ??
    tags?.finishReason ??
    tags?.finish_reason ??
    null;
  return raw != null && String(raw).trim() !== "" ? String(raw) : null;
}

export function isTruncatedFinishReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  const norm = reason.trim().toLowerCase();
  return norm === "max_tokens" || norm === "length" || norm === "max_output_tokens";
}

export interface TimeBreakdown {
  llmMs: number;
  toolMs: number;
  retrievalMs: number;
  humanWaitMs: number;
  totalMs: number;
}

export function computeTimeBreakdown(events: TraceEvent[]): TimeBreakdown {
  const sorted = sortTraceEventsDeterministic(events);
  const bySpanId = new Map<string, TraceEvent>();
  for (const ev of sorted) bySpanId.set(ev.spanId, ev);

  let llmMs = 0;
  let toolMs = 0;
  let retrievalMs = 0;
  let humanWaitMs = 0;

  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i];
    const explicitDur = typeof (ev as any).durationMs === "number" ? Math.max(0, (ev as any).durationMs) : null;
    const endMs = new Date(ev.occurredAt).getTime();

    if (ev.kind === "response") {
      if (explicitDur != null) {
        llmMs += explicitDur;
      } else if (ev.parentSpanId && bySpanId.has(ev.parentSpanId)) {
        const parentStart = new Date(bySpanId.get(ev.parentSpanId)!.occurredAt).getTime();
        if (endMs > parentStart) llmMs += endMs - parentStart;
      }
    } else if (ev.kind === "prompt") {
      if (explicitDur != null) {
        // Avoid double counting if this prompt has a child response with durationMs
        const hasChildRespWithDur = sorted.some(
          (c) => c.parentSpanId === ev.spanId && c.kind === "response" && (c as any).durationMs != null
        );
        if (!hasChildRespWithDur) llmMs += explicitDur;
      }
    } else if (ev.kind === "tool_result") {
      if (explicitDur != null) {
        toolMs += explicitDur;
      } else if (ev.parentSpanId && bySpanId.has(ev.parentSpanId)) {
        const parent = bySpanId.get(ev.parentSpanId)!;
        if (parent.kind === "tool_call") {
          const parentStart = new Date(parent.occurredAt).getTime();
          if (endMs > parentStart) toolMs += endMs - parentStart;
        }
      }
    } else if (ev.kind === "tool_call") {
      if (explicitDur != null) {
        const hasChildResultWithDur = sorted.some(
          (c) => c.parentSpanId === ev.spanId && c.kind === "tool_result" && (c as any).durationMs != null
        );
        if (!hasChildResultWithDur) toolMs += explicitDur;
      }
    } else if (ev.kind === "retriever") {
      if (explicitDur != null) {
        retrievalMs += explicitDur;
      } else if (i > 0) {
        const prevMs = new Date(sorted[i - 1].occurredAt).getTime();
        if (endMs > prevMs) retrievalMs += endMs - prevMs;
      }
    } else if (ev.kind === "human_input") {
      if (explicitDur != null) {
        humanWaitMs += explicitDur;
      } else if (i > 0) {
        const prevMs = new Date(sorted[i - 1].occurredAt).getTime();
        if (endMs > prevMs) humanWaitMs += endMs - prevMs;
      }
    }
  }

  return {
    llmMs,
    toolMs,
    retrievalMs,
    humanWaitMs,
    totalMs: llmMs + toolMs + retrievalMs + humanWaitMs
  };
}

export interface SilentFailureCallout {
  id: string;
  kind: "truncated_output" | "empty_retrieval" | "orphaned_tool_call" | "malformed_tool_args" | "loop";
  title: string;
  detail: string;
  spanId: string;
}

export function extractSilentFailures(
  events: TraceEvent[],
  analysis: TraceAnalysis | null
): SilentFailureCallout[] {
  const callouts: SilentFailureCallout[] = [];

  for (const ev of events) {
    const finishReason = getSpanFinishReason(ev);
    if (isTruncatedFinishReason(finishReason)) {
      callouts.push({
        id: `trunc-${ev.spanId}`,
        kind: "truncated_output",
        title: "Truncated Output",
        detail: `${ev.title || "Response"} hit ${finishReason}`,
        spanId: ev.spanId
      });
    }
    if (ev.kind === "retriever") {
      const docs = (ev as any)?.payload?.documents;
      if (Array.isArray(docs) && docs.length === 0) {
        callouts.push({
          id: `empty-ret-${ev.spanId}`,
          kind: "empty_retrieval",
          title: "Empty Retrieval",
          detail: ev.title || (ev as any)?.payload?.query || "0 documents retrieved",
          spanId: ev.spanId
        });
      }
    }
  }

  for (const o of analysis?.toolIntegrity?.orphanedToolCalls ?? []) {
    callouts.push({
      id: `orphan-${o.toolCallId}`,
      kind: "orphaned_tool_call",
      title: "Orphaned Tool Call",
      detail: `${o.toolName || o.toolCallId} has no tool_result`,
      spanId: o.spanId
    });
  }

  for (const m of analysis?.toolIntegrity?.malformedToolArgs ?? []) {
    callouts.push({
      id: `malformed-${m.spanId}-${m.toolCallId ?? ""}`,
      kind: "malformed_tool_args",
      title: "Malformed Tool Args",
      detail: `${m.toolName || m.spanId}: ${m.error}`,
      spanId: m.spanId
    });
  }

  for (let i = 0; i < (analysis?.loops?.length ?? 0); i++) {
    const loop = analysis!.loops[i];
    if (loop.spanIds.length > 0) {
      callouts.push({
        id: `loop-${i}-${loop.spanIds[0]}`,
        kind: "loop",
        title: "Detected Loop",
        detail: loop.reason,
        spanId: loop.spanIds[0]
      });
    }
  }

  return callouts;
}
