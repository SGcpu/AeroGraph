#!/usr/bin/env node

import { Command } from "commander";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { resolveAeroreplCliPath, runAeroreplSubprocess } from "./repl.js";
import { resolveCollectorModule, runUpCommand } from "./up.js";
import { ansi, icons, renderBox, renderStudioBanner } from "./ui.js";
import { getInstalledStudioVersion, runUpgradeCommand } from "./upgrade.js";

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

  console.log(
    renderBox("Environment Status", [
      `${collectorOk ? icons.dotOn : icons.dotOff} Collector + Web UI:  ${collectorOk ? `${ansi.green}Online${ansi.reset}  (http://127.0.0.1:${port})` : `${ansi.dim}Offline${ansi.reset} (http://127.0.0.1:${port})`}`,
      `${orchOk ? icons.dotOn : icons.dotOff} Orchestrator:        ${orchOk ? `${ansi.green}Online${ansi.reset}  (http://127.0.0.1:${orchPort})` : `${ansi.dim}Offline${ansi.reset} (http://127.0.0.1:${orchPort})`}`,
      `${binaryStatus}`,
      `${replStatus}`
    ])
  );

  console.log("");
  console.log(
    renderBox("Quick Commands", [
      `${icons.arrow} ${ansi.white}aerograph up${ansi.reset} ${ansi.dim}(or launch)${ansi.reset}      Launch Collector, Orchestrator & Web UI`,
      `${icons.arrow} ${ansi.amber}aerograph up --repl${ansi.reset}              Launch services & open aerorepl here`,
      `${icons.arrow} ${ansi.amber}aerograph repl [args...]${ansi.reset}         Open aerorepl CLI / interactive session`,
      `${icons.arrow} ${ansi.white}aerograph status${ansi.reset}                 Check services, replay-core & aerorepl`,
      `${icons.arrow} ${ansi.white}aerograph upgrade${ansi.reset}                Check for & install the latest release`,
      `${icons.arrow} ${ansi.white}aerograph upgrade --check${ansi.reset}        Check for updates without installing`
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
    .action(async (opts: { port: number; orchPort: number; db: string; open: boolean; repl: boolean }) => {
      try {
        await runUpCommand({
          port: opts.port,
          orchPort: opts.orchPort,
          db: opts.db,
          open: opts.open,
          repl: opts.repl
        });
      } catch (err: any) {
        console.error(`${icons.err} Failed to start AeroGraph Studio: ${err?.message || err}`);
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
