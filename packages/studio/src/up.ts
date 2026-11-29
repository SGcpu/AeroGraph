import child_process from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { ansi, icons, renderBox, renderStudioBanner } from "./ui.js";
import { getInstalledStudioVersion } from "./upgrade.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type UpOptions = {
  port?: number;
  orchPort?: number;
  db?: string;
  open?: boolean;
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

export async function runUpCommand(options: UpOptions = {}): Promise<void> {
  const port = options.port ?? Number(process.env.PORT ?? 4317);
  const orchPort = options.orchPort ?? Number(process.env.ORCHESTRATOR_PORT ?? 4318);
  const dbPath = options.db ?? process.env.AFR_DB_PATH ?? path.join(".aerograph", "afr.sqlite");
  const shouldOpen = options.open !== false;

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
  const started = await startCollectorServer({
    port,
    orchestratorPort: orchPort,
    dbPath,
    webDistDir
  });

  const webUrl = `http://127.0.0.1:${started.port}`;
  const orchUrl = `http://127.0.0.1:${started.orchestratorPort}`;

  console.log("");
  console.log(
    renderBox("Services Ready", [
      `${icons.dotOn} Collector${started.webUiEnabled ? " + Web UI" : ""}:  ${ansi.brightCyan}${webUrl}${ansi.reset}`,
      `${icons.dotOn} Orchestrator:        ${ansi.cyan}${orchUrl}${ansi.reset}`,
      `${icons.dotOn} Replay Proxy:        ${ansi.dim}${binaryPath}${ansi.reset}`,
      `${icons.dotOn} SQLite Store:        ${ansi.dim}${path.resolve(dbPath)}${ansi.reset}`
    ])
  );
  console.log(`\n${icons.bullet} ${ansi.dim}Press Ctrl+C to stop all services cleanly.${ansi.reset}\n`);

  if (shouldOpen && started.webUiEnabled) {
    openBrowserUrl(webUrl);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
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
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}
