# AeroGraph Web Dashboard

The web dashboard is the visual flight recorder for AeroGraph. Built with React, ReactFlow, and Vite, it visualizes complex agent reasoning graphs, inspects event payloads, enables 1-click **Fork-and-Resume**, and performs side-by-side divergence diffing.

---

## Screenshots (v0.5.5)

### Trace Graph (Carbon Monochrome + Signal Amber)
<img width="100%" alt="AeroGraph Web Studio — Trace Graph" src="https://github.com/user-attachments/assets/2a2d0367-0fd4-4072-bf75-403b1839723b" />

### Waterfall Timeline & Analytics
<img width="100%" alt="AeroGraph Web Studio — Waterfall Timeline & Analytics" src="https://github.com/user-attachments/assets/a1aab610-acef-4554-b2ea-31d47fd1d51b" />

### Workflow Topology & Project Lineage
<img width="100%" alt="AeroGraph Web Studio — Workflow Topology" src="https://github.com/user-attachments/assets/fb518037-1cbe-4fb2-abf3-66eb0a4b2492" />

<img width="100%" alt="AeroGraph Web Studio — Project Lineage" src="https://github.com/user-attachments/assets/2f4b0824-8c18-477d-a5a0-fa8e7624ee24" />

### Record vs. Fork Comparison
<img width="100%" alt="AeroGraph Web Studio — Record vs. Fork Comparison" src="https://github.com/user-attachments/assets/75c3c099-5948-46df-999a-fb08141840e5" />

---

## Starting the Web UI

```bash
# Start development server (http://localhost:5173):
npm run dev -w apps/web

# Or build production assets:
npm run build -w apps/web
```

Open **`http://localhost:5173`** in your browser.

> **Note**: Ensure the AeroGraph Collector is running on port 4317 (`npm run dev -w apps/collector`) so the web dashboard can query traces and execute actions.

---

## Key Features

### 1. Carbon Monochrome + Signal Amber Studio & Multi-View Canvas
- **4 Synchronized Views**: Switch seamlessly via the centered segmented control between **Trace Graph** (orthogonal `smoothstep` DAG), **Waterfall** (horizontal Gantt timeline with click-to-inspect bars), **Workflow Topology** (collapsed state graph + storyboard), and **Project Lineage** (Dagre fork/replay DAG).
- **Signal-Only Palette**: Neutral zinc dark default (`#0A0A0A` / `#111113` / `#18181B`) and matching neutral zinc light mode, `Inter` + `tabular-nums` `JetBrains Mono`. Color is reserved strictly for meaning: Amber (`#F59E0B`) for forks/overrides, Emerald (`#10B981`) for `$0.00` cache hits, and Crimson (`#EF4444`) for errors/loops/warnings.
- **Scannable Trace Rail**: Quick-filter pills (`All` | `Errors` | `Loops` | `Forks`) and compact rows showing status dot, event count, duration, tokens, `$` saved, and clock time.

### 2. Fork-and-Resume Modal (`ForkResumeModal.tsx`)
- **1-Click Alternate Timelines**: Click any node and select **⑂ Fork & Override Prompt**.
- **Model Swapping & Inference Tuning**: Automatically pre-fills the span's detected dialect and baseline parameters (`GET /v1/traces/:id/spans/:spanId/request-config`). Swap models and choose **This node only** or **Node + downstream**; expand **Inference Parameters** for dialect-supported controls (`temperature`, `topP`, `maxTokens`, `reasoningEffort`, `thinkingBudget`, `verbosity`) with safety guards (e.g., Anthropic `>= 2026-10-21`).
- **In-Place Command & YAML Pasting**: Paste or edit your project command directly in the modal without creating loose YAML files.
- **Zero-Cost Caching & Auto Diff**: Pre-fork steps replay from the cassette (`$0.00`); post-fork steps run live with the sticky live latch and open the comparison view automatically.

### 3. Project Configuration Modal (`ProjectConfigModal.tsx`)
- **Header `⚙️ Config` Button**: Manage your project execution command and binding directly from the Web UI header bar.
- **1-Click Presets**: Fast pre-filling for Python (`uv run agent.py`), Node.js (`npm run start`), and TypeScript (`npx tsx agent.ts`).
- **Zero-Manual-File Persistence**: Automatically parses and saves configuration to `.aerograph/aerograph.project.yaml` in the project root.

### 4. Divergence Diff & Fork Comparison (`ForkCompareModal.tsx`)
- **Config Diff Strip & Copy SDK Config**: Displays changed model/inference parameters alongside `Δ Cost`, `Δ Latency`, and `Δ Tokens`, with a 1-click **Copy SDK Config** dropdown (`Python` / `TypeScript`).
- **Lineage-Aware Myers Diffing**: Compares parent and child traces side-by-side with exact divergence highlighting and `NOT EXECUTED` indicators for skipped parent steps.

### 5. Sticky `Inspector | Analytics` Panel (`TraceAnalyticsPanel.tsx`)
- **Token & Time-Spent Stacked Bars**: Proportional distribution across Live Input, Prompt Cached, Output, Reasoning, and Replay Saved tokens, plus time-spent breakdown.
- **Estimated USD Cost & Telemetry**: Local pricing table for OpenAI, Anthropic, Gemini, and OpenRouter showing live spend vs. `$` saved by replay, **Prompt Cache Hit %**, **Reasoning Tokens**, and `finish_reason`.
- **Silent Failure Callouts**: Clickable banners surfacing truncated outputs, empty retrievals, orphaned `tool_call_id`s, tool-schema drift, and detected loops.

### 6. Replay Control Panel (`ReplayControlPanel.tsx`)
- Trigger deterministic replay directly from the browser.
- Track active replay session status, live host passthroughs, and playback execution.

---

## Tech Stack

- **Framework**: React 18
- **Graph Engine**: `@xyflow/react` (ReactFlow)
- **Bundler**: Vite
- **Icons**: Lucide React
- **Validation**: `@aerograph/contracts`

---

## Related Documentation

- [Main AeroGraph Documentation](../../README.md)
- [Deterministic Replay Getting Started](../../docs/replay/getting-started.md)
- [Collector & Orchestrator Backend](../collector/README.md)
- [CLI (`aerorepl`)](../../packages/aerorepl/README.md)
