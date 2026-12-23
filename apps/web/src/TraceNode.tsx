import { Handle, Position } from "reactflow";
import type { TraceEvent } from "@aerograph/contracts";
import { EventKindIcon } from "./icons";
import { fmtClockTime, fmtDurationCompact, getSpanFinishReason, isTruncatedFinishReason } from "./utils";

const KIND_LABELS: Record<string, string> = {
  prompt: "Prompt",
  response: "Response",
  tool_call: "Tool Call",
  tool_result: "Tool Result",
  retriever: "Retriever",
  human_input: "Human Input",
  error: "Error",
  handoff: "Handoff",
  note: "Note",
  state_snapshot: "State",
  checkpoint: "Checkpoint"
};

function getLangGraphKind(event: TraceEvent): string | null {
  if (event.kind !== "note") return null;
  return (event as any).payload?.kind ?? null;
}

function getPreviewText(event: TraceEvent): string {
  const p = (event as any).payload;
  if (!p) return "";
  if (typeof p.text === "string" && p.text.trim()) return p.text.trim();
  if (typeof p.message === "string" && p.message.trim()) return p.message.trim();
  if (typeof p.query === "string" && p.query.trim()) {
    const count = Array.isArray(p.documents) ? ` (${p.documents.length} docs)` : "";
    return `${p.query.trim()}${count}`;
  }
  if (p.input && typeof p.input === "object") {
    try {
      return JSON.stringify(p.input);
    } catch {
      return "";
    }
  }
  if (p.output && typeof p.output === "object") {
    try {
      return JSON.stringify(p.output);
    } catch {
      return "";
    }
  }
  if (typeof p.event === "string" && p.event.trim()) return p.event.trim();
  return "";
}

export interface TraceNodeData {
  event: TraceEvent;
  selected?: boolean;
  orphanedToolCall?: boolean;
  malformedToolArgs?: boolean;
  diffHighlighted?: boolean;
  loopHighlighted?: boolean;
}

export function TraceNode({ data }: { data: TraceNodeData }) {
  const { event, selected, orphanedToolCall, malformedToolArgs, diffHighlighted, loopHighlighted } = data;
  const p = (event as any).payload ?? {};
  const isError = event.status === "error" || event.kind === "error" || Boolean(orphanedToolCall) || Boolean(malformedToolArgs) || Boolean(loopHighlighted);
  const lgKind = getLangGraphKind(event);
  const kindLabel =
    lgKind === "langgraph_node"
      ? "Graph Node"
      : lgKind === "langgraph_internal"
      ? "Internal"
      : lgKind === "langchain_chain"
      ? "Chain"
      : KIND_LABELS[event.kind] ?? event.kind;

  const isForkSignal = Boolean(
    selected ||
      diffHighlighted ||
      event.overridden ||
      (event as any).appliedInferenceOverrides ||
      (event as any).decision === "live_fork"
  );

  const step = lgKind === "langgraph_node" ? p?.step : null;
  const triggers: string[] =
    lgKind === "langgraph_node" && Array.isArray(p?.triggers) ? p.triggers : [];

  const actorName = (event as any).actor?.name ?? (event as any).actor?.id ?? "";
  const nodeTitle =
    lgKind === "langgraph_node"
      ? p?.node ?? event.title ?? kindLabel
      : event.title || actorName || kindLabel;

  const preview = lgKind === "langgraph_node" ? "" : getPreviewText(event);

  const modelName: string | undefined = p?.model?.name;
  const durationMs: number | undefined = (event as any).durationMs;
  const totalTokens: number | undefined = p?.usage?.totalTokens;
  const finishReason = getSpanFinishReason(event);
  const isTruncated = isTruncatedFinishReason(finishReason);
  const effectiveClass: string | undefined = (event as any).effectiveClass;

  const metricParts: string[] = [];
  if (modelName) metricParts.push(modelName);
  if (durationMs != null) metricParts.push(fmtDurationCompact(durationMs));
  if (totalTokens != null) metricParts.push(`${totalTokens.toLocaleString()} tok`);

  // Signal-only border (Error crimson > Fork amber > Default hairline)
  const borderColor = isError
    ? "var(--signal-error)"
    : isForkSignal
    ? "var(--signal-fork)"
    : "var(--border-hairline)";

  const signalBadge = orphanedToolCall
    ? { text: "ORPHAN", color: "var(--signal-error)", bg: "rgba(239,68,68,0.1)", border: "rgba(239,68,68,0.35)", title: "Orphaned tool call: no matching tool_result" }
    : malformedToolArgs
    ? { text: "BAD JSON", color: "var(--signal-error)", bg: "rgba(239,68,68,0.1)", border: "rgba(239,68,68,0.35)", title: "Malformed JSON tool arguments" }
    : loopHighlighted
    ? { text: "LOOP", color: "var(--signal-error)", bg: "rgba(239,68,68,0.1)", border: "rgba(239,68,68,0.35)", title: "Loop warning flagged on this span" }
    : isTruncated
    ? { text: "MAX TOK", color: "var(--signal-error)", bg: "rgba(239,68,68,0.1)", border: "rgba(239,68,68,0.35)", title: `Truncated output (${finishReason})` }
    : event.overridden || (event as any).appliedInferenceOverrides
    ? { text: "OVERRIDDEN", color: "var(--signal-fork)", bg: "rgba(245,158,11,0.12)", border: "rgba(245,158,11,0.35)", title: "Overridden prompt or inference parameter on fork" }
    : event.toolSchemaDrift
    ? { text: "DRIFT", color: "var(--signal-fork)", bg: "rgba(245,158,11,0.12)", border: "rgba(245,158,11,0.35)", title: "Tool schema changed since cassette recording" }
    : event.transientRetry
    ? { text: "RETRY", color: "var(--signal-fork)", bg: "rgba(245,158,11,0.12)", border: "rgba(245,158,11,0.35)", title: "Transient retryable HTTP response (429/502/503/529)" }
    : null;

  return (
    <div
      className="afr-trace-node"
      style={{
        width: 248,
        minWidth: 248,
        maxWidth: 248,
        borderRadius: 8,
        background: "var(--bg-surface)",
        border: `1px solid ${borderColor}`,
        boxShadow: "var(--shadow-sm)",
        overflow: "hidden",
        cursor: "pointer",
        fontFamily: "var(--font-sans)",
        color: "var(--text-primary)",
        position: "relative"
      }}
    >
      <Handle
        type="target"
        position={Position.Top}
        style={{ background: "var(--border-strong)", border: "none", width: 5, height: 5 }}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        style={{ background: "var(--border-strong)", border: "none", width: 5, height: 5 }}
      />

      {/* Zone 1: Monochrome Header Row */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          padding: "8px 10px 6px 10px",
          minWidth: 0
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, overflow: "hidden" }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              color: isError ? "var(--signal-error)" : "var(--text-secondary)",
              flexShrink: 0
            }}
          >
            <EventKindIcon kind={event.kind} size={12} color="currentColor" />
          </span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 600,
              fontFamily: "var(--font-mono)",
              textTransform: "uppercase",
              letterSpacing: "0.04em",
              color: "var(--text-secondary)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis"
            }}
          >
            {kindLabel}
          </span>
          <span
            title={`Status: ${event.status}`}
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              flexShrink: 0,
              background: isError
                ? "var(--signal-error)"
                : isForkSignal
                ? "var(--signal-fork)"
                : "var(--signal-cached)"
            }}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {signalBadge && (
            <span
              title={signalBadge.title}
              style={{
                fontSize: 9,
                fontWeight: 600,
                fontFamily: "var(--font-mono)",
                padding: "1px 5px",
                borderRadius: 4,
                background: signalBadge.bg,
                color: signalBadge.color,
                border: `1px solid ${signalBadge.border}`,
                lineHeight: 1.3
              }}
            >
              {signalBadge.text}
            </span>
          )}
          {step != null && (
            <span
              style={{
                fontSize: 9,
                fontWeight: 600,
                fontFamily: "var(--font-mono)",
                color: "var(--text-secondary)",
                background: "var(--bg-panel)",
                border: "1px solid var(--border-hairline)",
                padding: "1px 5px",
                borderRadius: 4,
                lineHeight: 1.3,
                fontVariantNumeric: "tabular-nums"
              }}
            >
              step {step}
            </span>
          )}
          {event.replaySource && (
            <span
              style={{
                fontSize: 9,
                fontWeight: 600,
                fontFamily: "var(--font-mono)",
                padding: "1px 5px",
                borderRadius: 4,
                lineHeight: 1.3,
                background:
                  event.replaySource === "cache"
                    ? "rgba(16,185,129,0.12)"
                    : "var(--bg-panel)",
                color:
                  event.replaySource === "cache"
                    ? "var(--signal-cached)"
                    : isForkSignal
                    ? "var(--signal-fork)"
                    : "var(--text-secondary)",
                border: `1px solid ${
                  event.replaySource === "cache"
                    ? "rgba(16,185,129,0.3)"
                    : isForkSignal
                    ? "rgba(245,158,11,0.35)"
                    : "var(--border-hairline)"
                }`
              }}
            >
              {event.replaySource === "cache" ? "CACHED" : "LIVE"}
            </span>
          )}
        </div>
      </div>

      {/* Zone 2: Sans-serif Title + 2-line Clamped Preview */}
      <div
        style={{
          padding: "0 10px 8px 10px",
          fontFamily: "var(--font-sans)",
          display: "flex",
          flexDirection: "column",
          gap: 3
        }}
      >
        <div
          title={nodeTitle}
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: "var(--text-primary)",
            fontFamily: "var(--font-sans)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            lineHeight: 1.35
          }}
        >
          {nodeTitle}
        </div>

        {triggers.length > 0 && (
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 1 }}>
            {triggers.slice(0, 2).map((t) => (
              <span
                key={t}
                style={{
                  fontSize: 9,
                  fontFamily: "var(--font-mono)",
                  color: "var(--text-secondary)",
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border-hairline)",
                  borderRadius: 4,
                  padding: "1px 5px",
                  maxWidth: 100,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap"
                }}
              >
                ← {t}
              </span>
            ))}
          </div>
        )}

        {preview && (
          <div
            style={{
              fontSize: 11,
              fontFamily: "var(--font-sans)",
              color: isError ? "var(--signal-error)" : "var(--text-secondary)",
              lineHeight: 1.4,
              overflow: "hidden",
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              wordBreak: "break-word"
            }}
          >
            {preview}
          </div>
        )}
      </div>

      {/* Zone 3: Tabular Monospace Footer Strip */}
      <div
        style={{
          padding: "5px 10px",
          background: "var(--bg-panel)",
          borderTop: "1px solid var(--border-hairline)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          fontFamily: "var(--font-mono)",
          fontVariantNumeric: "tabular-nums",
          fontSize: 10,
          color: "var(--text-muted)",
          minWidth: 0
        }}
      >
        <span
          title={
            metricParts.length > 0
              ? metricParts.join(" · ")
              : `${actorName || event.spanId} · ${fmtClockTime(event.occurredAt)}`
          }
          style={{
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap"
          }}
        >
          {metricParts.length > 0
            ? metricParts.join(" · ")
            : `${actorName ? `${actorName} · ` : ""}${fmtClockTime(event.occurredAt)}`}
        </span>

        {effectiveClass ? (
          <span
            title={`${effectiveClass === "must_execute" ? "MUST EXECUTE" : "REPLAY SAFE"}${
              (event as any).matchedPattern ? ` (${(event as any).matchedPattern})` : ""
            } · ${fmtClockTime(event.occurredAt)}`}
            style={{
              fontSize: 9,
              fontWeight: 600,
              flexShrink: 0,
              padding: "0px 4px",
              borderRadius: 3,
              color: effectiveClass === "must_execute" ? "var(--signal-error)" : "var(--signal-cached)",
              background:
                effectiveClass === "must_execute"
                  ? "rgba(239,68,68,0.1)"
                  : "rgba(16,185,129,0.1)"
            }}
          >
            {effectiveClass === "must_execute" ? "EXEC" : "SAFE"}
          </span>
        ) : (
          metricParts.length > 0 && (
            <span style={{ fontSize: 9, flexShrink: 0 }}>
              {fmtClockTime(event.occurredAt)}
            </span>
          )
        )}
      </div>
    </div>
  );
}
