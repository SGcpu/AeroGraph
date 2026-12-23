#!/usr/bin/env node

import { Command } from "commander";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { readDaemonState, stopStudioDaemon } from "./daemon.js";
import { emitDemoTrace } from "./demo.js";
import { runInitCommand } from "./init.js";
import { resolveAeroreplCliPath, runAeroreplSubprocess } from "./repl.js";
import { openBrowserUrl, resolveCollectorModule, runUpCommand } from "./up.js";
import { ansi, icons, renderBox, renderStudioBanner } from "./ui.js";
import { getInstalledStudioVersion, runUpgradeCommand } from "./upgrade.js";

export function buildStudioOpenUrl(
  port = 4317,
  traceId?: string,
  view?: string
): string {
  const base = `http://127.0.0.1:${port}`;
  const params = new URLSearchParams();
  if (traceId) params.set("traceId", traceId);
  if (view) params.set("view", view);
  const qs = params.toString();
  return qs ? `${base}/?${qs}` : base;
}

async function checkEndpoint(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(600) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function renderStudioStatus(port = 4317, orchPort = 4318): Promise<void> {
  const version = getInstalledStudioVersion();
  console.log(renderStudioBanner(version));

  const [collectorOk, orchOk] = await Promise.all([
    checkEndpoint(`http://127.0.0.1:${port}/health`),
    checkEndpoint(`http://127.0.0.1:${orchPort}/v1/runs`)
  ]);

  let binaryStatus = `${icons.dotWarn} Replay Proxy:        ${ansi.amber}Not cached yet${ansi.reset} (downloads on first 'up')`;
  try {
    const resolverPath = resolveCollectorModule(path.join("replay", "binaryResolver.js"));
    const { resolveLocalBinarySync } = await import(pathToFileURL(resolverPath).href);
    const local = resolveLocalBinarySync();
    if (local) {
      binaryStatus = `${icons.dotOn} Replay Proxy:        ${ansi.green}Ready${ansi.reset} ${ansi.dim}(${local})${ansi.reset}`;
    }
  } catch {
    // ignore
  }

  const replPath = resolveAeroreplCliPath();
  const replStatus = replPath
    ? `${icons.dotOn} aerorepl CLI:        ${ansi.green}Ready${ansi.reset} ${ansi.dim}(bundled · aerograph repl)${ansi.reset}`
    : `${icons.dotWarn} aerorepl CLI:        ${ansi.amber}Not bundled${ansi.reset}`;

  const daemon = readDaemonState();
  const statusLines = [
    `${collectorOk ? icons.dotOn : icons.dotOff} Collector + Web UI:  ${collectorOk ? `${ansi.green}Online${ansi.reset}  (http://127.0.0.1:${port})` : `${ansi.dim}Offline${ansi.reset} (http://127.0.0.1:${port})`}`,
    `${orchOk ? icons.dotOn : icons.dotOff} Orchestrator:        ${orchOk ? `${ansi.green}Online${ansi.reset}  (http://127.0.0.1:${orchPort})` : `${ansi.dim}Offline${ansi.reset} (http://127.0.0.1:${orchPort})`}`,
    `${binaryStatus}`,
    `${replStatus}`
  ];
  if (daemon) {
    statusLines.push(
      `${icons.dotOn} Background Daemon:   ${ansi.green}Running${ansi.reset} ${ansi.dim}(PID ${daemon.pid} · logs: ${daemon.logFile})${ansi.reset}`
    );
  }

  console.log(renderBox("Environment Status", statusLines));

  console.log("");
  console.log(
    renderBox("Quick Commands", [
      `${icons.arrow} ${ansi.white}aerograph init${ansi.reset}                   Set up project config & replay policy`,
      `${icons.arrow} ${ansi.white}aerograph up${ansi.reset} ${ansi.dim}(-d / --repl)${ansi.reset}        Launch Studio (daemon or with aerorepl)`,
      `${icons.arrow} ${ansi.white}aerograph down${ansi.reset}                   Stop background Studio daemon`,
      `${icons.arrow} ${ansi.amber}aerograph repl [args...]${ansi.reset}         Open bundled aerorepl CLI / session`,
      `${icons.arrow} ${ansi.white}aerograph open [traceId]${ansi.reset}         Open Web UI (or trace/waterfall view)`,
      `${icons.arrow} ${ansi.white}aerograph demo${ansi.reset}                   Load a sample RAG + tool trace`,
      `${icons.arrow} ${ansi.white}aerograph upgrade${ansi.reset}                Update Studio & check Python SDK sync`
    ])
  );
  console.log("");
}

export function createStudioProgram(): Command {
  const version = getInstalledStudioVersion();
  const program = new Command();

  program
    .name("aerograph")
    .description("AeroGraph Studio — one-shot launcher for Collector, Orchestrator, Web UI, and aerorepl")
    .version(version)
    .enablePositionalOptions()
    .action(async () => {
      await renderStudioStatus();
    });

  program
    .command("up")
    .alias("launch")
    .description("Start Collector, Orchestrator, and Web UI in one command")
    .option("--port <port>", "Collector + Web UI port", (v) => parseInt(v, 10), 4317)
    .option("--orch-port <port>", "Orchestrator port", (v) => parseInt(v, 10), 4318)
    .option("--db <path>", "SQLite database path", ".aerograph/afr.sqlite")
    .option("--no-open", "Do not open browser automatically")
    .option("--repl", "Open aerorepl immediately in this terminal once services are ready", false)
    .option("-d, --daemon", "Run Studio detached in the background (stop with 'aerograph down')", false)
    .option("--verbose", "Log Collector HTTP requests", false)
    .action(async (opts: { port: number; orchPort: number; db: string; open: boolean; repl: boolean; daemon: boolean; verbose: boolean }) => {
      try {
        await runUpCommand({
          port: opts.port,
          orchPort: opts.orchPort,
          db: opts.db,
          open: opts.open,
          repl: opts.repl,
          daemon: opts.daemon,
          verbose: opts.verbose,
          cliEntryPath: fileURLToPath(import.meta.url)
        });
      } catch (err: any) {
        console.error(`${icons.err} Failed to start AeroGraph Studio: ${err?.message || err}`);
        process.exit(1);
      }
    });

  program
    .command("down")
    .alias("stop")
    .description("Stop a background AeroGraph Studio daemon started with 'aerograph up -d'")
    .action(async () => {
      const res = await stopStudioDaemon();
      if (!res.stopped) {
        console.log(`${icons.bullet} ${ansi.dim}No background AeroGraph Studio daemon is currently running.${ansi.reset}`);
        return;
      }
      console.log(
        `${icons.ok} Stopped AeroGraph Studio daemon ${ansi.white}(PID ${res.state?.pid})${ansi.reset}.`
      );
    });

  program
    .command("open [traceId]")
    .description("Open AeroGraph Web Studio in the browser (optionally jumping to a trace & view)")
    .option("--port <port>", "Collector + Web UI port", (v) => parseInt(v, 10), 4317)
    .option("--view <view>", "Target view (trace|graph|waterfall|topology|lineage)")
    .action((traceId: string | undefined, opts: { port: number; view?: string }) => {
      const url = buildStudioOpenUrl(opts.port, traceId, opts.view);
      openBrowserUrl(url);
      console.log(`${icons.ok} Opened ${ansi.white}${url}${ansi.reset}`);
    });

  program
    .command("init")
    .description("Interactive setup wizard creating .aerograph/aerograph.project.yaml & aerograph.replay.yaml")
    .option("-y, --yes", "Accept detected defaults without prompting", false)
    .option("--force", "Overwrite existing config files", false)
    .action(async (opts: { yes: boolean; force: boolean }) => {
      try {
        await runInitCommand({ yes: opts.yes, force: opts.force });
      } catch (err: any) {
        console.error(`${icons.err} Init failed: ${err?.message || err}`);
        process.exit(1);
      }
    });

  program
    .command("demo")
    .description("Emit a realistic multi-agent RAG + tool-call demo trace into the local Collector")
    .option("--port <port>", "Collector port", (v) => parseInt(v, 10), 4317)
    .option("--open", "Open the emitted demo trace in the browser", false)
    .action(async (opts: { port: number; open: boolean }) => {
      try {
        const res = await emitDemoTrace(`http://127.0.0.1:${opts.port}`);
        const url = buildStudioOpenUrl(opts.port, res.parentTraceId, "trace");
        console.log(
          `${icons.ok} Emitted demo trace ${ansi.amber}${res.parentTraceId}${ansi.reset} (${res.eventCount} events, project: ${res.projectId})`
        );
        console.log(`  ${icons.arrow} View: ${ansi.white}${url}${ansi.reset}`);
        if (opts.open) openBrowserUrl(url);
      } catch (err: any) {
        console.error(
          `${icons.err} Failed to emit demo trace (is 'aerograph up' running on port ${opts.port}?): ${err?.message || err}`
        );
        process.exit(1);
      }
    });

  program
    .command("repl [args...]")
    .alias("aerorepl")
    .description("Open the bundled aerorepl CLI (passes all subcommands & flags through)")
    .helpOption(false)
    .allowUnknownOption(true)
    .passThroughOptions()
    .action(async (args: string[]) => {
      try {
        const exitCode = await runAeroreplSubprocess(args ?? []);
        if (exitCode !== 0) {
          process.exit(exitCode);
        }
      } catch (err: any) {
        console.error(`${icons.err} Failed to open aerorepl: ${err?.message || err}`);
        process.exit(1);
      }
    });

  program
    .command("status")
    .description("Check local AeroGraph services and replay-core binary status")
    .option("--port <port>", "Collector port", (v) => parseInt(v, 10), 4317)
    .option("--orch-port <port>", "Orchestrator port", (v) => parseInt(v, 10), 4318)
    .action(async (opts: { port: number; orchPort: number }) => {
      await renderStudioStatus(opts.port, opts.orchPort);
    });

  program
    .command("upgrade")
    .description("Check for and install the latest version of AeroGraph Studio")
    .option("--check", "Check for updates without installing", false)
    .option("--tag <tag>", "npm dist-tag to check/install", "latest")
    .action(async (opts: { check: boolean; tag: string }) => {
      try {
        console.log(renderStudioBanner(version));
        await runUpgradeCommand({ check: opts.check, tag: opts.tag });
      } catch {
        process.exit(1);
      }
    });

  program.addHelpText(
    "after",
    `
${ansi.bold}Examples:${ansi.reset}
  ${ansi.dim}# Show status & quick commands${ansi.reset}
  ${ansi.white}$ aerograph${ansi.reset}

  ${ansi.dim}# Launch everything in one shot (press r + Enter inside to open aerorepl)${ansi.reset}
  ${ansi.white}$ aerograph up${ansi.reset}  ${ansi.dim}(or: aerograph launch)${ansi.reset}
  ${ansi.amber}$ aerograph up --repl${ansi.reset}  ${ansi.dim}(starts services + drops into aerorepl)${ansi.reset}
  ${ansi.white}$ npx @aerograph/studio up${ansi.reset}
  ${ansi.white}$ npx aerograph-studio up --port 4317 --no-open${ansi.reset}

  ${ansi.dim}# Run bundled aerorepl CLI commands directly from Studio${ansi.reset}
  ${ansi.amber}$ aerograph repl${ansi.reset}
  ${ansi.amber}$ aerograph repl traces --errors${ansi.reset}
  ${ansi.amber}$ aerograph repl stats <traceId>${ansi.reset}
  ${ansi.amber}$ aerograph repl session <runId>${ansi.reset}
  ${ansi.amber}$ aerograph repl fork <runId> <spanId> --model gemini-2.5-flash -w${ansi.reset}

  ${ansi.dim}# Upgrade to the latest release${ansi.reset}
  ${ansi.white}$ aerograph upgrade --check${ansi.reset}
  ${ansi.white}$ aerograph upgrade${ansi.reset}
`
  );

  return program;
}

function isCliEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    const resolvedArgv = fs.realpathSync(process.argv[1]);
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    return (
      resolvedArgv === selfPath ||
      resolvedArgv.endsWith("bin.js") ||
      resolvedArgv.endsWith("cli.js")
    );
  } catch {
    return process.argv[1].endsWith("cli.js") || process.argv[1].endsWith("bin.js");
  }
}

if (isCliEntry()) {
  const program = createStudioProgram();
  program.parseAsync(process.argv).catch((err) => {
    console.error(`${icons.err} Fatal: ${err?.message || String(err)}`);
    process.exit(1);
  });
}
