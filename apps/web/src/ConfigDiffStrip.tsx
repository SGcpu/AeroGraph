import { useState } from "react";
import type { InferenceOverrides, TraceDiffResult } from "@aerograph/contracts";

function formatVal(v: unknown): string {
  if (v === null) return "stripped";
  if (v === undefined) return "default";
  if (Array.isArray(v)) return JSON.stringify(v);
  return String(v);
}

function buildSdkSnippet(overrides: InferenceOverrides, lang: "python" | "ts"): string {
  if (lang === "python") {
    const lines: string[] = [];
    if (overrides.model) lines.push(`model="${overrides.model}",`);
    if (overrides.temperature !== undefined) {
      lines.push(overrides.temperature === null ? `# remove temperature` : `temperature=${overrides.temperature},`);
    }
    if (overrides.topP !== undefined) {
      lines.push(overrides.topP === null ? `# remove top_p` : `top_p=${overrides.topP},`);
    }
    if (overrides.maxTokens !== undefined) lines.push(`max_tokens=${overrides.maxTokens},`);
    if (overrides.reasoningEffort !== undefined) {
      lines.push(overrides.reasoningEffort === null ? `# remove reasoning_effort` : `reasoning_effort="${overrides.reasoningEffort}",`);
    }
    if (overrides.thinkingBudget !== undefined) {
      lines.push(
        overrides.thinkingBudget === null
          ? `# remove thinking`
          : `thinking={"type": "enabled", "budget_tokens": ${overrides.thinkingBudget}},`
      );
    }
    if (overrides.verbosity !== undefined) {
      lines.push(overrides.verbosity === null ? `# remove verbosity` : `verbosity="${overrides.verbosity}",`);
    }
    return lines.join("\n");
  }

  const lines: string[] = [];
  if (overrides.model) lines.push(`model: "${overrides.model}",`);
  if (overrides.temperature !== undefined) {
    lines.push(overrides.temperature === null ? `// remove temperature` : `temperature: ${overrides.temperature},`);
  }
  if (overrides.topP !== undefined) {
    lines.push(overrides.topP === null ? `// remove top_p` : `top_p: ${overrides.topP},`);
  }
  if (overrides.maxTokens !== undefined) lines.push(`max_tokens: ${overrides.maxTokens},`);
  if (overrides.reasoningEffort !== undefined) {
    lines.push(overrides.reasoningEffort === null ? `// remove reasoning_effort` : `reasoning_effort: "${overrides.reasoningEffort}",`);
  }
  if (overrides.thinkingBudget !== undefined) {
    lines.push(
      overrides.thinkingBudget === null
        ? `// remove thinking`
        : `thinking: { type: "enabled", budget_tokens: ${overrides.thinkingBudget} },`
    );
  }
  if (overrides.verbosity !== undefined) {
    lines.push(overrides.verbosity === null ? `// remove verbosity` : `verbosity: "${overrides.verbosity}",`);
  }
  return lines.join("\n");
}

export function ConfigDiffStrip({ diffResult }: { diffResult: TraceDiffResult }) {
  const [copyOpen, setCopyOpen] = useState(false);
  const [copiedLang, setCopiedLang] = useState<"python" | "ts" | null>(null);

  const configDiff = diffResult.configDiff;
  const overrides = diffResult.appliedInferenceOverrides;
  if ((!configDiff || configDiff.length === 0) && !overrides) return null;

  const handleCopy = async (lang: "python" | "ts") => {
    if (!overrides) return;
    const snippet = buildSdkSnippet(overrides, lang);
    try {
      await navigator.clipboard.writeText(snippet);
      setCopiedLang(lang);
      setCopyOpen(false);
      setTimeout(() => setCopiedLang(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        flexWrap: "wrap",
        padding: "6px 10px",
        borderRadius: 6,
        background: "var(--bg-surface)",
        border: "1px solid rgba(245, 158, 11, 0.35)",
        fontSize: 10.5,
        fontFamily: "var(--font-mono)",
        fontVariantNumeric: "tabular-nums",
        color: "var(--text-primary)"
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {(configDiff ?? []).map((entry, idx) => (
          <span key={`${entry.param}-${idx}`}>
            {idx > 0 && <span style={{ color: "var(--text-muted)", marginRight: 6 }}>·</span>}
            <span style={{ color: "var(--text-muted)" }}>{entry.param}:</span>{" "}
            <span style={{ color: "var(--text-secondary)" }}>{formatVal(entry.from)}</span>{" "}
            <span style={{ color: "var(--signal-fork)" }}>→</span>{" "}
            <span style={{ color: "var(--signal-fork)", fontWeight: 600 }}>{formatVal(entry.to)}</span>
          </span>
        ))}
        {overrides?.scope === "node_and_downstream" && (
          <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, background: "rgba(245,158,11,0.12)", color: "var(--signal-fork)", border: "1px solid rgba(245,158,11,0.3)" }}>
            +downstream
          </span>
        )}
      </div>

      {overrides && (
        <div style={{ position: "relative" }}>
          <button
            type="button"
            className="btn"
            onClick={() => setCopyOpen((v) => !v)}
            style={{ fontSize: 10, padding: "2px 8px" }}
          >
            {copiedLang ? `✓ Copied ${copiedLang === "python" ? "Python" : "TS"}` : "Copy SDK Config ▾"}
          </button>
          {copyOpen && (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 4px)",
                right: 0,
                zIndex: 50,
                minWidth: 124,
                background: "var(--bg-panel)",
                border: "1px solid var(--border-strong)",
                borderRadius: 6,
                padding: 4,
                display: "flex",
                flexDirection: "column",
                gap: 2,
                boxShadow: "var(--shadow-md)"
              }}
            >
              <button
                type="button"
                onClick={() => handleCopy("python")}
                style={{ textAlign: "left", background: "transparent", border: "none", color: "var(--text-primary)", fontSize: 11, padding: "5px 8px", borderRadius: 4, cursor: "pointer" }}
              >
                Python kwargs
              </button>
              <button
                type="button"
                onClick={() => handleCopy("ts")}
                style={{ textAlign: "left", background: "transparent", border: "none", color: "var(--text-primary)", fontSize: 11, padding: "5px 8px", borderRadius: 4, cursor: "pointer" }}
              >
                TypeScript object
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
