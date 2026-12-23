# aerograph-studio

Unscoped CLI alias for [`@aerograph/studio`](https://www.npmjs.com/package/@aerograph/studio) — one-shot launcher for **AeroGraph** (Collector, Orchestrator, Replay Proxy, and Web UI).

> **Note:** The unscoped `aerograph` package on npm is an unrelated third-party project. Official AeroGraph packages are published under `@aerograph/*` and `aerograph-studio`.

## Quick Start

```sh
# Run without installing:
npx aerograph-studio up

# Or install globally:
npm install -g aerograph-studio
aerograph            # Show environment status & quick commands
aerograph up         # (or: aerograph launch) Start Collector, Orchestrator & Web UI
aerograph up --repl  # Start services and open bundled aerorepl right in this terminal
aerograph repl       # Open bundled aerorepl CLI (passes all subcommands & flags through)
aerograph upgrade    # Check for & install the latest release
```

## Documentation
Full documentation and source code: [SGcpu/AeroGraph](https://github.com/SGcpu/AeroGraph)
