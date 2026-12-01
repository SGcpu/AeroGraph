# @aerograph/studio

One-shot launcher for **AeroGraph** — local-first AI agent flight recorder, DAG visualizer, and zero-cost deterministic replay studio.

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
aerograph status     # Check Collector (:4317), Orchestrator (:4318) & replay-core
aerograph upgrade    # Check for & install the latest release
```

## What `aerograph up` Starts
- **Collector + Web UI (`http://127.0.0.1:4317`)**: Ingests trace events, stores SQLite state (`.aerograph/afr.sqlite`), and serves the prebuilt React/ReactFlow Web UI.
- **Orchestrator (`http://127.0.0.1:4318`)**: Coordinates deterministic replay, cassette slicing, and live fork-and-resume.
- **Replay Proxy (`aerograph-replay-core`)**: Automatically downloaded on first run from [GitHub Releases](https://github.com/SGcpu/AeroGraph/releases) with mandatory SHA-256 verification and cached in `~/.aerograph/bin/`.

## Options
- `--port <port>`: Collector + Web UI port (default `4317`)
- `--orch-port <port>`: Orchestrator port (default `4318`)
- `--db <path>`: SQLite database path (default `.aerograph/afr.sqlite`)
- `--no-open`: Do not open the browser automatically

## Documentation
Full documentation and source code: [SGcpu/AeroGraph](https://github.com/SGcpu/AeroGraph)
