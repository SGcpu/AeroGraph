# @aerograph/studio

One-shot launcher for **AeroGraph** — local-first AI agent flight recorder, DAG visualizer, zero-cost deterministic replay studio, and bundled `aerorepl` CLI.

> **Note:** The unscoped `aerograph` package on npm is an unrelated third-party project. Official AeroGraph packages are published under `@aerograph/*` and `aerograph-studio`.

## Quick Start

### Run Without Installing (`npx`)
```sh
npx @aerograph/studio up
```

### Install Globally (recommended)
```sh
npm install -g @aerograph/studio

aerograph            # Show environment status & quick commands
aerograph init       # 3-question setup wizard (.aerograph/aerograph.project.yaml + aerograph.replay.yaml)
aerograph up         # (or: aerograph launch) Start Collector, Orchestrator & Web UI
aerograph up -d      # Run Studio detached in the background (stop with 'aerograph down')
aerograph up --repl  # Start services and drop straight into aerorepl
aerograph down       # Stop background Studio daemon
aerograph open       # Open Web UI (or: aerograph open <traceId> --view waterfall)
aerograph demo       # Emit a sample RAG + tool-call demo trace into the local Collector
aerograph repl       # Open bundled aerorepl CLI / interactive session (alias: aerograph aerorepl)
aerograph status     # Check Collector (:4317), Orchestrator (:4318), replay-core, aerorepl & daemon
aerograph upgrade    # Check for & install latest release + check Python SDK sync
```

## Interactive Hotkeys Inside `aerograph up`
- **`r` + Enter** — Open bundled `aerorepl` in the same terminal (`Ctrl+C` inside returns to Studio)
- **`o` + Enter** — Reopen Web Studio in your browser
- **`s` + Enter** — Print live summary (traces recorded, forked count, tokens saved, active runs)
- **`l` + Enter** — Toggle verbose Collector HTTP request logs
- **`d` + Enter** — Load a sample RAG + tool-call demo trace (prompted automatically on first run)
- **`q` + Enter** or **`Ctrl+C`** — Stop all services cleanly

## Options (`aerograph up`)
- `--port <port>`: Collector + Web UI port (default `4317`)
- `--orch-port <port>`: Orchestrator port (default `4318`)
- `--db <path>`: SQLite database path (default `.aerograph/afr.sqlite`)
- `--no-open`: Do not open the browser automatically
- `--repl`: Launch `aerorepl` immediately in the same terminal once services are ready
- `-d, --daemon`: Run detached in the background (`~/.aerograph/studio.pid.json`, logs in `~/.aerograph/studio.log`)
- `--verbose`: Start with Collector HTTP request logging enabled

## `aerorepl` Pass-Through Examples
```sh
aerograph repl traces --errors
aerograph repl stats <traceId>
aerograph repl config-span <traceId> <spanId>
aerograph repl session <runId>
aerograph repl fork <runId> <spanId> --model gemini-2.5-flash --temp 0.2 -w
aerograph repl diff <parentTraceId> <childTraceId> --sdk python
```

## Documentation
Full documentation and source code: [SGcpu/AeroGraph](https://github.com/SGcpu/AeroGraph)
