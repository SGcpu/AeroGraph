import child_process from "child_process";
import fs from "fs";
import path from "path";
import readline from "readline";
import { fileURLToPath, pathToFileURL } from "url";
import { clearDaemonState, spawnStudioDaemon, writeDaemonState } from "./daemon.js";
import { emitDemoTrace } from "./demo.js";
import { resolveAeroreplCliPath, runAeroreplSubprocess } from "./repl.js";
import { ansi, icons, renderBox, renderStudioBanner } from "./ui.js";
import { getInstalledStudioVersion } from "./upgrade.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type UpOptions = {
  port?: number;
  orchPort?: number;
  db?: string;
  open?: boolean;
  repl?: boolean;
  daemon?: boolean;
  verbose?: boolean;
  cliEntryPath?: string;
};

export function resolveCollectorModule(subpath: string): string {
  const candidates = [
    path.resolve(__dirname, "..", "collector", subpath),
    path.resolve(__dirname, "..", "..", "..", "apps", "collector", "dist", subpath),
    path.resolve(process.cwd(), "apps", "collector", "dist", subpath)
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Could not find built collector module (${subpath}). Rebuild @aerograph/studio or run "npm run build".`
  );
}

function resolveBundledWebDist(): string | undefined {
  const candidates = [
    path.resolve(__dirname, "..", "web-dist"),
    path.resolve(__dirname, "..", "..", "..", "apps", "web", "dist")
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return undefined;
}

export function openBrowserUrl(url: string): void {
  try {
    if (process.platform === "win32") {
      child_process.spawn("cmd", ["/c", "start", "", url], {
        stdio: "ignore",
        detached: true,
        shell: false
      }).unref();
    } else if (process.platform === "darwin") {
      child_process.spawn("open", [url], {
        stdio: "ignore",
        detached: true,
        shell: false
      }).unref();
    } else {
      child_process.spawn("xdg-open", [url], {
        stdio: "ignore",
        detached: true,
        shell: false
      }).unref();
    }
  } catch {
    // Non-fatal in headless environments
  }
}

async function fetchLiveSummary(webUrl: string, orchUrl: string): Promise<{
  totalTraces: number;
  forkedTraces: number;
  savedTokens: number;
  activeRuns: number;
}> {
  let totalTraces = 0;
  let forkedTraces = 0;
  let savedTokens = 0;
  let activeRuns = 0;
  try {
    const res = await fetch(`${webUrl}/v1/traces`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const data = (await res.json()) as { traces?: any[] };
      const list = Array.isArray(data?.traces) ? data.traces : [];
      totalTraces = list.length;
      for (const t of list) {
        if (t?.derivedFrom || t?.summary?.mode === "fork" || t?.mode === "fork") forkedTraces++;
        if (typeof t?.summary?.tokensSaved === "number") savedTokens += t.summary.tokensSaved;
      }
    }
  } catch {
    // ignore
  }
  try {
    const res = await fetch(`${orchUrl}/v1/runs`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const runs = (await res.json()) as any[];
      if (Array.isArray(runs)) {
        activeRuns = runs.filter((r) => r?.status === "running" || r?.status === "pending").length;
      }
    }
  } catch {
    // ignore
  }
  return { totalTraces, forkedTraces, savedTokens, activeRuns };
}

export async function runUpCommand(options: UpOptions = {}): Promise<void> {
  const port = options.port ?? Number(process.env.PORT ?? 4317);
  const orchPort = options.orchPort ?? Number(process.env.ORCHESTRATOR_PORT ?? 4318);
  const dbPath = options.db ?? process.env.AFR_DB_PATH ?? path.join(".aerograph", "afr.sqlite");
  const isDaemonChild = process.env.AEROGRAPH_DAEMON_CHILD === "1";
  const shouldOpen = !isDaemonChild && options.open !== false;
  const verbose = Boolean(options.verbose);

  if (options.daemon && !isDaemonChild) {
    const cliEntry = options.cliEntryPath ?? path.resolve(__dirname, "cli.js");
    const state = await spawnStudioDaemon({
      cliEntryPath: cliEntry,
      port,
      orchPort,
      dbPath,
      verbose
    });
    console.log(renderStudioBanner(getInstalledStudioVersion()));
    console.log(
      renderBox("Studio Running in Background", [
        `${icons.dotOn} PID:                 ${ansi.white}${state.pid}${ansi.reset}`,
        `${icons.dotOn} Collector + Web UI:  ${ansi.white}http://127.0.0.1:${state.port}${ansi.reset}`,
        `${icons.dotOn} Orchestrator:        ${ansi.silver}http://127.0.0.1:${state.orchPort}${ansi.reset}`,
        `${icons.dotOn} Logs:                ${ansi.dim}${state.logFile}${ansi.reset}`,
        `${icons.arrow} Stop with:           ${ansi.amber}aerograph down${ansi.reset}`
      ])
    );
    if (options.open !== false) {
      openBrowserUrl(`http://127.0.0.1:${state.port}`);
    }
    return;
  }

  console.log(renderStudioBanner(getInstalledStudioVersion()));

  const resolverPath = resolveCollectorModule(path.join("replay", "binaryResolver.js"));
  const serverPath = resolveCollectorModule("server.js");

  const { ensureReplayCoreBinary } = await import(pathToFileURL(resolverPath).href);
  const { startCollectorServer } = await import(pathToFileURL(serverPath).href);

  console.log(`${icons.arrow} Resolving ${ansi.bold}aerograph-replay-core${ansi.reset}...`);
  const binaryPath = await ensureReplayCoreBinary({
    onProgress: (msg: string) => console.log(`  ${icons.bullet} ${ansi.dim}${msg}${ansi.reset}`)
  });

  const webDistDir = resolveBundledWebDist();
  let started: any;
  try {
    started = await startCollectorServer({
      port,
      orchestratorPort: orchPort,
      dbPath,
      webDistDir,
      verboseLogs: verbose
    });
  } catch (err: any) {
    if (/already in use|EADDRINUSE/i.test(err?.message || "")) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(800) });
        if (res.ok) {
          console.log(
            renderBox("AeroGraph Studio Already Running", [
              `${icons.dotOn} Collector + Web UI: ${ansi.white}http://127.0.0.1:${port}${ansi.reset}`,
              `${icons.arrow} Open UI:            ${ansi.amber}aerograph open${ansi.reset}`,
              `${icons.arrow} Open aerorepl:      ${ansi.amber}aerograph repl${ansi.reset}`,
              `${icons.arrow} Stop background:    ${ansi.white}aerograph down${ansi.reset}`
            ])
          );
          if (shouldOpen) openBrowserUrl(`http://127.0.0.1:${port}`);
          return;
        }
      } catch {
        // another process owns the port
      }
      throw new Error(
        `Port ${port} is already in use by another process. Retry with: aerograph up --port ${port + 2} --orch-port ${orchPort + 2}`
      );
    }
    throw err;
  }

  if (isDaemonChild) {
    writeDaemonState({
      pid: process.pid,
      port: started.port,
      orchPort: started.orchestratorPort,
      dbPath: path.resolve(dbPath),
      logFile: path.join(path.dirname(path.resolve(dbPath)), "studio.log"),
      startedAt: new Date().toISOString()
    });
  }

  const webUrl = `http://127.0.0.1:${started.port}`;
  const orchUrl = `http://127.0.0.1:${started.orchestratorPort}`;
  const replAvailable = Boolean(resolveAeroreplCliPath());

  const readyLines = [
    `${icons.dotOn} Collector${started.webUiEnabled ? " + Web UI" : ""}:  ${ansi.white}${webUrl}${ansi.reset}`,
    `${icons.dotOn} Orchestrator:        ${ansi.silver}${orchUrl}${ansi.reset}`,
    `${icons.dotOn} Replay Proxy:        ${ansi.dim}${binaryPath}${ansi.reset}`,
    `${icons.dotOn} SQLite Store:        ${ansi.dim}${path.resolve(dbPath)}${ansi.reset}`,
    replAvailable
      ? `${icons.dotOn} aerorepl CLI:        ${ansi.amber}aerograph repl${ansi.reset} ${ansi.dim}(bundled)${ansi.reset}`
      : `${icons.dotWarn} aerorepl CLI:        ${ansi.dim}Not bundled${ansi.reset}`
  ];

  console.log("");
  console.log(renderBox("Services Ready", readyLines));

  if (shouldOpen && started.webUiEnabled) {
    openBrowserUrl(webUrl);
  }

  // First-run onboarding check (non-blocking)
  const initialSummary = await fetchLiveSummary(webUrl, orchUrl);
  if (initialSummary.totalTraces === 0 && !isDaemonChild) {
    console.log(
      `\n${icons.dotWarn} ${ansi.amber}First run?${ansi.reset} No traces recorded yet. Type ${ansi.amber}d${ansi.reset} + Enter (or run ${ansi.white}aerograph demo${ansi.reset}) to load a sample RAG trace.`
    );
  }

  let shuttingDown = false;
  let replActive = false;
  let rl: readline.Interface | null = null;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    rl?.close();
    rl = null;
    if (isDaemonChild) clearDaemonState();
    console.log(`\n${icons.arrow} Received ${signal}, shutting down cleanly...`);
    try {
      await started.close();
      console.log(`${icons.ok} All AeroGraph Studio services stopped.`);
      process.exit(0);
    } catch (err: any) {
      console.error(`${icons.err} Shutdown error: ${err?.message || err}`);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => {
    if (replActive) return;
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  const printHotkeyBar = () => {
    const logState = typeof started.getVerboseLogs === "function" && started.getVerboseLogs() ? "on" : "off";
    console.log(
      `\n${icons.bullet} ${ansi.dim}Hotkeys (+ Enter): ${ansi.amber}r${ansi.dim}=aerorepl  ${ansi.white}o${ansi.dim}=open UI  ${ansi.white}s${ansi.dim}=summary  ${ansi.white}l${ansi.dim}=logs(${logState})  ${ansi.white}d${ansi.dim}=demo trace  ${ansi.white}q${ansi.dim}=quit${ansi.reset}\n`
    );
  };

  const openInteractiveRepl = async () => {
    if (!replAvailable || replActive || shuttingDown) return;
    replActive = true;
    rl?.pause();
    console.log(`\n${icons.arrow} Opening ${ansi.bold}${ansi.white}aerorepl${ansi.reset} ${ansi.dim}(exit to return to Studio)...${ansi.reset}`);
    try {
      await runAeroreplSubprocess([], {
        port: started.port,
        orchPort: started.orchestratorPort
      });
    } catch (err: any) {
      console.error(`${icons.err} Failed to launch aerorepl: ${err?.message || err}`);
    } finally {
      replActive = false;
      if (!shuttingDown) {
        printHotkeyBar();
        rl?.resume();
      }
    }
  };

  const runDemo = async () => {
    try {
      const demo = await emitDemoTrace(webUrl);
      console.log(
        `${icons.ok} Loaded demo trace ${ansi.amber}${demo.parentTraceId}${ansi.reset} (${demo.eventCount} events, project: ${demo.projectId})`
      );
      if (!isDaemonChild && started.webUiEnabled) {
        openBrowserUrl(`${webUrl}/?traceId=${encodeURIComponent(demo.parentTraceId)}&view=trace`);
      }
    } catch (err: any) {
      console.error(`${icons.err} Failed to emit demo trace: ${err?.message || err}`);
    }
  };

  if (process.stdin.isTTY && !isDaemonChild) {
    printHotkeyBar();
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on("line", (line) => {
      if (replActive || shuttingDown) return;
      const cmd = line.trim().toLowerCase();
      if (cmd === "r" || cmd === "repl" || cmd === "aerorepl") {
        void openInteractiveRepl();
      } else if (cmd === "o" || cmd === "open") {
        openBrowserUrl(webUrl);
        console.log(`${icons.ok} Reopened Web Studio at ${ansi.white}${webUrl}${ansi.reset}`);
      } else if (cmd === "s" || cmd === "summary" || cmd === "stats") {
        void fetchLiveSummary(webUrl, orchUrl).then((sum) => {
          console.log(
            renderBox("Live Studio Summary", [
              `${icons.bullet} Traces recorded:   ${ansi.white}${sum.totalTraces}${ansi.reset} ${ansi.dim}(${sum.forkedTraces} forked)${ansi.reset}`,
              `${icons.bullet} Tokens saved:      ${ansi.green}${sum.savedTokens.toLocaleString()}${ansi.reset} ${ansi.dim}(cached replay)${ansi.reset}`,
              `${icons.bullet} Active runs:       ${sum.activeRuns > 0 ? `${ansi.amber}${sum.activeRuns}${ansi.reset}` : `${ansi.dim}0${ansi.reset}`}`,
              `${icons.bullet} Verbose logs:      ${typeof started.getVerboseLogs === "function" && started.getVerboseLogs() ? `${ansi.green}ON${ansi.reset}` : `${ansi.dim}OFF${ansi.reset}`}`
            ])
          );
        });
      } else if (cmd === "l" || cmd === "logs") {
        if (typeof started.setVerboseLogs === "function" && typeof started.getVerboseLogs === "function") {
          const next = !started.getVerboseLogs();
          started.setVerboseLogs(next);
          console.log(
            `${icons.ok} Verbose Collector request logs: ${next ? `${ansi.green}ON${ansi.reset}` : `${ansi.dim}OFF${ansi.reset}`}`
          );
        } else {
          console.log(`${icons.dotWarn} Verbose log toggle unavailable in this Collector build.`);
        }
      } else if (cmd === "d" || cmd === "demo") {
        void runDemo();
      } else if (cmd === "q" || cmd === "quit" || cmd === "exit") {
        void shutdown("quit");
      } else if (cmd === "h" || cmd === "help" || cmd === "?") {
        printHotkeyBar();
      }
    });
  } else {
    console.log(`\n${icons.bullet} ${ansi.dim}Press Ctrl+C to stop all services cleanly.${ansi.reset}\n`);
  }

  if (options.repl && replAvailable && !isDaemonChild) {
    await openInteractiveRepl();
  }
}
