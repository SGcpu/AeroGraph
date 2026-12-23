#!/usr/bin/env node

import { Command } from "commander";
import readline from "readline";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { renderAereplBanner } from "./aerorepl-banner.js";
import yaml from "js-yaml";
import { AereplClient, SessionInfo } from "./client.js";
import { runUpCommand } from "./up.js";
import {
  loadProjectConfig,
  saveProjectConfig,
  saveYamlAutoDetect,
  findReplayPolicyPath,
  detectVirtualEnv,
  AerographProjectConfig
} from "./config.js";
import {
  c,
  padRightVisible,
  padLeftVisible,
  fmtDuration,
  fmtDurationCompact,
  fmtClockTime,
  fmtNum,
  resolveWebUiUrl,
  formatUsd,
  estimateQuickSavedUsd,
  estimateStatsCosts,
  renderStackedBar,
  buildSdkConfigSnippet,
  extractSilentFailures
} from "./format.js";

function getInstalledAeroreplVersion(): string {
  try {
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = path.dirname(__filename);
    const bundleMetaPath = path.resolve(__dirname, "bundle-meta.json");
    if (fs.existsSync(bundleMetaPath)) {
      const meta = JSON.parse(fs.readFileSync(bundleMetaPath, "utf-8"));
      if (meta?.aeroreplVersion && meta?.studioVersion) {
        return `${String(meta.aeroreplVersion).trim()} (bundled in @aerograph/studio ${String(meta.studioVersion).trim()})`;
      }
    }
    const pkgPath = path.resolve(__dirname, "..", "package.json");
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    if (typeof parsed.version === "string" && parsed.version.trim()) {
      return parsed.version.trim().replace(/^v/, "");
    }
  } catch {
    // fallback
  }
  return "0.5.5";
}

function formatModeBadge(mode: string): string {
  if (mode === "replay") return `${c.green}REPLAY${c.reset}`;
  if (mode === "fork") return `${c.amber}FORK${c.reset}`;
  return `${c.dim}RECORD${c.reset}`;
}

function formatStatusBadge(status: string): string {
  if (status === "completed") return `${c.green}✓ completed${c.reset}`;
  if (status === "running" || status === "pending") return `${c.amber}● ${status}${c.reset}`;
  return `${c.red}✕ ${status}${c.reset}`;
}

function getProjectConfig(): AerographProjectConfig {
  try {
    return loadProjectConfig();
  } catch {
    return {
      version: "1.0.0",
      command: [],
      projectRoot: process.cwd()
    };
  }
}

function formatSpanConfigText(spanId: string, cfg: any): string {
  if (!cfg || !cfg.available) {
    return `${c.dim}No recorded HTTP LLM request config found for span ${spanId}.${c.reset}`;
  }
  const lines = [
    `${c.bold}Span Inference Config${c.reset} ${c.dim}(${spanId})${c.reset}`,
    `  ${c.dim}Dialect:${c.reset}          ${c.white}${cfg.dialect || "unknown"}${c.reset}`,
    `  ${c.dim}Model:${c.reset}            ${c.amber}${cfg.model || "—"}${c.reset}`,
    `  ${c.dim}Temperature:${c.reset}      ${cfg.temperature ?? "—"}`,
    `  ${c.dim}Top P:${c.reset}            ${cfg.topP ?? "—"}`,
    `  ${c.dim}Max Tokens:${c.reset}       ${cfg.maxTokens ?? "—"}${cfg.maxTokensField ? ` ${c.dim}(${cfg.maxTokensField})${c.reset}` : ""}`,
    `  ${c.dim}Reasoning Effort:${c.reset} ${cfg.reasoningEffort ?? "—"}`,
    `  ${c.dim}Thinking Budget:${c.reset}  ${cfg.thinkingBudget ?? "—"}`,
    `  ${c.dim}Verbosity:${c.reset}        ${cfg.verbosity ?? "—"}`
  ];
  const caps = cfg.capabilities;
  if (caps) {
    const guards: string[] = [];
    if (caps.supportsTemperature === false) guards.push("temperature disabled");
    if (caps.supportsTopP === false) guards.push("top_p disabled");
    if (caps.supportsVerbosity === false) guards.push("verbosity skipped");
    if (caps.supportsReasoningEffort === false) guards.push("reasoning_effort unsupported");
    if (caps.supportsThinkingBudget) guards.push("thinking_budget supported");
    if (guards.length > 0) {
      lines.push(`  ${c.dim}Capabilities:${c.reset}     ${c.amber}${guards.join(" · ")}${c.reset}`);
    }
    if (caps.disabledReason) {
      lines.push(`  ${c.dim}API Guard:${c.reset}        ${c.amber}${caps.disabledReason}${c.reset}`);
    }
  }
  return lines.join("\n");
}

function formatTraceStatsText(traceId: string, stats: any, analysis: any, events: any[]): string {
  const mode = stats?.executionMode ?? "record";
  const modeLabel =
    mode === "replay"
      ? `${c.green}▶ STRICT REPLAY${c.reset}`
      : mode === "fork"
      ? `${c.amber}⑂ FORK & RESUME${c.reset}`
      : `${c.white}● RECORD RUN${c.reset}`;
  const savingsStr =
    stats?.savingsPercentage != null && stats.savingsPercentage > 0
      ? `${c.green}${stats.savingsPercentage}% saved by cache${c.reset}`
      : mode === "replay"
      ? `${c.green}100% cached ($0.00)${c.reset}`
      : `${c.dim}live network${c.reset}`;

  const lines: string[] = [
    `${c.bold}Trace Analytics${c.reset}  ${c.white}${traceId}${c.reset}`,
    `${c.dim}${"─".repeat(68)}${c.reset}`,
    `  ${modeLabel}   ${savingsStr}`
  ];

  const rs = analysis?.routingSummary;
  if (rs && (rs.cacheHits > 0 || rs.liveCalls > 0)) {
    lines.push(
      `  ${c.dim}Proxy Routing:${c.reset}  ${c.green}✓ ${rs.cacheHits} cache${c.reset}  ·  ${rs.liveCalls} live` +
        (rs.unclassifiedWarnings > 0 ? `  ·  ${c.amber}⚠ ${rs.unclassifiedWarnings} unclassified${c.reset}` : "")
    );
  }

  const failures = extractSilentFailures(events || [], analysis || null);
  if (failures.length > 0) {
    lines.push("");
    lines.push(`  ${c.red}${c.bold}⚠ Silent Failure Callouts (${failures.length})${c.reset}`);
    for (const f of failures.slice(0, 8)) {
      lines.push(
        `    ${c.red}[${f.kind}]${c.reset} ${f.message}${f.spanId ? ` ${c.dim}(${f.spanId})${c.reset}` : ""}`
      );
    }
  }

  const liveIn = mode === "record" ? (stats?.totalInputTokens ?? 0) : (stats?.liveInputTokens ?? 0);
  const kvCached = Math.min(liveIn, stats?.promptCacheHitTokens ?? 0);
  const uncachedIn = Math.max(0, liveIn - kvCached);
  const liveOut = mode === "record" ? (stats?.totalOutputTokens ?? 0) : (stats?.liveOutputTokens ?? 0);
  const reasoning = stats?.totalReasoningTokens ?? 0;
  const visibleOut = Math.max(0, liveOut - Math.min(liveOut, reasoning));
  const replaySaved = mode === "record" ? 0 : (stats?.cachedTotalTokens ?? 0);
  const bar = renderStackedBar([
    { label: "Live In", value: uncachedIn, color: c.dim },
    { label: "KV Cache", value: kvCached, color: c.green },
    { label: "Output", value: visibleOut, color: c.silver },
    { label: "Reasoning", value: reasoning, color: c.amber },
    { label: "Replay Saved", value: replaySaved, color: c.green }
  ]);

  const costs = estimateStatsCosts(stats);
  const wallMs =
    stats?.rootSpanDurationMs != null
      ? stats.rootSpanDurationMs
      : stats?.traceStartedAt && stats?.traceEndedAt
      ? Math.max(0, new Date(stats.traceEndedAt).getTime() - new Date(stats.traceStartedAt).getTime())
      : null;

  lines.push("");
  lines.push(`  ${c.bold}Token Distribution${c.reset}`);
  lines.push(`  ${bar}`);
  lines.push(
    `  ${c.dim}In:${c.reset} ${fmtNum(stats?.totalInputTokens)}  ` +
      `${c.dim}Out:${c.reset} ${fmtNum(stats?.totalOutputTokens)}  ` +
      `${c.dim}Total:${c.reset} ${c.bold}${fmtNum(stats?.totalTokens)}${c.reset}  ` +
      `${c.dim}KV Hit:${c.reset} ${stats?.promptCacheHitRate != null ? `${c.green}${stats.promptCacheHitRate}%${c.reset}` : "—"}  ` +
      `${c.dim}Reasoning:${c.reset} ${reasoning > 0 ? `${c.amber}${fmtNum(reasoning)}${c.reset}` : "—"}`
  );
  lines.push(
    `  ${c.dim}Est. Live:${c.reset} ${formatUsd(costs.liveUsd)}   ` +
      `${c.dim}Saved:${c.reset} ${costs.savedUsd != null && costs.savedUsd > 0 ? `${c.green}${formatUsd(costs.savedUsd)}${c.reset}` : formatUsd(costs.savedUsd)}   ` +
      `${c.dim}Duration:${c.reset} ${fmtDuration(stats?.totalDurationMs)}   ` +
      `${c.dim}Wall:${c.reset} ${fmtDuration(wallMs)}`
  );

  if (Array.isArray(stats?.modelBreakdown) && stats.modelBreakdown.length > 0) {
    lines.push("");
    lines.push(
      `  ${c.dim}${padRightVisible("MODEL", 26)} ${padRightVisible("SOURCE", 8)} ${padLeftVisible("SPANS", 5)} ${padLeftVisible("IN", 7)} ${padLeftVisible("OUT", 7)} ${padLeftVisible("TOTAL", 8)}${c.reset}`
    );
    lines.push(`  ${c.dim}${"─".repeat(66)}${c.reset}`);
    for (const m of stats.modelBreakdown) {
      const src =
        m.cachedTokens > 0 && !m.liveTokens
          ? `${c.green}cached${c.reset}`
          : m.liveTokens > 0 && m.cachedTokens > 0
          ? `${c.amber}mixed${c.reset}`
          : `${c.dim}live${c.reset}`;
      lines.push(
        `  ${padRightVisible(String(m.modelName).slice(0, 25), 26)} ${padRightVisible(src, 8)} ${padLeftVisible(String(m.spanCount), 5)} ${padLeftVisible(fmtNum(m.inputTokens), 7)} ${padLeftVisible(fmtNum(m.outputTokens), 7)} ${padLeftVisible(fmtNum(m.totalTokens), 8)}`
      );
    }
  }
  return lines.join("\n");
}

function formatDiffResultText(traceA: string, traceB: string, diff: any, sdkLang?: string): string {
  const lines: string[] = [
    `${c.bold}Trace Diff:${c.reset} ${c.white}${traceA}${c.reset} ${c.dim}→${c.reset} ${c.amber}${traceB}${c.reset}`,
    `${c.dim}${"─".repeat(68)}${c.reset}`
  ];

  const changedCount = Array.isArray(diff?.changed) ? diff.changed.length : 0;
  if (changedCount === 0) {
    lines.push(`  ${c.green}✓ Identical traces (0 span differences)${c.reset}`);
  } else {
    const forkPt = diff?.divergence?.forkPointSpanId;
    lines.push(
      `  ${c.amber}⑂ ${changedCount} span change${changedCount === 1 ? "" : "s"}${c.reset}` +
        (forkPt ? ` ${c.dim}(diverges at ${forkPt})${c.reset}` : "")
    );
  }

  if (Array.isArray(diff?.configDiff) && diff.configDiff.length > 0) {
    const formatted = diff.configDiff
      .map((d: any) => `${c.dim}${d.param}:${c.reset} ${d.from ?? "default"} ${c.amber}→${c.reset} ${c.bold}${d.to ?? "stripped"}${c.reset}`)
      .join("  ·  ");
    lines.push(`  ${c.bold}Config Diff:${c.reset} ${formatted}`);
  }

  if (diff?.statsDelta) {
    const td = diff.statsDelta.totalTokensDelta ?? 0;
    const dd = diff.statsDelta.durationDeltaMs ?? 0;
    const tdColor = td < 0 ? c.green : td > 0 ? c.red : c.dim;
    const ddColor = dd < 0 ? c.green : c.dim;
    const saveNote =
      diff.statsDelta.savingsPercentageB != null
        ? `  ·  ${c.green}${diff.statsDelta.savingsPercentageB}% saved by cache${c.reset}`
        : "";
    lines.push(
      `  ${c.bold}Tokens Δ:${c.reset}    ${tdColor}${td > 0 ? `+${td}` : td} tok${c.reset}   ` +
        `${c.bold}Duration Δ:${c.reset} ${ddColor}${dd > 0 ? `+${fmtDuration(dd)}` : fmtDuration(dd)}${c.reset}${saveNote}`
    );
  }

  if (diff?.loopDelta) {
    if (diff.loopDelta.resolved) {
      lines.push(`  ${c.green}✓ Resolved ${diff.loopDelta.aLoopCount} loop(s)${c.reset}`);
    } else if (diff.loopDelta.bLoopCount > diff.loopDelta.aLoopCount) {
      lines.push(
        `  ${c.red}⚠ Introduced ${diff.loopDelta.bLoopCount - diff.loopDelta.aLoopCount} new loop(s)${c.reset}`
      );
    }
  }

  if (sdkLang && diff?.appliedInferenceOverrides) {
    const lang = sdkLang === "ts" || sdkLang === "typescript" ? "ts" : "python";
    lines.push("");
    lines.push(`  ${c.bold}Winning SDK Config (${lang}):${c.reset}`);
    const snippet = buildSdkConfigSnippet(diff.appliedInferenceOverrides, lang);
    for (const sLine of snippet.split("\n")) {
      lines.push(`    ${c.amber}${sLine}${c.reset}`);
    }
  } else if (diff?.appliedInferenceOverrides) {
    lines.push(`  ${c.dim}Tip: add --sdk python or --sdk ts to print copy-pasteable config kwargs.${c.reset}`);
  }

  return lines.join("\n");
}

export async function handleSessionCommand(
  input: string,
  session: SessionInfo,
  client: AereplClient
): Promise<string> {
  const trimmed = input.trim();

  if (trimmed === "/help" || trimmed === "?") {
    return [
      `${c.bold}Interactive Session Commands${c.reset}`,
      `  ${c.amber}Inspect${c.reset}`,
      `    ${c.white}/spans${c.reset}                              List spans with duration, tokens & cache/override badges`,
      `    ${c.white}/step${c.reset}                               Advance to the next span`,
      `    ${c.white}/inspect <spanId>${c.reset}                   Print full JSON payload for a span`,
      `    ${c.white}/config <spanId>${c.reset}                    Inspect detected dialect & baseline inference params`,
      `  ${c.amber}Diagnostics${c.reset}`,
      `    ${c.white}/stats${c.reset}                              Show token distribution, cache hit %, cost & timing`,
      `    ${c.white}/failures${c.reset}                           List silent failures, orphan tools & loop warnings`,
      `  ${c.amber}Replay & Fork${c.reset}`,
      `    ${c.white}/override <spanId> <text|@file>${c.reset}     Override prompt text before forking`,
      `    ${c.white}/rewind <N>${c.reset}                         Rewind N steps and branch a new trace`,
      `    ${c.white}/fork <spanId> [flags] [prompt]${c.reset}     Fork & resume (--model --temp --max-tokens --scope ...)`,
      `  ${c.amber}Session${c.reset}`,
      `    ${c.white}/quit${c.reset}                               Exit the interactive REPL`
    ].join("\n");
  }

  if (trimmed === "/spans") {
    const trace = await client.getTrace(session.traceId);
    const evts = trace?.events || [];
    if (evts.length === 0) {
      return `${c.dim}No spans recorded yet in trace ${session.traceId}.${c.reset}`;
    }
    const lines = [`${c.bold}Spans in ${c.white}${session.traceId}${c.reset}${c.bold}:${c.reset}`];
    evts.forEach((ev: any, idx: number) => {
      const tags: string[] = [];
      if ((session as any).overrides?.[ev.spanId] || ev.overridden) tags.push(`${c.amber}OVR${c.reset}`);
      if (ev.replaySource === "cache") tags.push(`${c.green}CACHE${c.reset}`);
      else if (ev.replaySource === "live") tags.push(`${c.dim}LIVE${c.reset}`);
      if (ev.transientRetry) tags.push(`${c.amber}RETRY${c.reset}`);
      if (ev.toolSchemaDrift) tags.push(`${c.amber}DRIFT${c.reset}`);
      if (ev.status === "error") tags.push(`${c.red}ERR${c.reset}`);
      const dur = ev.durationMs != null ? fmtDurationCompact(ev.durationMs) : "";
      const tok = ev.payload?.usage?.totalTokens != null ? `${ev.payload.usage.totalTokens}tok` : "";
      const metaStr = [dur, tok].filter(Boolean).join(" ");
      const previewRaw = ev.title || ev.payload?.text || ev.payload?.query || "";
      const preview = String(previewRaw).replace(/\s+/g, " ").slice(0, 38);
      const badgeStr = tags.length > 0 ? ` [${tags.join(" ")}]` : "";
      lines.push(
        `  ${c.dim}#${String(idx + 1).padEnd(2)}${c.reset} ${padRightVisible(`[${ev.kind}]`, 13)} ${padRightVisible(ev.spanId, 24)} ${padLeftVisible(metaStr, 13)}${badgeStr}  ${c.dim}${preview}${c.reset}`
      );
    });
    return lines.join("\n");
  }

  if (trimmed === "/stats") {
    const [stats, analysis, trace] = await Promise.all([
      client.getStats(session.traceId),
      client.getAnalysis(session.traceId).catch(() => null),
      client.getTrace(session.traceId).catch(() => ({ events: [] }))
    ]);
    return formatTraceStatsText(session.traceId, stats, analysis, trace?.events || []);
  }

  if (trimmed === "/failures") {
    const [analysis, trace] = await Promise.all([
      client.getAnalysis(session.traceId).catch(() => null),
      client.getTrace(session.traceId).catch(() => ({ events: [] }))
    ]);
    const failures = extractSilentFailures(trace?.events || [], analysis);
    if (failures.length === 0) {
      return `${c.green}✓ No silent failures, orphan tool calls, or loops detected.${c.reset}`;
    }
    const lines = [`${c.red}${c.bold}Silent Failures & Warnings (${failures.length})${c.reset}`];
    for (const f of failures) {
      lines.push(
        `  ${c.red}[${f.kind}]${c.reset} ${f.message}${f.spanId ? ` ${c.dim}→ /inspect ${f.spanId}${c.reset}` : ""}`
      );
    }
    return lines.join("\n");
  }

  if (trimmed.startsWith("/config")) {
    const parts = trimmed.split(/\s+/);
    const spanId = parts[1];
    if (!spanId) return "Error: /config requires <spanId>";
    const cfg = await client.getSpanRequestConfig(session.traceId, spanId);
    return formatSpanConfigText(spanId, cfg);
  }

  if (trimmed === "/step") {
    const result = await client.stepSession(session.sessionId);
    session.currentStep = result.step;
    if (!result.spanSummary) {
      const runStatus = (session as any).runStatus;
      if (runStatus === "failed" || runStatus === "crashed") {
        return `${c.amber}Step ${result.step}:${c.reset} No further spans (Run ${session.runId} ended with status '${runStatus}')`;
      }
      return `${c.dim}Step ${result.step}: End of trace. Type /quit, /stats, or /fork <spanId>.${c.reset}`;
    }
    const statusColor = result.spanSummary.status === "error" ? c.red : c.green;
    return `${c.bold}Step ${result.step}:${c.reset} ${c.silver}[${result.spanSummary.kind}]${c.reset} ${c.bold}${result.spanSummary.spanId}${c.reset} ${statusColor}(${
      result.spanSummary.status || "ok"
    })${c.reset}  ${c.dim}→ /inspect ${result.spanSummary.spanId} | /config ${result.spanSummary.spanId}${c.reset}`;
  }

  if (trimmed.startsWith("/inspect")) {
    const parts = trimmed.split(/\s+/);
    const spanId = parts[1];
    if (!spanId) return "Error: /inspect requires <spanId>";
    const event = await client.inspectSpan(session.traceId, spanId);
    if (!event) return `Span ${spanId} not found in trace ${session.traceId}`;

    const activeOverride = (session as any).overrides?.[spanId];
    if (activeOverride) {
      const promptText =
        typeof activeOverride === "string"
          ? activeOverride
          : activeOverride.promptText || activeOverride.payload?.text || JSON.stringify(activeOverride);

      const enrichedEvent: any = {
        ...event,
        override: { active: true, promptText }
      };
      if (enrichedEvent.payload && typeof enrichedEvent.payload === "object") {
        enrichedEvent.payload = {
          ...enrichedEvent.payload,
          text: promptText,
          _originalText: (event.payload as any)?.text
        };
      }
      return JSON.stringify(enrichedEvent, null, 2);
    }

    return JSON.stringify(event, null, 2);
  }

  if (trimmed.startsWith("/override")) {
    const match = trimmed.match(/^\/override\s+(\S+)(?:\s+([\s\S]+))?$/);
    if (!match) return "Error: /override requires <spanId> [json|text|@file]";
    const [, spanId, rawArg] = match;
    const cleanArg = (rawArg || "").trim();

    if (!cleanArg) {
      return 'Error: /override requires a replacement prompt text or JSON. Example: /override s_123 "new prompt text" or /override s_123 @file.json';
    }

    let value: any;
    if (cleanArg.startsWith("@") || cleanArg.startsWith("--file ")) {
      const filePath = cleanArg.startsWith("@") ? cleanArg.slice(1).trim() : cleanArg.replace(/^--file\s+/, "").trim();
      try {
        const fileContent = fs.readFileSync(path.resolve(filePath), "utf-8").trim();
        try {
          value = JSON.parse(fileContent);
        } catch {
          value = fileContent;
        }
      } catch (fErr: any) {
        return `Error reading file '${filePath}': ${fErr.message}`;
      }
    } else {
      try {
        value = JSON.parse(cleanArg);
      } catch {
        value = cleanArg;
      }
    }

    if (value && typeof value === "object") {
      if (value.payload?.text) value = { promptText: value.payload.text };
      else if (value.text) value = { promptText: value.text };
      else if (value.promptText) value = { promptText: value.promptText };
    } else if (typeof value === "string") {
      value = { promptText: value };
    }

    const result = await client.overrideSpan(session.sessionId, spanId, value);
    (session as any).overrides = (session as any).overrides || {};
    (session as any).overrides[spanId] = value;
    const preview = typeof value === "object" ? value.promptText || JSON.stringify(value) : String(value);
    return `${c.green}✓${c.reset} Overridden span ${result.spanId}: "${preview.slice(0, 80)}${preview.length > 80 ? "..." : ""}"`;
  }

  if (trimmed.startsWith("/rewind")) {
    const parts = trimmed.split(/\s+/);
    const steps = parts[1] ? parseInt(parts[1], 10) : 1;
    const result = await client.rewindSession(session.sessionId, steps);
    session.traceId = result.newTraceId;
    session.currentStep = result.currentStep;
    return `Rewound to step ${result.currentStep}. New trace ID: ${result.newTraceId}`;
  }

  if (trimmed.startsWith("/fork")) {
    const rest = trimmed.slice("/fork".length).trim();
    const tokens = rest.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
    const spanId = tokens.shift();
    if (!spanId) return "Error: /fork requires <spanId> [flags] [optional new prompt]";
    const inf: Record<string, any> = {};
    const promptParts: string[] = [];
    let skipTransientErrors = false;
    let fastForwardSleeps = false;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === "--model" && tokens[i + 1]) inf.model = tokens[++i].replace(/^["']|["']$/g, "");
      else if (tok === "--temp" && tokens[i + 1]) inf.temperature = Number(tokens[++i]);
      else if (tok === "--top-p" && tokens[i + 1]) inf.topP = Number(tokens[++i]);
      else if (tok === "--max-tokens" && tokens[i + 1]) inf.maxTokens = Number(tokens[++i]);
      else if (tok === "--reasoning-effort" && tokens[i + 1]) inf.reasoningEffort = tokens[++i];
      else if (tok === "--thinking-budget" && tokens[i + 1]) inf.thinkingBudget = Number(tokens[++i]);
      else if (tok === "--verbosity" && tokens[i + 1]) inf.verbosity = tokens[++i];
      else if (tok === "--scope" && tokens[i + 1]) inf.scope = tokens[++i];
      else if (tok === "--skip-transient-errors") skipTransientErrors = true;
      else if (tok === "--fast-forward-sleeps") fastForwardSleeps = true;
      else promptParts.push(tok);
    }
    const cleanInline = promptParts.join(" ").trim().replace(/^["']|["']$/g, "");
    if (cleanInline) {
      await client.overrideSpan(session.sessionId, spanId, { promptText: cleanInline });
      (session as any).overrides = (session as any).overrides || {};
      (session as any).overrides[spanId] = { promptText: cleanInline };
    }
    const promptOverride = (session as any).overrides?.[spanId];
    const promptText =
      typeof promptOverride === "string"
        ? promptOverride
        : promptOverride?.promptText || promptOverride?.payload?.text;
    const inferenceOverrides = Object.keys(inf).length > 0 ? { scope: "node_only", ...inf } : undefined;
    const config = getProjectConfig();
    const result = await client.forkFromSpan(
      session.traceId,
      spanId,
      promptText,
      config.projectRoot,
      config.command && config.command.length > 0 ? config.command : undefined,
      inferenceOverrides,
      { skipTransientErrors, fastForwardSleeps }
    );
    const webUrl = resolveWebUiUrl(client.collectorUrl);
    const noOverrideNote =
      !promptText && !inferenceOverrides
        ? `\n  ${c.amber}Note:${c.reset} No prompt or inference override set — forked with original config.`
        : `\n  ${c.dim}Override:${c.reset}    ${promptText ? `"${promptText.slice(0, 70)}${promptText.length > 70 ? "..." : ""}"` : "(prompt unchanged)"}` +
          (inferenceOverrides
            ? `\n  ${c.dim}Config:${c.reset}      ${Object.entries(inferenceOverrides).map(([k, v]) => `${k}=${v}`).join(" · ")}`
            : "");
    return (
      `${c.green}✓ Forked trace${c.reset} ${session.traceId} at ${c.bold}${spanId}${c.reset}` +
      noOverrideNote +
      `\n  Child Trace: ${c.amber}${result.childTraceId}${c.reset}` +
      `\n  Run ID:      ${c.bold}${result.runId}${c.reset} (${result.status})` +
      `\n  Next:        ${c.dim}aerorepl diff ${session.traceId} ${result.childTraceId}  |  ${webUrl}${c.reset}`
    );
  }

  return `${c.amber}Unknown command:${c.reset} ${trimmed}. Type ${c.white}/help${c.reset} to see available commands.`;
}

export async function renderLandingScreen(
  config: AerographProjectConfig,
  client: AereplClient
): Promise<void> {
  const version = getInstalledAeroreplVersion();
  console.log(renderAereplBanner(version));

  const collectorUrl = client.collectorUrl || config.collectorUrl || "http://127.0.0.1:4317";
  const orchestratorUrl = client.orchestratorUrl || config.orchestratorUrl || "http://127.0.0.1:4318";
  const webUrl = resolveWebUiUrl(collectorUrl);

  let collectorOnline = false;
  let orchestratorOnline = false;
  let recentRuns: any[] = [];

  try {
    const colRes = await fetch(`${collectorUrl}/v1/traces`, {
      signal: AbortSignal.timeout(600),
      headers: { Accept: "application/json" }
    });
    if (colRes.ok) collectorOnline = true;
  } catch {}

  try {
    const runs = await client.listRuns();
    orchestratorOnline = true;
    if (Array.isArray(runs)) {
      recentRuns = runs.slice(0, 3);
    }
  } catch {}

  const ext = process.platform === "win32" ? ".exe" : "";
  let binaryFound = false;
  try {
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = path.dirname(__filename);
    const possiblePaths = [
      process.env.AERO_REPLAY_CORE_BIN,
      path.resolve(process.cwd(), "packages", "replay-core", "bin", `aerograph-replay-core${ext}`),
      path.resolve(process.cwd(), "bin", `aerograph-replay-core${ext}`),
      path.resolve(__dirname, "..", "..", "replay-core", "bin", `aerograph-replay-core${ext}`),
      path.resolve(__dirname, "..", "..", "..", "packages", "replay-core", "bin", `aerograph-replay-core${ext}`)
    ].filter(Boolean) as string[];
    binaryFound = possiblePaths.some((p) => fs.existsSync(p));
  } catch {}

  const projectCmd =
    Array.isArray(config.command) && config.command.length > 0
      ? config.command.join(" ")
      : "Not configured (run 'aerorepl config set <cmd>')";

  const envInfo = detectVirtualEnv(config.projectRoot);
  const envDisplay = envInfo.virtualEnv
    ? `${c.green}● Detected${c.reset} (${envInfo.virtualEnv})`
    : `${c.amber}○ System PATH${c.reset} (no .venv/conda detected)`;

  const policyPath = findReplayPolicyPath(config.projectRoot);
  let policyDisplay = `${c.dim}○ None (create aerograph.replay.yaml)${c.reset}`;
  if (policyPath) {
    try {
      const raw = fs.readFileSync(policyPath, "utf-8");
      const parsed = yaml.load(raw) as any;
      const count = Array.isArray(parsed?.tools) ? parsed.tools.length : 0;
      const hasNorm = Boolean(parsed?.normalization);
      policyDisplay = `${c.green}● Loaded${c.reset}   (${count} rule${count === 1 ? "" : "s"}${hasNorm ? ", normalization on" : ""})`;
    } catch {
      policyDisplay = `${c.green}● Loaded${c.reset}   (${policyPath})`;
    }
  }

  console.log(`${c.bold}System Health:${c.reset}`);
  console.log(`${c.dim}  ────────────────────────────────────────────────────────────────────────${c.reset}`);
  console.log(
    `  ${c.dim}▸${c.reset} Collector:     ${collectorOnline ? `${c.green}● Online${c.reset}  (${collectorUrl})` : `${c.dim}○ Offline${c.reset} (${collectorUrl})`}`
  );
  console.log(
    `  ${c.dim}▸${c.reset} Orchestrator:  ${orchestratorOnline ? `${c.green}● Online${c.reset}  (${orchestratorUrl})` : `${c.dim}○ Offline${c.reset} (${orchestratorUrl})`}`
  );
  console.log(
    `  ${c.dim}▸${c.reset} Replay Proxy:  ${
      binaryFound
        ? `${c.green}● Ready${c.reset}   (aerograph-replay-core${ext})`
        : `${c.amber}◆ Auto-fetch${c.reset} (downloads & SHA-256 verifies on first run)`
    }`
  );
  console.log(`  ${c.dim}▸${c.reset} Python Env:    ${envDisplay}`);
  console.log(`  ${c.dim}▸${c.reset} Tool Policy:   ${policyDisplay}`);
  console.log(`  ${c.dim}▸${c.reset} Project Agent: ${c.white}${projectCmd}${c.reset}`);

  if (recentRuns.length > 0) {
    console.log(`\n${c.bold}Recent Executions:${c.reset}`);
    console.log(`${c.dim}  ────────────────────────────────────────────────────────────────────────${c.reset}`);
    for (const r of recentRuns) {
      const statusIcon = r.status === "completed" ? `${c.green}✓${c.reset}` : `${c.amber}!${c.reset}`;
      const modeBadge = formatModeBadge(r.mode);
      const dateStr = r.startedAt ? fmtClockTime(r.startedAt) : "";
      console.log(`  ${statusIcon} ${padRightVisible(r.runId, 18)} ${padRightVisible(modeBadge, 8)} ${c.dim}${r.command?.join(" ") || ""} (${dateStr})${c.reset}`);
    }
  }

  const latestRunId = recentRuns[0]?.runId || "<runId>";
  const latestTraceId = recentRuns[0]?.traceId || "<traceId>";
  if (!collectorOnline || !orchestratorOnline) {
    console.log(`\n${c.amber}Tip:${c.reset} Start all local services in one shot with ${c.white}aerorepl up${c.reset}.`);
  }

  console.log(`\n${c.bold}Quick Commands:${c.reset}`);
  console.log(`${c.dim}  ────────────────────────────────────────────────────────────────────────${c.reset}`);
  console.log(`  ${c.white}aerorepl up${c.reset}                                 Launch Collector, Orchestrator & Web UI`);
  console.log(`  ${c.white}aerorepl projects${c.reset}                           List project workspaces`);
  console.log(`  ${c.white}aerorepl traces [--errors|--loops|--forks]${c.reset}  List & filter traces with summary metrics`);
  console.log(`  ${c.white}aerorepl stats ${latestTraceId}${c.reset}              Token bar, cache hit %, cost & failures`);
  console.log(`  ${c.white}aerorepl config-span <traceId> <spanId>${c.reset}     Inspect dialect & baseline model params`);
  console.log(`  ${c.white}aerorepl record -w <cmd>${c.reset}                    Record interactively (handles input())`);
  console.log(`  ${c.white}aerorepl replay -w ${latestRunId}${c.reset}           Replay at $0.00 (--skip-transient-errors)`);
  console.log(`  ${c.white}aerorepl fork ${latestRunId} <spanId> --model ...${c.reset}  Fork with prompt or model override`);
  console.log(`  ${c.white}aerorepl diff ${latestTraceId} <childId> --sdk py${c.reset} Compare runs & export SDK config`);
  console.log(`  ${c.white}aerorepl session ${latestRunId}${c.reset}             Interactive REPL (/spans, /stats, /config)`);
  console.log(`  ${c.white}aerorepl delete <traceId>${c.reset}                   Delete a trace`);

  console.log(`\n${c.dim}Web UI:${c.reset}     ${c.amber}${webUrl}${c.reset}`);
  console.log(`${c.dim}Need help?${c.reset}  Run ${c.white}aerorepl --help${c.reset} for all options and examples.\n`);
}

export function createProgram(customClient?: AereplClient): Command {
  const config = getProjectConfig();
  const client =
    customClient ||
    new AereplClient(
      process.env.AEROGRAPH_ORCHESTRATOR_URL || config.orchestratorUrl,
      process.env.AEROGRAPH_COLLECTOR_URL || config.collectorUrl
    );
  const webUrl = resolveWebUiUrl(client.collectorUrl);

  const program = new Command();
  program
    .name("aerorepl")
    .description("Interactive CLI for AeroGraph deterministic replay, recording, analytics, and step inspection.")
    .version(getInstalledAeroreplVersion())
    .enablePositionalOptions()
    .action(async () => {
      await renderLandingScreen(config, client);
    });

  program.addHelpText(
    "after",
    `
${c.bold}Guided Examples:${c.reset}
  ${c.dim}# 1. Browse & filter traces (matches Web UI quick-filter pills)${c.reset}
  ${c.white}$ aerorepl traces -p test-workflows --forks${c.reset}
  ${c.white}$ aerorepl stats <traceId>${c.reset}
  ${c.white}$ aerorepl config-span <traceId> <spanId>${c.reset}

  ${c.dim}# 2. Record, replay (skip 429/503 retries & fast-forward sleeps), and fork${c.reset}
  ${c.white}$ aerorepl record -w python agent.py${c.reset}
  ${c.white}$ aerorepl replay -w <runId> --skip-transient-errors --fast-forward-sleeps${c.reset}
  ${c.white}$ aerorepl fork <runId> <spanId> --model gpt-5-mini --temp 0.2 -w${c.reset}

  ${c.dim}# 3. Diff parent vs fork and export winning SDK config${c.reset}
  ${c.white}$ aerorepl diff <parentTraceId> <childTraceId> --sdk python${c.reset}
  ${c.white}$ aerorepl session <runId>${c.reset}   ${c.dim}(/spans /stats /failures /config /override /fork)${c.reset}
`
  );

  function handleError(err: any) {
    console.error(`${c.red}Error:${c.reset} ${err.message || String(err)}`);
    process.exit(1);
  }

  async function promptLine(question: string): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise<string>((resolve) => {
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer);
      });
    });
  }

  async function watchRunUntilDone(runId: string): Promise<void> {
    const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    let frameIdx = 0;
    let lastHandledTurn: number | null = null;
    while (true) {
      const waitState = await client.getInputWait(runId);
      if (waitState.waiting && waitState.turn !== lastHandledTurn) {
        if (process.stdout.isTTY) process.stdout.write("\r\x1b[K");
        const turnNum: number = waitState.turn ?? 0;
        const promptLabel = waitState.prompt || `Enter input (Turn ${turnNum + 1}): `;
        const answer = await promptLine(`${c.amber}[Agent Input · Turn ${turnNum + 1}]${c.reset} ${promptLabel}`);
        await client.submitInput(runId, turnNum, answer);
        lastHandledTurn = turnNum;
      }

      const run = await client.getRun(runId);
      if (run.status !== "pending" && run.status !== "running") {
        if (process.stdout.isTTY) process.stdout.write("\r\x1b[K");
        console.log(`\n${formatStatusBadge(run.status)}  Run ${c.bold}${run.runId}${c.reset} (Trace: ${c.white}${run.traceId}${c.reset})`);
        if (run.errorMessage) {
          console.log(`${c.red}Error:${c.reset} ${run.errorMessage}`);
        }
        console.log(`${c.dim}Next:${c.reset}  aerorepl stats ${run.traceId}  |  aerorepl session ${run.runId}  |  ${webUrl}`);
        return;
      }
      if (process.stdout.isTTY) {
        const spinner = frames[frameIdx++ % frames.length];
        process.stdout.write(`\r${c.amber}${spinner}${c.reset} Running ${c.bold}${runId}${c.reset} (${run.status})...`);
      }
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  program
    .command("record [command...]")
    .description("Record an agent execution run (command optional if already configured)")
    .passThroughOptions()
    .option("--json", "Output response in JSON format")
    .option("-w, --watch", "Wait for run completion and print final status")
    .action(async (cmdArray: string[] | undefined, options: { json?: boolean; watch?: boolean }) => {
      try {
        let finalCommand = cmdArray;
        if (!finalCommand || finalCommand.length === 0) {
          const loaded = getProjectConfig();
          if (loaded.command && loaded.command.length > 0) {
            finalCommand = loaded.command;
          }
        }
        if (!finalCommand || finalCommand.length === 0) {
          throw new Error(
            "Missing agent command. Provide a command (e.g. aerorepl record -- uv run agent.py) or set default with 'aerorepl config set <command...>'."
          );
        }

        try {
          saveProjectConfig(finalCommand, config.projectRoot);
        } catch {
          // non-blocking
        }

        const { virtualEnv, executablePath } = detectVirtualEnv(config.projectRoot);
        const res = await client.startRun({
          mode: "record",
          command: finalCommand,
          projectRoot: config.projectRoot,
          virtualEnv: virtualEnv ?? undefined,
          executablePath: executablePath ?? undefined,
          stdinMode: options.watch ? "pipe" : (process.stdin.isTTY ? "inherit" : "pipe")
        });
        if (options.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Started record run ${res.runId} (trace: ${res.traceId}, status: ${res.status})`);
          console.log(`  ${c.dim}Command:${c.reset} ${finalCommand.join(" ")}`);
          console.log(`  ${c.dim}Web UI:${c.reset}  ${webUrl}`);
          if (options.watch) {
            await watchRunUntilDone(res.runId);
          } else {
            console.log(`  ${c.dim}Tip:${c.reset}     Add ${c.white}-w${c.reset} to watch live & answer input() prompts here`);
            console.log(`  ${c.dim}Next:${c.reset}    aerorepl status ${res.runId}  |  aerorepl replay ${res.runId}`);
          }
        }
      } catch (err: any) {
        handleError(err);
      }
    });

  async function printConfigSummary(projectId?: string): Promise<void> {
    let cfg = getProjectConfig();
    if (projectId) {
      try {
        const remote = await client.getProjectConfig(projectId);
        if (remote?.projectRoot) {
          cfg = {
            version: remote.config?.version || "1.0.0",
            command: remote.config?.command || [],
            collectorUrl: cfg.collectorUrl,
            orchestratorUrl: cfg.orchestratorUrl,
            projectRoot: remote.projectRoot
          };
        }
      } catch {
        // Fallback to local
      }
    }
    const envInfo = detectVirtualEnv(cfg.projectRoot);
    console.log(`${c.bold}Project Root:${c.reset}     ${cfg.projectRoot}`);
    console.log(
      `${c.bold}Virtual Env:${c.reset}      ${
        envInfo.virtualEnv ? `${c.green}${envInfo.virtualEnv}${c.reset}` : `${c.amber}(none detected)${c.reset}`
      }`
    );
    console.log(
      `${c.bold}Active Command:${c.reset}   ${
        cfg.command && cfg.command.length > 0 ? `${c.white}${cfg.command.join(" ")}${c.reset}` : "(none configured)"
      }`
    );
    console.log(`${c.bold}Collector URL:${c.reset}    ${cfg.collectorUrl || "http://127.0.0.1:4317"}`);
    console.log(`${c.bold}Orchestrator URL:${c.reset} ${cfg.orchestratorUrl || "http://127.0.0.1:4318"}`);

    const policyPath = findReplayPolicyPath(cfg.projectRoot);
    if (policyPath) {
      try {
        const raw = fs.readFileSync(policyPath, "utf-8");
        const parsed = yaml.load(raw) as any;
        const count = Array.isArray(parsed?.tools) ? parsed.tools.length : 0;
        const hasNorm = Boolean(parsed?.normalization);
        console.log(
          `${c.bold}Tool Policy:${c.reset}      ${policyPath} (${count} rule${count === 1 ? "" : "s"}${hasNorm ? ", normalization enabled" : ""})`
        );
      } catch {
        console.log(`${c.bold}Tool Policy:${c.reset}      ${policyPath} (present)`);
      }
    } else {
      console.log(`${c.bold}Tool Policy:${c.reset}      (none configured — create aerograph.replay.yaml to declare safety rules)`);
    }
  }

  const configCmd = program
    .command("config")
    .description("View, set, or paste project configuration for AeroGraph replay")
    .option("-p, --project <projectId>", "Target project workspace ID")
    .action(async (options: { project?: string }) => {
      await printConfigSummary(options.project);
    });

  configCmd
    .command("get")
    .description("Display active project and tool safety policy configuration")
    .option("-p, --project <projectId>", "Target project workspace ID")
    .action(async (options: { project?: string }) => {
      await printConfigSummary(options.project);
    });

  configCmd
    .command("set <command...>")
    .description("Set and store the agent command in .aerograph/aerograph.project.yaml")
    .option("-p, --project <projectId>", "Target project workspace ID")
    .action(async (cmdParts: string[], options: { project?: string }) => {
      try {
        if (options.project) {
          const res = await client.saveProjectConfig({ command: cmdParts, projectId: options.project });
          console.log(`${c.green}✓ Configured command for project '${options.project}':${c.reset} ${cmdParts.join(" ")}`);
          console.log(`  Stored in: ${res.path}`);
          return;
        }
        const cfg = getProjectConfig();
        const savedPath = saveProjectConfig(cmdParts, cfg.projectRoot || process.cwd());
        console.log(`${c.green}✓ Configured agent command:${c.reset} ${cmdParts.join(" ")}`);
        console.log(`  Stored in: ${savedPath}`);
      } catch (err: any) {
        handleError(err);
      }
    });

  configCmd
    .command("paste [filePath]")
    .description("Paste or import aerograph.project.yaml or aerograph.replay.yaml")
    .option("-f, --file <filePath>", "Path to YAML file to import")
    .action(async (filePathArg: string | undefined, options: { file?: string }) => {
      const targetFile = filePathArg || options.file;
      let rawYaml = "";

      if (targetFile) {
        try {
          rawYaml = fs.readFileSync(path.resolve(targetFile), "utf-8");
          console.log(`Reading configuration from: ${targetFile}`);
        } catch (fErr: any) {
          console.error(`Error reading file '${targetFile}': ${fErr.message}`);
          return;
        }
      } else {
        console.log("Paste your configuration below (.aerograph/aerograph.project.yaml or aerograph.replay.yaml).");
        console.log("When finished, type 'END' on a new line and press Enter (or press Ctrl+D / Ctrl+Z):\n");

        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
        const lines: string[] = [];
        let emptyLineCount = 0;

        for await (const line of rl) {
          const trimmedLine = line.trim();
          if (trimmedLine.toUpperCase() === "END" || trimmedLine.toUpperCase() === "EOF" || trimmedLine === ":wq") {
            break;
          }
          if (trimmedLine === "") {
            emptyLineCount++;
            if (emptyLineCount >= 2 && lines.length > 0) break;
          } else {
            emptyLineCount = 0;
          }
          lines.push(line);
        }
        rl.close();
        if (typeof process.stdin.pause === "function") process.stdin.pause();
        rawYaml = lines.join("\n").trim();
      }

      if (!rawYaml) {
        console.error("Error: No YAML content provided.");
        process.exit(1);
      }

      try {
        const res = saveYamlAutoDetect(rawYaml, process.cwd());
        for (let i = 0; i < res.savedFiles.length; i++) {
          const typeLabel =
            res.types[i] === "policy"
              ? "Tool Safety Policy (aerograph.replay.yaml)"
              : "Agent Project Config (.aerograph/aerograph.project.yaml)";
          console.log(`${c.green}✓${c.reset} Saved ${typeLabel} to: ${res.savedFiles[i]}`);
        }
        process.exit(0);
      } catch (err: any) {
        console.error(`Failed to save configuration: ${err.message}`);
        process.exit(1);
      }
    });

  configCmd
    .command("import <filePath>")
    .description("Import configuration directly from a YAML file")
    .action((filePath: string) => {
      try {
        const rawYaml = fs.readFileSync(path.resolve(filePath), "utf-8");
        const res = saveYamlAutoDetect(rawYaml, process.cwd());
        for (let i = 0; i < res.savedFiles.length; i++) {
          const typeLabel = res.types[i] === "policy" ? "Tool Safety Policy" : "Agent Project Config";
          console.log(`${c.green}✓${c.reset} Imported ${typeLabel} to: ${res.savedFiles[i]}`);
        }
      } catch (err: any) {
        console.error(`Failed to import configuration: ${err.message}`);
      }
    });

  program
    .command("projects")
    .alias("workspaces")
    .description("List all project workspaces from Collector")
    .option("--json", "Output response in JSON format")
    .action(async (options: { json?: boolean }) => {
      try {
        const { traces } = await client.listTraces();
        const byProject = new Map<string, { count: number; envs: Set<string>; latestTraceId: string; updatedAt: string }>();
        for (const t of traces || []) {
          if (t.isDeleted) continue;
          const pid = t.projectId || "default";
          const entry = byProject.get(pid) || {
            count: 0,
            envs: new Set<string>(),
            latestTraceId: t.traceId,
            updatedAt: t.updatedAt || t.createdAt
          };
          entry.count++;
          if (t.environment) entry.envs.add(t.environment);
          byProject.set(pid, entry);
        }
        const rows = Array.from(byProject.entries()).map(([projectId, info]) => ({
          projectId,
          traces: info.count,
          environments: Array.from(info.envs),
          latestTraceId: info.latestTraceId,
          updatedAt: info.updatedAt
        }));
        if (options.json) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        if (rows.length === 0) {
          console.log(`${c.dim}No project workspaces found yet.${c.reset}`);
          return;
        }
        console.log(`${c.dim}${padRightVisible("PROJECT", 22)} ${padLeftVisible("TRACES", 6)}  ${padRightVisible("ENVS", 16)} LATEST TRACE${c.reset}`);
        console.log(`${c.dim}${"─".repeat(72)}${c.reset}`);
        for (const r of rows) {
          console.log(
            `${c.bold}${padRightVisible(r.projectId, 22)}${c.reset} ${padLeftVisible(String(r.traces), 6)}  ${padRightVisible(r.environments.join(",") || "default", 16)} ${c.white}${r.latestTraceId}${c.reset}`
          );
        }
        console.log(`\n${c.dim}Tip:${c.reset} View traces with ${c.white}aerorepl traces -p <project>${c.reset}`);
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("traces")
    .description("List & filter recorded traces with summary metrics")
    .option("-p, --project <projectId>", "Filter by project workspace ID")
    .option("-s, --search <query>", "Search by traceId or runId")
    .option("--errors", "Show only traces with errors")
    .option("--loops", "Show only traces with detected loops")
    .option("--forks", "Show only forked traces")
    .option("--limit <n>", "Max rows to display", (v) => parseInt(v, 10), 25)
    .option("--json", "Output response in JSON format")
    .action(async (options: any) => {
      try {
        const { traces } = await client.listTraces(options.project);
        let list = (traces || []).filter((t: any) => !t.isDeleted);
        if (options.search) {
          const q = String(options.search).toLowerCase();
          list = list.filter(
            (t: any) =>
              t.traceId?.toLowerCase().includes(q) ||
              t.replayRun?.runId?.toLowerCase().includes(q) ||
              t.projectId?.toLowerCase().includes(q)
          );
        }
        if (options.errors) list = list.filter((t: any) => (t.summary?.errorCount ?? 0) > 0);
        if (options.loops) list = list.filter((t: any) => (t.summary?.loopCount ?? 0) > 0);
        if (options.forks) list = list.filter((t: any) => t.replayRun?.mode === "fork" || Boolean(t.derivedFrom));
        list = list.slice(0, options.limit || 25);

        if (options.json) {
          console.log(JSON.stringify(list, null, 2));
          return;
        }
        if (list.length === 0) {
          console.log(`${c.dim}No matching traces found.${c.reset}`);
          return;
        }
        console.log(
          `${c.dim}  ${padRightVisible("TRACE ID", 18)} ${padRightVisible("PROJECT", 16)} ${padRightVisible("MODE", 7)} ${padLeftVisible("EV", 4)} ${padLeftVisible("DUR", 7)} ${padLeftVisible("TOKENS", 8)} ${padLeftVisible("SAVED", 9)}  TIME${c.reset}`
        );
        console.log(`${c.dim}${"─".repeat(88)}${c.reset}`);
        for (const t of list) {
          const mode = t.replayRun?.mode ?? (t.derivedFrom ? "fork" : "record");
          const errCount = t.summary?.errorCount ?? 0;
          const dot =
            errCount > 0 ? `${c.red}●${c.reset}` : mode === "fork" ? `${c.amber}●${c.reset}` : `${c.green}●${c.reset}`;
          const durStr = fmtDurationCompact(t.summary?.totalDurationMs ?? t.summary?.wallClockMs ?? null);
          const tokStr = t.summary?.totalTokens ? fmtNum(t.summary.totalTokens) : "—";
          const cachedTok = t.summary?.cachedTokens ?? 0;
          const savedStr =
            cachedTok > 0
              ? `${c.green}${formatUsd(estimateQuickSavedUsd(t.summary?.primaryModel, cachedTok))}${c.reset}`
              : `${c.dim}—${c.reset}`;
          console.log(
            `${dot} ${padRightVisible(String(t.traceId), 18)} ${padRightVisible(String(t.projectId || "default").slice(0, 15), 16)} ${padRightVisible(formatModeBadge(mode), 7)} ${padLeftVisible(String(t.eventCount ?? 0), 4)} ${padLeftVisible(durStr, 7)} ${padLeftVisible(tokStr, 8)} ${padLeftVisible(savedStr, 9)}  ${c.dim}${fmtClockTime(t.updatedAt)}${c.reset}`
          );
        }
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("stats <traceId>")
    .alias("analyze")
    .description("Show token distribution, cache hit %, reasoning tokens, cost, and silent failures")
    .option("--json", "Output combined stats & analysis as JSON")
    .action(async (traceId: string, options: { json?: boolean }) => {
      try {
        const [stats, analysis, trace] = await Promise.all([
          client.getStats(traceId),
          client.getAnalysis(traceId).catch(() => null),
          client.getTrace(traceId).catch(() => ({ events: [] }))
        ]);
        if (options.json) {
          console.log(JSON.stringify({ stats, analysis }, null, 2));
          return;
        }
        console.log(formatTraceStatsText(traceId, stats, analysis, trace?.events || []));
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("config-span <traceId> <spanId>")
    .alias("span-config")
    .description("Inspect detected API dialect, baseline params, and safety guards for a recorded span")
    .option("--json", "Output response in JSON format")
    .action(async (traceId: string, spanId: string, options: { json?: boolean }) => {
      try {
        const cfg = await client.getSpanRequestConfig(traceId, spanId);
        if (options.json) {
          console.log(JSON.stringify(cfg, null, 2));
          return;
        }
        console.log(formatSpanConfigText(spanId, cfg));
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("delete <traceId>")
    .description("Delete a trace (matches Web UI overflow menu)")
    .option("-y, --yes", "Skip confirmation prompt")
    .option("--json", "Output result in JSON format")
    .action(async (traceId: string, options: { yes?: boolean; json?: boolean }) => {
      try {
        if (!options.yes) {
          const ans = await promptLine(`Delete trace ${traceId}? This cannot be undone. [y/N]: `);
          if (!/^y(es)?$/i.test(ans.trim())) {
            console.log(`${c.dim}Cancelled.${c.reset}`);
            return;
          }
        }
        await client.deleteTrace(traceId);
        if (options.json) {
          console.log(JSON.stringify({ ok: true, traceId }, null, 2));
        } else {
          console.log(`${c.green}✓ Deleted trace${c.reset} ${traceId}`);
        }
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("fork <runId> <spanId>")
    .description("Fork and resume from a span with a modified prompt and/or model/inference overrides")
    .option("-p, --prompt <text>", "New prompt text to trigger a diverged fork")
    .option("--model <id>", "Override model ID (host-agnostic across OpenAI/OpenRouter/Anthropic/Gemini/Ollama)")
    .option("--temp <num>", "Override temperature")
    .option("--top-p <num>", "Override top_p / topP")
    .option("--max-tokens <num>", "Override max tokens (mirrors max_tokens / max_completion_tokens / max_output_tokens)")
    .option("--reasoning-effort <level>", "Override reasoning effort (none|low|medium|high|xhigh)")
    .option("--thinking-budget <num>", "Override Anthropic/Gemini thinking budget tokens")
    .option("--verbosity <level>", "Override verbosity (low|medium|high)")
    .option("--scope <scope>", "Override scope (node_only|node_and_downstream)", "node_only")
    .option("--skip-transient-errors", "Skip recorded 429/502/503/529 errors when a retry follows")
    .option("--fast-forward-sleeps", "Fast-forward sleep backoffs to 0ms during fork replay")
    .option("-w, --watch", "Wait for fork completion and print final status & diff")
    .option("--json", "Output response in JSON format")
    .action(async (runId: string, spanId: string, options: any) => {
      try {
        const run = await client.getRun(runId);
        const inf: Record<string, any> = {};
        if (options.model) inf.model = options.model;
        if (options.temp !== undefined) inf.temperature = Number(options.temp);
        if (options.topP !== undefined) inf.topP = Number(options.topP);
        if (options.maxTokens !== undefined) inf.maxTokens = Number(options.maxTokens);
        if (options.reasoningEffort) inf.reasoningEffort = options.reasoningEffort;
        if (options.thinkingBudget !== undefined) inf.thinkingBudget = Number(options.thinkingBudget);
        if (options.verbosity) inf.verbosity = options.verbosity;
        const inferenceOverrides =
          Object.keys(inf).length > 0 ? { ...inf, scope: options.scope || "node_only" } : undefined;

        if (!options.prompt && !inferenceOverrides && !options.json) {
          console.log(`${c.amber}Tip:${c.reset} No --prompt (-p) or inference override provided; fork will use the original config.`);
        }
        const res = await client.forkFromSpan(
          run.traceId,
          spanId,
          options.prompt,
          run.projectRoot || config.projectRoot,
          run.command && run.command.length > 0 ? run.command : undefined,
          inferenceOverrides,
          {
            skipTransientErrors: Boolean(options.skipTransientErrors),
            fastForwardSleeps: Boolean(options.fastForwardSleeps)
          }
        );
        if (options.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`${c.green}✓ Forked trace${c.reset} ${c.white}${run.traceId}${c.reset} at ${c.bold}${spanId}${c.reset}`);
          console.log(`  Child Trace: ${c.amber}${res.childTraceId}${c.reset}`);
          console.log(`  Run ID:      ${c.bold}${res.runId}${c.reset} (${res.status})`);
          if (inferenceOverrides) {
            console.log(`  Config:      ${Object.entries(inferenceOverrides).map(([k, v]) => `${k}=${v}`).join(" · ")}`);
          }
          if (options.watch) {
            await watchRunUntilDone(res.runId);
            try {
              const diff = await client.getDiff(run.traceId, res.childTraceId);
              console.log("\n" + formatDiffResultText(run.traceId, res.childTraceId, diff));
            } catch {
              // non-blocking
            }
          } else {
            console.log(`  ${c.dim}Next:${c.reset}        aerorepl diff ${run.traceId} ${res.childTraceId}  |  ${webUrl}`);
          }
        }
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("diff <traceA> <traceB>")
    .description("Compare two traces (config diff, token/latency deltas, loop changes)")
    .option("--sdk <lang>", "Print winning tuned SDK config snippet (python|ts)")
    .option("--json", "Output response in JSON format")
    .action(async (traceA: string, traceB: string, options: { sdk?: string; json?: boolean }) => {
      try {
        const diff = await client.getDiff(traceA, traceB);
        if (options.json) {
          console.log(JSON.stringify(diff, null, 2));
          return;
        }
        console.log(formatDiffResultText(traceA, traceB, diff, options.sdk));
        console.log(`${c.dim}Web UI:${c.reset} ${webUrl}`);
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("replay <runId>")
    .description("Replay an existing run from cassette cache")
    .option("--skip-transient-errors", "Skip recorded 429/502/503/529 errors when a retry follows")
    .option("--fast-forward-sleeps", "Fast-forward sleep backoffs to 0ms during replay")
    .option("--json", "Output response in JSON format")
    .option("-w, --watch", "Wait for replay completion and print final status")
    .action(
      async (
        runId: string,
        options: {
          skipTransientErrors?: boolean;
          fastForwardSleeps?: boolean;
          json?: boolean;
          watch?: boolean;
        }
      ) => {
        try {
          const res = await client.startRun({
            mode: "replay",
            cassetteRunId: runId,
            projectRoot: config.projectRoot,
            ...(options.skipTransientErrors ? { skipTransientErrors: true } : {}),
            ...(options.fastForwardSleeps ? { fastForwardSleeps: true } : {})
          });
          if (options.json) {
            console.log(JSON.stringify(res, null, 2));
          } else {
            const flags = [
              options.skipTransientErrors ? "skip-transient-errors" : null,
              options.fastForwardSleeps ? "fast-forward-sleeps" : null
            ].filter(Boolean);
            console.log(
              `Started replay run ${res.runId} (trace: ${res.traceId}, status: ${res.status})`
            );
            if (flags.length > 0) {
              console.log(`  ${c.dim}Options:${c.reset} ${c.amber}${flags.join(", ")}${c.reset}`);
            }
            console.log(`  ${c.dim}Web UI:${c.reset}  ${webUrl}`);
            if (options.watch) {
              await watchRunUntilDone(res.runId);
            } else {
              console.log(`  ${c.dim}Next:${c.reset}    aerorepl status ${res.runId}  |  aerorepl session ${res.runId}`);
            }
          }
        } catch (err: any) {
          handleError(err);
        }
      }
    );

  program
    .command("list")
    .description("List all runs")
    .option("--json", "Output response in JSON format")
    .action(async (options: { json?: boolean }) => {
      try {
        const runs = await client.listRuns();
        if (options.json) {
          console.log(JSON.stringify(runs, null, 2));
        } else {
          if (!runs || runs.length === 0) {
            console.log(`${c.dim}No runs found. Start one with:${c.reset} aerorepl record`);
            return;
          }
          console.log(
            `${c.dim}${padRightVisible("RUN ID", 20)} ${padRightVisible("TRACE ID", 18)} ${padRightVisible("MODE", 8)} ${padRightVisible("STATUS", 14)} STARTED${c.reset}`
          );
          console.log(`${c.dim}${"─".repeat(86)}${c.reset}`);
          for (const run of runs) {
            const started = run.startedAt ? new Date(run.startedAt).toLocaleString() : "N/A";
            console.log(
              `${padRightVisible(run.runId, 20)} ${padRightVisible(run.traceId, 18)} ${padRightVisible(formatModeBadge(run.mode), 8)} ${padRightVisible(formatStatusBadge(run.status), 14)} ${c.dim}${started}${c.reset}`
            );
          }
        }
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("status <runId>")
    .description("Show status and details of a run")
    .option("--json", "Output response in JSON format")
    .action(async (runId: string, options: { json?: boolean }) => {
      try {
        const run = await client.getRun(runId);
        if (options.json) {
          console.log(JSON.stringify(run, null, 2));
        } else {
          console.log(`${c.bold}Run ID:${c.reset}        ${run.runId}`);
          console.log(`${c.bold}Trace ID:${c.reset}      ${c.white}${run.traceId}${c.reset}`);
          console.log(`${c.bold}Mode:${c.reset}          ${formatModeBadge(run.mode)}`);
          console.log(`${c.bold}Status:${c.reset}        ${formatStatusBadge(run.status)}`);
          console.log(`${c.bold}Started:${c.reset}       ${run.startedAt ? new Date(run.startedAt).toLocaleString() : "N/A"}`);
          console.log(`${c.bold}Completed:${c.reset}     ${run.completedAt ? new Date(run.completedAt).toLocaleString() : "N/A"}`);
          if (run.errorMessage) {
            console.log(`${c.red}Error:${c.reset}         ${run.errorMessage}`);
          }
          console.log(`${c.dim}Next:${c.reset}          aerorepl stats ${run.traceId}  |  aerorepl replay ${run.runId}  |  aerorepl session ${run.runId}`);
        }
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("cancel <runId>")
    .description("Cancel an active run")
    .option("--json", "Output response in JSON format")
    .action(async (runId: string, options: { json?: boolean }) => {
      try {
        const res = await client.cancelRun(runId);
        if (options.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Cancelled run ${runId}: ${res.message}`);
        }
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("session <runId>")
    .description("Start an interactive step inspection session for a run")
    .action(async (runId: string) => {
      try {
        const init = await client.createSession(runId);
        const session = await client.getSession(init.sessionId);
        let runStatus: string | undefined;
        let runErrorMessage: string | null | undefined;
        try {
          const run = await client.getRun(runId);
          runStatus = run.status;
          runErrorMessage = run.errorMessage;
          (session as any).runStatus = run.status;
        } catch {
          // Non-blocking
        }

        console.log(`${c.green}✓ Interactive REPL session started:${c.reset} ${c.bold}${session.sessionId}${c.reset} (Run: ${c.white}${runId}${c.reset})`);
        if (runStatus === "failed" || runStatus === "crashed") {
          console.log(`${c.amber}⚠ Warning: Run ${runId} ended with status '${runStatus}'.${c.reset}`);
          if (runErrorMessage) {
            console.log(`  Error: ${runErrorMessage.trim().split("\n")[0]}`);
          }
          console.log("  Cassette steps can be inspected, but live agent spans may be incomplete.\n");
        }
        console.log(`${c.dim}Commands: /spans /stats /failures /config <spanId> /step /inspect <spanId> /override /fork /help /quit${c.reset}\n`);

        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
          prompt: "aerorepl> "
        });

        let isAccumulating = false;
        let accumulatedLines: string[] = [];
        let pendingSpanId = "";

        rl.prompt();

        rl.on("line", async (line) => {
          const trimmed = line.trim();

          if (!isAccumulating) {
            if (trimmed === "/quit" || trimmed === "/exit") {
              rl.close();
              return;
            }

            if (trimmed.startsWith("/override")) {
              const match = trimmed.match(/^\/override\s+(\S+)(?:\s+([\s\S]+))?$/);
              if (match) {
                const [, spanId, rest] = match;
                const restTrimmed = (rest || "").trim();
                const isMultiLineStart =
                  !restTrimmed || (restTrimmed.startsWith("{") && !restTrimmed.endsWith("}"));

                if (isMultiLineStart) {
                  isAccumulating = true;
                  pendingSpanId = spanId;
                  accumulatedLines = restTrimmed ? [restTrimmed] : [];
                  console.log(
                    `Entering multi-line override for ${spanId}. Paste/enter JSON or prompt text, then type 'END' on a new line when done:`
                  );
                  rl.setPrompt("override> ");
                  rl.prompt();
                  return;
                }
              }
            }

            if (trimmed) {
              try {
                const output = await handleSessionCommand(trimmed, session, client);
                console.log(output);
              } catch (cmdErr: any) {
                console.error(`Session error: ${cmdErr.message || cmdErr}`);
              }
            }
          } else {
            const isEndMarker =
              trimmed.toUpperCase() === "END" || trimmed.toUpperCase() === "EOF" || trimmed === ":wq";

            if (!isEndMarker) accumulatedLines.push(line);

            const combined = accumulatedLines.join("\n").trim();
            let isComplete = false;

            if (isEndMarker) {
              isComplete = true;
            } else if (combined.startsWith("{")) {
              try {
                JSON.parse(combined);
                isComplete = true;
              } catch {
                isComplete = false;
              }
            }

            if (isComplete) {
              isAccumulating = false;
              rl.setPrompt("aerorepl> ");
              const fullCommand = `/override ${pendingSpanId} ${combined}`;
              accumulatedLines = [];
              try {
                const output = await handleSessionCommand(fullCommand, session, client);
                console.log(output);
              } catch (cmdErr: any) {
                console.error(`Session error: ${cmdErr.message || cmdErr}`);
              }
              rl.prompt();
              return;
            }
            rl.prompt();
            return;
          }

          rl.prompt();
        });

        rl.on("close", () => {
          console.log("Session terminated.");
          process.exit(0);
        });
      } catch (err: any) {
        handleError(err);
      }
    });

  program
    .command("up")
    .description("Start Collector, Orchestrator, and Web UI in one command")
    .option("--port <port>", "Collector + Web UI port", (v) => parseInt(v, 10), 4317)
    .option("--orch-port <port>", "Orchestrator port", (v) => parseInt(v, 10), 4318)
    .option("--db <path>", "SQLite database path", ".aerograph/afr.sqlite")
    .option("--no-open", "Do not open browser automatically")
    .action(async (opts: { port: number; orchPort: number; db: string; open: boolean }) => {
      try {
        await runUpCommand({
          port: opts.port,
          orchPort: opts.orchPort,
          db: opts.db,
          open: opts.open
        });
      } catch (err: any) {
        console.error(`Failed to start AeroGraph: ${err?.message || err}`);
        process.exit(1);
      }
    });

  program
    .command("upgrade")
    .description("Check for and install the latest @aerograph/aerorepl release")
    .option("--check", "Check for updates without installing", false)
    .action(async (opts: { check: boolean }) => {
      try {
        const res = await fetch("https://registry.npmjs.org/@aerograph/aerorepl/latest", {
          signal: AbortSignal.timeout(5000)
        });
        if (!res.ok) throw new Error(`Registry returned HTTP ${res.status}`);
        const data = (await res.json()) as { version?: string };
        const latest = data.version || "unknown";
        const current = getInstalledAeroreplVersion();
        if (latest === current) {
          console.log(`${c.green}✓${c.reset} @aerograph/aerorepl is up to date (${c.bold}v${current}${c.reset}).`);
          return;
        }
        console.log(`${c.amber}◆${c.reset} Update available: ${c.dim}v${current}${c.reset} → ${c.green}v${latest}${c.reset}`);
        if (opts.check) {
          console.log(`  Run ${c.white}aerorepl upgrade${c.reset} or ${c.white}npm install -g @aerograph/aerorepl@${latest}${c.reset}`);
          return;
        }
        const { spawnSync } = await import("child_process");
        const r =
          process.platform === "win32"
            ? spawnSync(
                process.env.ComSpec || "cmd.exe",
                ["/d", "/s", "/c", "npm.cmd", "install", "-g", `@aerograph/aerorepl@${latest}`],
                { stdio: "inherit", shell: false }
              )
            : spawnSync("npm", ["install", "-g", `@aerograph/aerorepl@${latest}`], {
                stdio: "inherit",
                shell: false
              });
        if (r.error || r.status !== 0) {
          const reason = r.error ? ` (${r.error.message})` : "";
          console.error(`${c.red}✗${c.reset} Upgrade failed${reason}. Run manually: ${c.white}npm install -g @aerograph/aerorepl@${latest}${c.reset}`);
          process.exit(1);
        }
        console.log(`${c.green}✓${c.reset} Upgraded @aerograph/aerorepl to ${c.green}v${latest}${c.reset}.`);
      } catch (err: any) {
        console.error(`${c.red}✗${c.reset} Upgrade check failed: ${err?.message || err}`);
        process.exit(1);
      }
    });

  return program;
}

function isAeroreplEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    const resolvedArgv = fs.realpathSync(process.argv[1]);
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    return resolvedArgv === selfPath || resolvedArgv.endsWith("cli.js");
  } catch {
    return process.argv[1].endsWith("cli.js");
  }
}

if (isAeroreplEntry()) {
  const program = createProgram();
  program.parseAsync(process.argv).catch((err) => {
    console.error(`Fatal: ${err.message || String(err)}`);
    process.exit(1);
  });
}
