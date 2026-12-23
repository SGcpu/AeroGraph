# Changelog

All notable changes to AeroGraph will be documented in this file.

## [0.5.6] - 2026-12-24 (`@aerograph/studio` & `aerograph-studio` only)

### Added - Bundled `aerorepl` Integration & Carbon Monochrome Terminal UI
- **Bundled `aerorepl` CLI Inside Studio**: `packages/studio/scripts/bundle.mjs` now bundles `packages/aerorepl/dist` into `packages/studio/aerorepl/` (zero new npm dependencies).
- **`aerograph repl [args...]` (alias `aerograph aerorepl`)**: Passes all subcommands and flags straight through to `aerorepl` (`traces`, `stats`, `config-span`, `session`, `fork`, `diff`, etc.) with inherited TTY stdio.
- **Open `aerorepl` from `aerograph up`**: Press **`r` + Enter** inside a running `aerograph up` terminal (or pass `aerograph up --repl`) to drop straight into `aerorepl` using the active Collector/Orchestrator ports; pressing `Ctrl+C` inside `aerorepl` returns cleanly to Studio without stopping background services.
- **Carbon Monochrome + Signal Amber Terminal Theme**: Refreshed `packages/studio/src/ui.ts`, logo palette (zinc-100 feathers + signal amber edges + zinc-700 rings), boxes, status checks, and upgrade output to match the Web Studio and `aerorepl` CLI.
- **Env-Var Port Forwarding**: `aerorepl` now honors `AEROGRAPH_COLLECTOR_URL` / `AEROGRAPH_ORCHESTRATOR_URL` when launched from Studio on custom `--port` / `--orch-port` values.
- **Accurate Bundled `aerorepl` Version**: `bundle.mjs` emits `aerorepl/bundle-meta.json` so `aerograph repl --version` prints `<aeroreplVersion> (bundled in @aerograph/studio <studioVersion>)`.
- **Interactive Hotkeys in `aerograph up`**: Added `r` (`aerorepl`), `o` (reopen UI), `s` (live summary), `l` (toggle verbose Collector request logs), `d` (emit demo trace), and `q` (quit).
- **Deep-Link `aerograph open [traceId]`**: Opens Web Studio straight to a trace & view (`--view trace|graph|waterfall|topology|lineage`) via URL query params supported by `apps/web`.
- **Zero-Friction Onboarding (`aerograph init` & `aerograph demo`)**: 3-question runtime-detecting setup wizard (`-y/--yes`, `--force`) creating `.aerograph/aerograph.project.yaml` and `aerograph.replay.yaml`, plus `aerograph demo` emitting a realistic RAG + tool-call trace (prompted automatically when 0 traces exist).
- **Background Daemon Mode (`aerograph up -d` / `aerograph down`)**: Detached background execution with PID/log tracking in `~/.aerograph/` and friendly `EADDRINUSE` already-running detection.
- **Python SDK Sync Notice in `aerograph upgrade`**: Detects active `.venv`/`PATH` `aerograph-sdk` version and warns if behind Studio.

### Changed
- **Studio-Only Version Bump**: Bumped `@aerograph/studio` and `aerograph-studio` (plus `@aerograph/studio` dependency range and upgrade fallback) to `0.5.6`; all other packages remain at `0.5.5`.

## [0.5.5] - 2026-12-24

### Added - Carbon Monochrome + Signal Amber Web Studio, Waterfall & Analytics
- **Carbon Monochrome + Signal Amber Design System (`apps/web`)**: Overhauled every view, modal, drawer, and stylesheet to neutral zinc/carbon dark (`#0A0A0A` / `#111113` / `#18181B`) and matching light modes with `Inter` + `tabular-nums` `JetBrains Mono`, orthogonal solid `smoothstep` edges, and signal-only accents (Amber `#F59E0B` for forks/overrides, Emerald `#10B981` for cached/healthy, Crimson `#EF4444` for errors/loops/warnings).
- **Waterfall Timeline Tab**: Added a horizontal Gantt duration view aligned to trace start/end time with `CACHE`/`LIVE` badges and click-to-inspect selection.
- **Sticky `Inspector | Analytics` Right Panel**: Added horizontal stacked **Token Distribution** and **Time-Spent** bars, local **Estimated USD Cost** (live spend vs. `$` saved by replay), **Prompt Cache Hit %**, **Reasoning Tokens**, and clickable **Silent Failure Callouts** (truncated output via `finish_reason`, empty retrievals, orphaned `tool_call_id`s, tool-schema drift, and loops).
- **Trace Rail Quick Filters & Rich Rows**: Added `All` | `Errors` | `Loops` | `Forks` filter pills and `traceSummarySchema`-powered rows displaying status dot, event count, duration, tokens, `$` saved, and clock time.
- **De-cluttered Top Bar & Native ReactFlow Nodes**: Centered view switcher (`Trace Graph` | `Waterfall` | `Workflow Topology` | `Project Lineage`), solid primary `Replay Trace` CTA, muted `Delete Trace` in the `⋯` overflow menu, and clean 3-zone node cards with zero badge clipping.

### Added - `aerorepl` CLI Parity & Terminal UX (`packages/aerorepl`)
- **Terminal Theme & Alignment (`format.ts`)**: `NO_COLOR`-aware Carbon Monochrome + Signal Amber/Emerald/Crimson palette, refreshed ASCII banner, and ANSI-safe visible-width padding (`padRightVisible` / `padLeftVisible`).
- **New Commands**: Added `stats <traceId>` (alias `analyze`), `config-span <traceId> <spanId>` (alias `span-config`), and `delete <traceId>` (`-y/--yes`, `--json`).
- **Upgraded Commands**: Added `--skip-transient-errors` and `--fast-forward-sleeps` to `replay` and `fork`; added `--search`, `--errors`, `--loops`, `--forks`, and `--limit` to `traces`; updated `diff <traceA> <traceB>` to read `traceDiffResultSchema` fields and print copy-pasteable winning config kwargs via `--sdk <python|ts>`.
- **Interactive REPL Upgrades**: Grouped `/help`, added `/stats`, `/failures`, and `/config <spanId>`, enriched `/spans` badges (`OVR`, `CACHE`, `LIVE`, `RETRY`, `DRIFT`, `ERR`), and added inference/retry/sleep flags to `/fork`.
- **Dynamic Web UI URL**: Replaced hardcoded `http://localhost:5173` links with `resolveWebUiUrl(collectorUrl)` (default `http://127.0.0.1:4317`).

### Fixed
- **Workflow Topology & Project Lineage**: Fixed single-actor parallel fan-out/fan-in layout in `WorkflowTopology` (`topology.ts`), added custom `LineageTraceNode` with Dagre LR layout in `ProjectLineageView.tsx`, and fixed Flexbox scrolling & `NOT EXECUTED` rendering in `ForkCompareModal.tsx`.
- **Contracts**: Added optional `finishReason` on `responsePayloadSchema` and `traceSummarySchema` on `traceMetaSchema` with full Zod → JSON Schema → Python Pydantic parity.

### Changed
- **Synchronized Version Bump**: Bumped all 17 workspace/publishable manifests across `apps/*`, `packages/*`, and `python/*` to `0.5.5` (including `@aerograph/studio` bundle and fallback version strings).

## [0.5.4] - 2026-12-23

### Added - Fork & Tool-Call Determinism Hardening + Model Swapping
- **Causal Prefix Pruning & Sticky Live Latch**: Post-fork requests with identical bodies to parent steps bypass cache and execute live; only `[replayed pre-fork] + [live post-fork]` steps persist in the fork cassette.
- **Monotonic `runSeq` Logical Clock**: Fixed `<1ms` timestamp ties for `input()` and local retrieval pre-fork vs. post-fork partitioning across contracts, SDKs, shims, and `runner.ts`.
- **Retry-Aware Cassettes & `fast_forward_sleeps`**: Tagged HTTP `429`, `502`, `503`, and `529` responses with `transientRetry: true`, added `--skip-transient-errors`, and added opt-in `AEROGRAPH_FAST_FORWARD_SLEEPS=1` / `fast_forward_sleeps: true` (strictly disabled in `record` mode).
- **Host-Agnostic Model Swapping & Parameter Tuning**: Added dialect detection and rewriting (`openai_chat`, `openai_responses`, `anthropic_messages`, `gemini_generate`) with no hardcoded hostnames, `maxTokens` field-name mirroring, Anthropic `>= 2026-10-21` temperature/top_p guard, `node_only` vs. `node_and_downstream` scopes, `GET /v1/traces/:id/spans/:spanId/request-config`, `ForkResumeModal` progressive-disclosure controls, `ForkCompareModal` Config Diff Strip + Copy SDK Config, and `aerorepl fork` override flags.
- **Tool-Call Diagnostics & Token Telemetry**: Added orphaned `tool_call_id` detection, malformed JSON argument flagging, outbound `tools[]` schema-drift hashing, and `cachedInputTokens` / `reasoningTokens` extraction across OpenAI, Anthropic, and Gemini payloads.

## [0.5.0] - 2026-11-28

### Added - Generalized Determinism, Zero-Refactor I/O & One-Shot Launcher
- **One-Shot `npx @aerograph/studio up` (`npx aerograph-studio up` / `aerorepl up`)**: Starts Collector (`:4317`, serving prebuilt Web UI), Orchestrator (`:4318`), and opens the browser in a single command with clean `SIGINT`/`SIGTERM` shutdown and `better-sqlite3` preflight diagnostics.
- **Zero-Setup `aerograph-replay-core` Distribution**: 5-target static `CGO_ENABLED=0` Go binaries (`darwin-arm64`, `darwin-amd64`, `linux-amd64`, `linux-arm64`, `windows-amd64`) attached to GitHub Releases with `checksums.txt`, resolved on demand with mandatory SHA-256 verification and atomic caching in `~/.aerograph/bin/`.
- **Automatic Span & Branch Propagation (WP-1)**: `ContextVar` / `AsyncLocalStorage` propagation with `X-AeroGraph-Span-Id`, `X-AeroGraph-Branch-Id`, and `X-AeroGraph-Local-Seq` injection and upstream header stripping.
- **Structural Causal Keys & Hybrid Forking (WP-2)**: Key-sorted canonical body hashing with transient token masking (`normalization.mask_patterns`) and hybrid `--fallback` fork-and-resume.
- **Zero-Refactor Tier-1 `input()` / `readline` Hook (WP-3)**: `sitecustomize.py` and Node `--require` preload for headless `human_input` capture, replay, and Web UI long-poll modal.
- **Local Vector DB Cassette Capture (WP-4)**: Lazy `wrapt` interception for Chroma, FAISS, and LanceDB.
- **Collector Reliability & Gzip Scaling (WP-5)**: Async ring-buffer batching with retry in `FlightRecorder` plus `Content-Encoding: gzip` and `16 MB` JSON limits on Collector ingestion.

## [0.3.0] - 2026-09-05

### Added - Feature 006: Deterministic Replay via aerorepl Integration
- **Deterministic Replay Core**: Integrated local MITM proxy engine (`aerograph-replay-core`) for zero-cost caching and replaying of agent network calls with <5ms lookup latency.
- **Orchestrator Sub-app**: Added Orchestrator running on port 4318 supporting `/v1/runs`, `/v1/runs/:id/cancel`, and interactive `/v1/sessions` APIs.
- **`aerorepl` CLI**: Added `@aerograph/aerorepl` package providing terminal commands (`record`, `replay`, `list`, `status`, `cancel`) and an interactive REPL session (`/step`, `/inspect`, `/override`, `/rewind`, `/fork`).
- **Fork-and-Resume**: One-click fork and automatic agent re-execution from any trace span in the Web UI and API (`POST /v1/traces/:id/fork-and-resume`).
- **Tool Safety Policy**: Configurable `aerograph.replay.yaml` supporting `replay_safe` and `must_execute` URL routing with first-match semantics and default-deny protection.
- **Web UI Enhancements**: Added `ReplayControlPanel`, `ForkResumeModal`, `ProjectConfigModal` (`⚙️ Config`), `RunStatusBadge`, routing decision badges, and divergence diff views.
- **Zero-Manual-File Auto-Binding**: Eliminated manual YAML file placement; users can set, inspect, or paste commands/YAML via `npx aerorepl config` or directly in the Web UI, with automatic storage in `.aerograph/aerograph.project.yaml`.

### Database Migrations
- **Migration `006_replay`**: Additive-only — existing databases upgrade automatically on first start.
  - Adds `runs` table to track execution runs, parent trace lineages, and run statuses.
  - Adds additive replay columns to `events` table: `replay_source`, `request_key`, `tokens_saved`, `replay_latency_ms`, `streaming_preserved`, `overridden`, `decision`, `matched_pattern`, `effective_class`.
