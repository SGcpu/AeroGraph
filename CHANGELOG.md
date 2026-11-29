# Changelog

All notable changes to AeroGraph will be documented in this file.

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
