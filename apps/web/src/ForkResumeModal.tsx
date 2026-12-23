import React, { useState, useEffect } from "react";
import type { Api } from "./api";
import { RunStatusBadge } from "./RunStatusBadge";
import { HumanInputModal } from "./HumanInputModal";
import type { GetRunResponse, InferenceOverrides, SpanRequestConfig, ReasoningEffort, VerbosityLevel } from "@aerograph/contracts";

export interface ForkResumeModalProps {
  api: Api;
  baseTraceId: string;
  forkFromSpanId: string;
  initialPromptText?: string;
  forkSpanKind?: string;
  humanInputTurn?: number;
  onClose: () => void;
  onForkCompleted: (childTraceId: string, parentTraceId: string) => void;
}

const inputStyle: React.CSSProperties = {
  width: "100%",
  backgroundColor: "var(--bg-surface)",
  border: "1px solid var(--border-hairline)",
  borderRadius: "6px",
  padding: "6px 8px",
  color: "var(--text-primary)",
  fontSize: "12px",
  fontFamily: "var(--font-mono)",
  boxSizing: "border-box",
  outline: "none"
};

export function ForkResumeModal({
  api,
  baseTraceId,
  forkFromSpanId,
  initialPromptText,
  forkSpanKind,
  humanInputTurn,
  onClose,
  onForkCompleted
}: ForkResumeModalProps): JSX.Element {
  const [promptOverride, setPromptOverride] = useState(initialPromptText || "");
  const [customConfig, setCustomConfig] = useState("");
  const [activeConfigCommand, setActiveConfigCommand] = useState<string | null>(null);
  const [showConfigEditor, setShowConfigEditor] = useState(false);
  const [executionMode, setExecutionMode] = useState<"fork" | "record">("fork");
  const [manualOnly, setManualOnly] = useState(false);
  const [skipTransientErrors, setSkipTransientErrors] = useState(false);
  const [fastForwardSleeps, setFastForwardSleeps] = useState(false);
  const [reqConfig, setReqConfig] = useState<SpanRequestConfig | null>(null);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [overrideModel, setOverrideModel] = useState("");
  const [overrideScope, setOverrideScope] = useState<"node_only" | "node_and_downstream">("node_only");
  const [overrideTemp, setOverrideTemp] = useState<string>("");
  const [overrideTopP, setOverrideTopP] = useState<string>("");
  const [overrideMaxTokens, setOverrideMaxTokens] = useState<string>("");
  const [overrideEffort, setOverrideEffort] = useState<string>("");
  const [overrideThinking, setOverrideThinking] = useState<string>("");
  const [overrideVerbosity, setOverrideVerbosity] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [childTraceId, setChildTraceId] = useState<string | null>(null);
  const [manualGeneratedId, setManualGeneratedId] = useState<string | null>(null);
  const [runtimeMeta, setRuntimeMeta] = useState<{
    traceId?: string;
    projectRoot?: string;
    virtualEnv?: string | null;
    executablePath?: string | null;
    entrypoint?: string | null;
    command?: string[] | null;
    cassetteRunId?: string | null;
    hasCassette?: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadMetaAndConfig() {
      try {
        const [metaRes, configRes, spanCfgRes] = await Promise.all([
          api.getRuntimeMetadata(baseTraceId).catch(() => null),
          api.getProjectConfig().catch(() => ({ config: null })),
          forkSpanKind !== "human_input"
            ? api.getSpanRequestConfig(baseTraceId, forkFromSpanId).catch((): SpanRequestConfig => ({ available: false }))
            : Promise.resolve<SpanRequestConfig>({ available: false })
        ]);

        if (cancelled) return;

        if (spanCfgRes && spanCfgRes.available) {
          setReqConfig(spanCfgRes);
          setOverrideModel(spanCfgRes.model ?? "");
          setOverrideTemp(spanCfgRes.temperature != null ? String(spanCfgRes.temperature) : "");
          setOverrideTopP(spanCfgRes.topP != null ? String(spanCfgRes.topP) : "");
          setOverrideMaxTokens(spanCfgRes.maxTokens != null ? String(spanCfgRes.maxTokens) : "");
          setOverrideEffort(spanCfgRes.reasoningEffort ?? "");
          setOverrideThinking(spanCfgRes.thinkingBudget != null ? String(spanCfgRes.thinkingBudget) : "");
          setOverrideVerbosity(spanCfgRes.verbosity ?? "");
        }

        if (metaRes) {
          setRuntimeMeta(metaRes);
          if (metaRes.hasCassette === false) {
            setExecutionMode("record");
          } else {
            setExecutionMode("fork");
          }
        }

        if (configRes?.config?.command) {
          const cmdStr = Array.isArray(configRes.config.command)
            ? configRes.config.command.join(" ")
            : String(configRes.config.command);
          setActiveConfigCommand(cmdStr);
        } else if (metaRes?.command && metaRes.command.length > 0) {
          setActiveConfigCommand(metaRes.command.join(" "));
        } else {
          setShowConfigEditor(true);
        }
      } catch {
        if (!cancelled) setShowConfigEditor(true);
      }
    }
    loadMetaAndConfig();
    return () => {
      cancelled = true;
    };
  }, [api, baseTraceId, forkFromSpanId, forkSpanKind]);

  const buildInferenceOverrides = (): InferenceOverrides | undefined => {
    if (forkSpanKind === "human_input") return undefined;
    const out: InferenceOverrides = {};
    const baseModel = reqConfig?.model ?? "";
    if (overrideModel.trim() && overrideModel.trim() !== baseModel) {
      out.model = overrideModel.trim();
    }
    const baseTemp = reqConfig?.temperature != null ? String(reqConfig.temperature) : "";
    if (overrideTemp !== baseTemp && overrideTemp.trim() !== "") {
      const n = Number(overrideTemp);
      if (Number.isFinite(n)) out.temperature = n;
    }
    const baseTopP = reqConfig?.topP != null ? String(reqConfig.topP) : "";
    if (overrideTopP !== baseTopP && overrideTopP.trim() !== "") {
      const n = Number(overrideTopP);
      if (Number.isFinite(n)) out.topP = n;
    }
    const baseMax = reqConfig?.maxTokens != null ? String(reqConfig.maxTokens) : "";
    if (overrideMaxTokens !== baseMax && overrideMaxTokens.trim() !== "") {
      const n = Number(overrideMaxTokens);
      if (Number.isInteger(n) && n > 0) out.maxTokens = n;
    }
    const baseEffort = reqConfig?.reasoningEffort ?? "";
    if (overrideEffort !== baseEffort && overrideEffort !== "") {
      out.reasoningEffort = overrideEffort as ReasoningEffort;
    }
    const baseThinking = reqConfig?.thinkingBudget != null ? String(reqConfig.thinkingBudget) : "";
    if (overrideThinking !== baseThinking && overrideThinking.trim() !== "") {
      const n = Number(overrideThinking);
      if (Number.isInteger(n) && n >= 0) out.thinkingBudget = n;
    }
    const baseVerbosity = reqConfig?.verbosity ?? "";
    if (overrideVerbosity !== baseVerbosity && overrideVerbosity !== "") {
      out.verbosity = overrideVerbosity as VerbosityLevel;
    }
    if (Object.keys(out).length === 0) return undefined;
    out.scope = overrideScope;
    return out;
  };

  const resetParamsToParent = () => {
    setOverrideModel(reqConfig?.model ?? "");
    setOverrideTemp(reqConfig?.temperature != null ? String(reqConfig.temperature) : "");
    setOverrideTopP(reqConfig?.topP != null ? String(reqConfig.topP) : "");
    setOverrideMaxTokens(reqConfig?.maxTokens != null ? String(reqConfig.maxTokens) : "");
    setOverrideEffort(reqConfig?.reasoningEffort ?? "");
    setOverrideThinking(reqConfig?.thinkingBudget != null ? String(reqConfig.thinkingBudget) : "");
    setOverrideVerbosity(reqConfig?.verbosity ?? "");
    setOverrideScope("node_only");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      if (manualOnly) {
        const res = await api.forkTrace(baseTraceId, {
          forkFromSpanId,
          overrides: promptOverride.trim() ? { promptText: promptOverride.trim() } : undefined
        });
        setManualGeneratedId(res.traceId);
      } else {
        const isHumanInput = forkSpanKind === "human_input";
        const overrides = !isHumanInput && promptOverride.trim() ? { promptText: promptOverride.trim() } : undefined;
        const inboundOverrides =
          isHumanInput && promptOverride.trim()
            ? { [String(humanInputTurn ?? 0)]: promptOverride.trim() }
            : undefined;
        let commandOption: string[] | undefined;
        let yamlOption: string | undefined;

        const trimmedConfig = customConfig.trim();
        if (trimmedConfig) {
          if (trimmedConfig.includes("command:") || trimmedConfig.includes("version:") || trimmedConfig.includes("\n")) {
            yamlOption = trimmedConfig;
          } else {
            commandOption = trimmedConfig.split(/\s+/);
          }
        }

        const res = await api.forkAndResume(baseTraceId, forkFromSpanId, overrides, {
          command: commandOption,
          projectConfigYaml: yamlOption,
          projectRoot: runtimeMeta?.projectRoot,
          virtualEnv: runtimeMeta?.virtualEnv ?? undefined,
          executablePath: runtimeMeta?.executablePath ?? undefined,
          mode: executionMode,
          inboundOverrides,
          skipTransientErrors: executionMode === "fork" ? skipTransientErrors : undefined,
          fastForwardSleeps: executionMode === "fork" ? fastForwardSleeps : undefined,
          inferenceOverrides: executionMode === "fork" ? buildInferenceOverrides() : undefined
        });
        setChildTraceId(res.childTraceId);
        setActiveRunId(res.runId);
      }
    } catch (err: any) {
      setError(err?.message || "Fork failed");
    } finally {
      setLoading(false);
    }
  };

  const handleCompleted = (_run: GetRunResponse) => {
    if (childTraceId) {
      onForkCompleted(childTraceId, baseTraceId);
      onClose();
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
        zIndex: 9999,
        backdropFilter: "blur(3px)"
      }}
      onClick={onClose}
    >
      <div
        style={{
          backgroundColor: "var(--bg-panel)",
          border: "1px solid var(--border-strong)",
          borderRadius: "10px",
          width: "540px",
          maxWidth: "92vw",
          padding: "20px",
          boxShadow: "var(--shadow-md)",
          color: "var(--text-primary)",
          fontFamily: "var(--font-sans)"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
          <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 600 }}>⑂ Fork &amp; Resume Execution</h3>
          <button
            onClick={onClose}
            style={{ background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: "16px" }}
          >
            ✕
          </button>
        </div>

        <div style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "14px", lineHeight: "1.5" }}>
          Fork from span{" "}
          <code style={{ color: "var(--signal-fork)", backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-hairline)", padding: "1px 5px", borderRadius: "4px" }}>
            {forkFromSpanId}
          </code>
          . Pre-fork steps replay from cassette ($0.00); subsequent steps execute live.
        </div>

        {manualGeneratedId ? (
          <div>
            <div style={{ padding: "12px", background: "var(--bg-surface)", border: "1px solid rgba(16, 185, 129, 0.35)", borderRadius: "6px", marginBottom: "14px" }}>
              <div style={{ color: "var(--signal-cached)", fontWeight: 600, fontSize: "13px", marginBottom: "6px" }}>✓ Fork ID Generated</div>
              <div style={{ fontSize: "12px", wordBreak: "break-all", fontFamily: "var(--font-mono)" }}>{manualGeneratedId}</div>
            </div>
            <button
              className="btn-primary-cta"
              style={{ width: "100%" }}
              onClick={() => {
                onForkCompleted(manualGeneratedId, baseTraceId);
                onClose();
              }}
            >
              Switch to Child Trace
            </button>
          </div>
        ) : activeRunId ? (
          <div style={{ textAlign: "center", padding: "16px" }}>
            <div style={{ marginBottom: "12px", fontSize: "13px", color: "var(--text-secondary)" }}>
              Executing replayed and resumed run...
            </div>
            <RunStatusBadge api={api} runId={activeRunId} onCompleted={handleCompleted} />
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "12px", maxHeight: "72vh", overflowY: "auto", paddingRight: "2px" }}>
            {/* Top Zone: Model swap + Scope pill toggle */}
            {forkSpanKind !== "human_input" && executionMode === "fork" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px 12px", background: "var(--bg-surface)", border: "1px solid var(--border-hairline)", borderRadius: "6px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <label style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-primary)", display: "flex", alignItems: "center", gap: "6px" }}>
                    <span>Model</span>
                    {overrideModel.trim() !== (reqConfig?.model ?? "") && overrideModel.trim() !== "" && (
                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--signal-fork)", display: "inline-block" }} title="Modified from parent" />
                    )}
                    {reqConfig?.dialect && (
                      <span style={{ fontSize: "9px", padding: "1px 5px", borderRadius: 4, background: "var(--bg-panel)", border: "1px solid var(--border-hairline)", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                        {reqConfig.dialect}
                      </span>
                    )}
                  </label>
                  <div className="nav-segmented" style={{ padding: 2 }}>
                    {(["node_only", "node_and_downstream"] as const).map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => setOverrideScope(sc)}
                        className={`nav-tab ${overrideScope === sc ? "active" : ""}`}
                        style={{
                          padding: "2px 8px",
                          fontSize: 10,
                          color: overrideScope === sc ? "var(--signal-fork)" : "var(--text-muted)"
                        }}
                      >
                        {sc === "node_only" ? "This node only" : "Node + downstream"}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="text"
                  value={overrideModel}
                  onChange={(e) => setOverrideModel(e.target.value)}
                  placeholder={reqConfig?.model ? reqConfig.model : "e.g. gpt-5-mini or google/gemini-3.5-flash-lite"}
                  style={{ ...inputStyle, backgroundColor: "var(--bg-panel)" }}
                />
              </div>
            )}

            <div>
              <label style={{ display: "block", fontSize: "12px", fontWeight: 500, marginBottom: "6px", color: "var(--text-primary)" }}>
                {forkSpanKind === "human_input"
                  ? `Human Input Override (Turn ${(humanInputTurn ?? 0) + 1})`
                  : "Prompt Override (Optional)"}
              </label>
              <textarea
                value={promptOverride}
                onChange={(e) => setPromptOverride(e.target.value)}
                placeholder="Enter alternative prompt or instructions for the agent to resume with..."
                rows={3}
                style={{
                  width: "100%",
                  backgroundColor: "var(--bg-surface)",
                  border: `1px solid ${initialPromptText && promptOverride.trim() !== initialPromptText.trim() ? "var(--signal-fork)" : "var(--border-hairline)"}`,
                  borderRadius: "6px",
                  padding: "8px 10px",
                  color: "var(--text-primary)",
                  fontSize: "12px",
                  fontFamily: "var(--font-sans)",
                  resize: "vertical",
                  boxSizing: "border-box",
                  outline: "none"
                }}
              />
              {initialPromptText && (
                <div
                  style={{
                    marginTop: "5px",
                    fontSize: "11px",
                    color: promptOverride.trim() !== initialPromptText.trim() ? "var(--signal-fork)" : "var(--text-muted)"
                  }}
                >
                  {promptOverride.trim() !== initialPromptText.trim()
                    ? "● Modified from parent — forked branch will execute live and show diff."
                    : "Tip: Edit the text above so the forked branch diverges from the parent run."}
                </div>
              )}
            </div>

            {/* Execution Strategy Selection */}
            <div>
              <label style={{ display: "block", fontSize: "12px", fontWeight: 500, marginBottom: "6px", color: "var(--text-primary)" }}>
                Execution Strategy
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div
                  onClick={() => setExecutionMode("fork")}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: `1px solid ${executionMode === "fork" ? "var(--signal-fork)" : "var(--border-hairline)"}`,
                    backgroundColor: "var(--bg-surface)",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: "12px", fontWeight: 600, color: executionMode === "fork" ? "var(--signal-fork)" : "var(--text-primary)" }}>
                      ⑂ Replay &amp; Fork
                    </span>
                    <input
                      type="radio"
                      name="exec-mode"
                      checked={executionMode === "fork"}
                      onChange={() => setExecutionMode("fork")}
                      style={{ cursor: "pointer", accentColor: "var(--signal-fork)" }}
                    />
                  </div>
                  <div style={{ fontSize: "11px", color: "var(--text-secondary)", lineHeight: "1.4" }}>
                    Replay pre-fork steps from cassette ($0.00). Overridden &amp; downstream steps run live.
                  </div>
                  {runtimeMeta?.hasCassette && (
                    <span style={{ fontSize: "10px", color: "var(--signal-cached)", fontWeight: 500, marginTop: "2px" }}>
                      ✓ Cassette available
                    </span>
                  )}
                </div>

                <div
                  onClick={() => setExecutionMode("record")}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "6px",
                    border: `1px solid ${executionMode === "record" ? "var(--border-strong)" : "var(--border-hairline)"}`,
                    backgroundColor: "var(--bg-surface)",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-primary)" }}>
                      ● Record Baseline
                    </span>
                    <input
                      type="radio"
                      name="exec-mode"
                      checked={executionMode === "record"}
                      onChange={() => setExecutionMode("record")}
                      style={{ cursor: "pointer", accentColor: "var(--cta-primary-bg)" }}
                    />
                  </div>
                  <div style={{ fontSize: "11px", color: "var(--text-secondary)", lineHeight: "1.4" }}>
                    Runs through recorder proxy and saves a complete new cassette for future forks.
                  </div>
                  {!runtimeMeta?.hasCassette && (
                    <span style={{ fontSize: "10px", color: "var(--signal-fork)", fontWeight: 500, marginTop: "2px" }}>
                      ★ Recommended (no parent cassette)
                    </span>
                  )}
                </div>
              </div>

              {!runtimeMeta?.hasCassette && executionMode === "record" && (
                <div style={{ marginTop: "8px", padding: "8px 10px", backgroundColor: "var(--bg-surface)", border: "1px solid var(--border-hairline)", borderRadius: "6px", fontSize: "11px", color: "var(--text-secondary)", lineHeight: "1.4" }}>
                  Recording this run generates a reusable cassette so future replays and forks hit <strong>CACHED</strong> steps.
                </div>
              )}

              {!runtimeMeta?.hasCassette && executionMode === "fork" && (
                <div style={{ marginTop: "8px", padding: "8px 10px", backgroundColor: "var(--bg-surface)", border: "1px solid rgba(245, 158, 11, 0.35)", borderRadius: "6px", fontSize: "11px", color: "var(--signal-fork)", lineHeight: "1.4" }}>
                  Notice: Parent trace has no recorded cassette. Switch to <strong>Record Baseline</strong> to create one.
                </div>
              )}
            </div>

            {/* Recorded Execution Environment Card */}
            {runtimeMeta && (runtimeMeta.projectRoot || runtimeMeta.virtualEnv) && (
              <div
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-hairline)",
                  borderRadius: "6px",
                  padding: "10px 12px",
                  fontSize: "11px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "5px"
                }}
              >
                <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                  Recorded Execution Environment
                </div>
                {runtimeMeta.projectRoot && (
                  <div style={{ color: "var(--text-secondary)", display: "flex", gap: "6px", alignItems: "baseline" }}>
                    <span style={{ color: "var(--text-muted)", minWidth: "78px" }}>Working Dir:</span>
                    <code style={{ color: "var(--text-primary)", wordBreak: "break-all" }}>{runtimeMeta.projectRoot}</code>
                  </div>
                )}
                {runtimeMeta.virtualEnv && (
                  <div style={{ color: "var(--text-secondary)", display: "flex", gap: "6px", alignItems: "baseline" }}>
                    <span style={{ color: "var(--text-muted)", minWidth: "78px" }}>Virtual Env:</span>
                    <code style={{ color: "var(--signal-cached)", wordBreak: "break-all" }}>{runtimeMeta.virtualEnv}</code>
                  </div>
                )}
                {runtimeMeta.command && runtimeMeta.command.length > 0 && (
                  <div style={{ color: "var(--text-secondary)", display: "flex", gap: "6px", alignItems: "baseline" }}>
                    <span style={{ color: "var(--text-muted)", minWidth: "78px" }}>Command:</span>
                    <code style={{ color: "var(--text-primary)", wordBreak: "break-all" }}>{runtimeMeta.command.join(" ")}</code>
                  </div>
                )}
              </div>
            )}

            {/* Config & Command section */}
            <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-hairline)", borderRadius: "6px", padding: "10px 12px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: showConfigEditor ? "8px" : "0" }}>
                <div style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-primary)" }}>
                  Agent Command / Project Binding
                </div>
                {activeConfigCommand && (
                  <button
                    type="button"
                    onClick={() => setShowConfigEditor(!showConfigEditor)}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "var(--text-secondary)",
                      fontSize: "11px",
                      cursor: "pointer",
                      textDecoration: "underline"
                    }}
                  >
                    {showConfigEditor ? "Hide Editor" : "Change Command"}
                  </button>
                )}
              </div>

              {activeConfigCommand && !showConfigEditor ? (
                <div style={{ fontSize: "11.5px", color: "var(--text-secondary)", marginTop: "4px" }}>
                  Command: <code style={{ color: "var(--text-primary)" }}>{activeConfigCommand}</code>
                </div>
              ) : (
                <div style={{ marginTop: "6px" }}>
                  <div style={{ fontSize: "11px", color: "var(--text-muted)", marginBottom: "6px" }}>
                    Enter a command (e.g. <code>uv run agent.py</code>) or paste full <code>aerograph.project.yaml</code>.
                  </div>
                  <textarea
                    value={customConfig}
                    onChange={(e) => setCustomConfig(e.target.value)}
                    placeholder={`e.g. uv run agent.py\n\n# OR paste YAML:\ncommand:\n  - uv\n  - run\n  - agent.py`}
                    rows={4}
                    style={{ ...inputStyle, backgroundColor: "var(--bg-panel)", resize: "vertical" }}
                  />
                </div>
              )}
            </div>

            {/* Bottom Collapsible Drawer: Inference Parameters */}
            {forkSpanKind !== "human_input" && executionMode === "fork" && (
              <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-hairline)", borderRadius: "6px", padding: "8px 10px" }}>
                <div
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer", userSelect: "none" }}
                  onClick={() => setParamsOpen((v) => !v)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", fontSize: "11px", color: "var(--text-primary)", fontWeight: 600 }}>
                    <span>{paramsOpen ? "▾" : "▸"} Inference Parameters</span>
                    {!paramsOpen && (
                      <span style={{ fontWeight: 400, fontSize: "10px", fontFamily: "var(--font-mono)", color: "var(--text-muted)" }}>
                        {[
                          overrideTemp ? `temp: ${overrideTemp}` : null,
                          overrideMaxTokens ? `max: ${overrideMaxTokens}` : null,
                          overrideEffort ? `effort: ${overrideEffort}` : null,
                          overrideThinking ? `thinking: ${overrideThinking}` : null,
                        ].filter(Boolean).join(" · ") || "defaults"}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); resetParamsToParent(); }}
                    style={{ background: "transparent", border: "none", color: "var(--text-secondary)", fontSize: "10px", cursor: "pointer", padding: "2px 4px", textDecoration: "underline" }}
                  >
                    Reset to parent
                  </button>
                </div>

                {paramsOpen && (
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginTop: "10px" }}>
                    <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "10px", color: "var(--text-secondary)" }} title={reqConfig?.capabilities?.supportsTemperature === false ? reqConfig.capabilities.disabledReason : undefined}>
                      <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        Temperature
                        {overrideTemp !== (reqConfig?.temperature != null ? String(reqConfig.temperature) : "") && overrideTemp !== "" && <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--signal-fork)" }} />}
                      </span>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        max="2"
                        disabled={reqConfig?.capabilities?.supportsTemperature === false}
                        value={overrideTemp}
                        onChange={(e) => setOverrideTemp(e.target.value)}
                        placeholder={reqConfig?.capabilities?.supportsTemperature === false ? "disabled by API" : "default"}
                        style={{ ...inputStyle, backgroundColor: "var(--bg-panel)", fontSize: 11, opacity: reqConfig?.capabilities?.supportsTemperature === false ? 0.45 : 1 }}
                      />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "10px", color: "var(--text-secondary)" }} title={reqConfig?.capabilities?.supportsTopP === false ? reqConfig.capabilities.disabledReason : undefined}>
                      <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        Top P
                        {overrideTopP !== (reqConfig?.topP != null ? String(reqConfig.topP) : "") && overrideTopP !== "" && <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--signal-fork)" }} />}
                      </span>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        max="1"
                        disabled={reqConfig?.capabilities?.supportsTopP === false}
                        value={overrideTopP}
                        onChange={(e) => setOverrideTopP(e.target.value)}
                        placeholder={reqConfig?.capabilities?.supportsTopP === false ? "disabled by API" : "default"}
                        style={{ ...inputStyle, backgroundColor: "var(--bg-panel)", fontSize: 11, opacity: reqConfig?.capabilities?.supportsTopP === false ? 0.45 : 1 }}
                      />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "10px", color: "var(--text-secondary)" }}>
                      <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        Max Tokens {reqConfig?.maxTokensField ? `(${reqConfig.maxTokensField})` : ""}
                        {overrideMaxTokens !== (reqConfig?.maxTokens != null ? String(reqConfig.maxTokens) : "") && overrideMaxTokens !== "" && <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--signal-fork)" }} />}
                      </span>
                      <input
                        type="number"
                        min="1"
                        value={overrideMaxTokens}
                        onChange={(e) => setOverrideMaxTokens(e.target.value)}
                        placeholder="default"
                        style={{ ...inputStyle, backgroundColor: "var(--bg-panel)", fontSize: 11 }}
                      />
                    </label>
                    {(reqConfig?.capabilities?.supportsReasoningEffort !== false) && (
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "10px", color: "var(--text-secondary)" }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          Reasoning Effort
                          {overrideEffort !== (reqConfig?.reasoningEffort ?? "") && overrideEffort !== "" && <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--signal-fork)" }} />}
                        </span>
                        <select
                          value={overrideEffort}
                          onChange={(e) => setOverrideEffort(e.target.value)}
                          style={{ ...inputStyle, backgroundColor: "var(--bg-panel)", fontSize: 11 }}
                        >
                          <option value="">default</option>
                          <option value="none">none</option>
                          <option value="low">low</option>
                          <option value="medium">medium</option>
                          <option value="high">high</option>
                          <option value="xhigh">xhigh</option>
                        </select>
                      </label>
                    )}
                    {reqConfig?.capabilities?.supportsThinkingBudget && (
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "10px", color: "var(--text-secondary)" }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          Thinking Budget
                          {overrideThinking !== (reqConfig?.thinkingBudget != null ? String(reqConfig.thinkingBudget) : "") && overrideThinking !== "" && <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--signal-fork)" }} />}
                        </span>
                        <input
                          type="number"
                          min="0"
                          value={overrideThinking}
                          onChange={(e) => setOverrideThinking(e.target.value)}
                          placeholder="budget tokens"
                          style={{ ...inputStyle, backgroundColor: "var(--bg-panel)", fontSize: 11 }}
                        />
                      </label>
                    )}
                    {(reqConfig?.capabilities?.supportsVerbosity !== false) && (
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "10px", color: "var(--text-secondary)" }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          Verbosity
                          {overrideVerbosity !== (reqConfig?.verbosity ?? "") && overrideVerbosity !== "" && <span style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--signal-fork)" }} />}
                        </span>
                        <select
                          value={overrideVerbosity}
                          onChange={(e) => setOverrideVerbosity(e.target.value)}
                          style={{ ...inputStyle, backgroundColor: "var(--bg-panel)", fontSize: 11 }}
                        >
                          <option value="">default</option>
                          <option value="low">low</option>
                          <option value="medium">medium</option>
                          <option value="high">high</option>
                        </select>
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}

            {executionMode === "fork" && !manualOnly && (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "8px 10px", background: "var(--bg-surface)", border: "1px solid var(--border-hairline)", borderRadius: "6px" }}>
                <div style={{ fontSize: "10px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                  Replay Determinism Options
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: "var(--text-secondary)", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={skipTransientErrors}
                    onChange={(e) => setSkipTransientErrors(e.target.checked)}
                    style={{ accentColor: "var(--signal-fork)" }}
                  />
                  <span>Skip transient HTTP errors (429 / 502 / 503 / 529) when a retry follows</span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: "var(--text-secondary)", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={fastForwardSleeps}
                    onChange={(e) => setFastForwardSleeps(e.target.checked)}
                    style={{ accentColor: "var(--signal-fork)" }}
                  />
                  <span>Fast-forward sleep backoffs to 0ms during replay</span>
                </label>
              </div>
            )}

            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input
                type="checkbox"
                id="manual-mode-chk"
                checked={manualOnly}
                onChange={(e) => setManualOnly(e.target.checked)}
                style={{ accentColor: "var(--cta-primary-bg)" }}
              />
              <label htmlFor="manual-mode-chk" style={{ fontSize: "12px", color: "var(--text-secondary)", cursor: "pointer" }}>
                Generate Fork ID only (manual terminal resume)
              </label>
            </div>

            {error && (
              <div style={{ color: "var(--signal-error)", fontSize: "12px", backgroundColor: "var(--accent-alert-bg)", border: "1px solid rgba(239,68,68,0.3)", borderRadius: "6px", padding: "8px 10px" }}>
                {error}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
              <button type="button" onClick={onClose} className="btn">
                Cancel
              </button>
              <button type="submit" disabled={loading} className="btn-primary-cta">
                {loading
                  ? "Launching..."
                  : manualOnly
                    ? "Generate Fork ID"
                    : executionMode === "record"
                      ? "● Record & Resume"
                      : "⑂ Replay Cache & Fork"}
              </button>
            </div>
          </form>
        )}
        <HumanInputModal api={api} runId={activeRunId} />
      </div>
    </div>
  );
}
