import { useState, useEffect } from "react";
import type { Api } from "./api";

export interface ProjectConfigModalProps {
  api: Api;
  projectId?: string;
  onClose: () => void;
}

export function ProjectConfigModal({ api, projectId, onClose }: ProjectConfigModalProps): JSX.Element {
  const [configContent, setConfigContent] = useState("");
  const [activeCommand, setActiveCommand] = useState<string | null>(null);
  const [resolvedRoot, setResolvedRoot] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setConfigContent("");
    setActiveCommand(null);
    async function load() {
      try {
        const res = await api.getProjectConfig(projectId);
        if (!cancelled) {
          if (res?.projectRoot) setResolvedRoot(res.projectRoot);
          if (res?.config) {
            if (res.config.command && Array.isArray(res.config.command)) {
              setActiveCommand(res.config.command.join(" "));
              setConfigContent(
                `version: "1"\ncommand:\n${res.config.command.map((c: string) => `  - "${c}"`).join("\n")}\n`
              );
            }
          }
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [api, projectId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMessage(null);

    const trimmed = configContent.trim();
    if (!trimmed) {
      setStatusMessage({ text: "Please enter a command or paste aerograph.project.yaml content.", type: "error" });
      setSaving(false);
      return;
    }

    try {
      let payload: { command?: string[]; yamlContent?: string; projectId?: string; projectRoot?: string };
      if (trimmed.includes("command:") || trimmed.includes("version:") || trimmed.includes("\n")) {
        payload = { yamlContent: trimmed, projectId, projectRoot: resolvedRoot ?? undefined };
      } else {
        payload = { command: trimmed.split(/\s+/), projectId, projectRoot: resolvedRoot ?? undefined };
      }

      const res = await api.saveProjectConfig(payload);
      setStatusMessage({ text: `✓ Configuration saved and bound to project (${res.path || ".aerograph"})`, type: "success" });
      const refreshed = await api.getProjectConfig(projectId);
      if (refreshed?.config?.command) {
        setActiveCommand(Array.isArray(refreshed.config.command) ? refreshed.config.command.join(" ") : String(refreshed.config.command));
      }
    } catch (err: any) {
      setStatusMessage({ text: err.message || "Failed to save project configuration.", type: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleSetPreset = (cmd: string) => {
    const parts = cmd.trim().split(/\s+/);
    setConfigContent(
      `version: "1"\ncommand:\n${parts.map((c) => `  - "${c}"`).join("\n")}\n`
    );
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
        zIndex: 10000,
        backdropFilter: "blur(4px)"
      }}
      onClick={onClose}
    >
      <div
        style={{
          backgroundColor: "var(--bg-panel)",
          border: "1px solid var(--border-strong)",
          borderRadius: "10px",
          width: "560px",
          maxWidth: "92vw",
          padding: "22px",
          boxShadow: "var(--shadow-md)",
          color: "var(--text-primary)",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
          fontFamily: "var(--font-sans)"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 600, color: "var(--text-primary)" }}>
              Project Agent Configuration {projectId ? `· ${projectId}` : ""}
            </h3>
            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "3px" }}>
              {resolvedRoot ? `Root: ${resolvedRoot}` : "Configure or paste your agent execution command."}
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: "16px",
              padding: "2px 4px"
            }}
          >
            ✕
          </button>
        </div>

        {/* Current status pill */}
        <div
          style={{
            padding: "9px 12px",
            backgroundColor: "var(--bg-surface)",
            border: `1px solid ${activeCommand ? "rgba(16, 185, 129, 0.35)" : "rgba(245, 158, 11, 0.35)"}`,
            borderRadius: "6px",
            fontSize: "12px",
            display: "flex",
            alignItems: "center",
            gap: "8px"
          }}
        >
          <span style={{ color: activeCommand ? "var(--signal-cached)" : "var(--signal-fork)", fontSize: "10px" }}>●</span>
          {activeCommand ? (
            <span style={{ color: "var(--text-secondary)" }}>
              Active Command: <code style={{ color: "var(--text-primary)" }}>{activeCommand}</code>
            </span>
          ) : (
            <span style={{ color: "var(--signal-fork)" }}>No agent command bound to project yet</span>
          )}
        </div>

        {/* Quick Presets */}
        <div>
          <div style={{ fontSize: "10px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
            Quick Presets
          </div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {[
              { label: "Python Example", cmd: "python examples/openrouter-langgraph-py/agent.py" },
              { label: "uv run", cmd: "uv run agent.py" },
              { label: "npm start", cmd: "npm run start" },
              { label: "npx tsx", cmd: "npx tsx agent.ts" }
            ].map((p) => (
              <button
                key={p.cmd}
                type="button"
                onClick={() => handleSetPreset(p.cmd)}
                className="btn"
                style={{ fontSize: "11px", padding: "4px 8px" }}
              >
                <span style={{ color: "var(--text-muted)" }}>{p.label}:</span>
                <code>{p.cmd}</code>
              </button>
            ))}
          </div>
        </div>

        {/* Form */}
        <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <div>
            <label style={{ display: "block", fontSize: "12px", fontWeight: 500, marginBottom: "6px", color: "var(--text-primary)" }}>
              Agent Command or aerograph.project.yaml:
            </label>
            <textarea
              value={configContent}
              onChange={(e) => setConfigContent(e.target.value)}
              placeholder={`Enter command or paste YAML:\n\nuv run agent.py\n\n# OR paste YAML content:\nversion: "1"\ncommand:\n  - uv\n  - run\n  - agent.py`}
              rows={7}
              style={{
                width: "100%",
                backgroundColor: "var(--bg-surface)",
                border: "1px solid var(--border-hairline)",
                borderRadius: "6px",
                padding: "10px 12px",
                color: "var(--text-primary)",
                fontSize: "12px",
                fontFamily: "var(--font-mono)",
                resize: "vertical",
                boxSizing: "border-box",
                lineHeight: "1.45",
                outline: "none"
              }}
            />
            <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>
              Enter a single line (e.g. <code>uv run agent.py</code>) or full YAML. Stored in <code>.aerograph/aerograph.project.yaml</code>.
            </div>
          </div>

          {statusMessage && (
            <div
              style={{
                fontSize: "12px",
                color: statusMessage.type === "success" ? "var(--signal-cached)" : "var(--signal-error)",
                padding: "8px 12px",
                borderRadius: "6px",
                backgroundColor: "var(--bg-surface)",
                border: `1px solid ${statusMessage.type === "success" ? "rgba(16, 185, 129, 0.35)" : "rgba(239, 68, 68, 0.35)"}`
              }}
            >
              {statusMessage.text}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
            <button type="button" onClick={onClose} className="btn">
              Close
            </button>
            <button type="submit" disabled={saving || loading} className="btn-primary-cta">
              {saving ? "Saving..." : "Save & Bind to Project"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
