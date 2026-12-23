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
aerograph up         # (or: aerograph launch) Start Collector, Orchestrator & Web UI
aerograph up --repl  # Start services and drop straight into aerorepl
aerograph repl       # Open bundled aerorepl CLI / interactive session (alias: aerograph aerorepl)
aerograph status     # Check Collector (:4317), Orchestrator (:4318), replay-core & aerorepl
aerograph upgrade    # Check for & install the latest release
```

## What `aerograph up` Starts
- **Collector + Web UI (`http://127.0.0.1:4317`)**: Ingests trace events, stores SQLite state (`.aerograph/afr.sqlite`), and serves the prebuilt Carbon Monochrome + Signal Amber Web Studio (with Waterfall, Analytics, Topology, Lineage & Fork Compare).
- **Orchestrator (`http://127.0.0.1:4318`)**: Coordinates deterministic replay, cassette slicing, model swapping, and live fork-and-resume.
- **Replay Proxy (`aerograph-replay-core`)**: Automatically downloaded on first run from [GitHub Releases](https://github.com/SGcpu/AeroGraph/releases) with mandatory SHA-256 verification and cached in `~/.aerograph/bin/`.
- **Bundled `aerorepl` CLI**: Type **`r` + Enter** inside a running `aerograph up` terminal (or run `aerograph repl [args...]` from any terminal) to inspect traces, stats, span configs, diffs, and fork sessions without installing a second package.

## Options
- `--port <port>`: Collector + Web UI port (default `4317`)
- `--orch-port <port>`: Orchestrator port (default `4318`)
- `--db <path>`: SQLite database path (default `.aerograph/afr.sqlite`)
- `--no-open`: Do not open the browser automatically
- `--repl`: Launch `aerorepl` immediately in the same terminal once services are ready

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
