import child_process from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type UpOptions = {
  port?: number;
  orchPort?: number;
  db?: string;
  open?: boolean;
};

function resolveCollectorModule(subpath: string): string {
  const candidates = [
    path.resolve(__dirname, "..", "..", "..", "apps", "collector", "dist", subpath),
    path.resolve(process.cwd(), "apps", "collector", "dist", subpath)
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Could not find built collector module (${subpath}). Run "npm run build" first.`
  );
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
    // Non-fatal if browser open fails in headless environments
  }
}

export async function runUpCommand(options: UpOptions = {}): Promise<void> {
  const port = options.port ?? Number(process.env.PORT ?? 4317);
  const orchPort = options.orchPort ?? Number(process.env.ORCHESTRATOR_PORT ?? 4318);
  const dbPath = options.db ?? process.env.AFR_DB_PATH ?? path.join(".aerograph", "afr.sqlite");
  const shouldOpen = options.open !== false;

  const resolverPath = resolveCollectorModule(path.join("replay", "binaryResolver.js"));
  const serverPath = resolveCollectorModule("server.js");

  const { ensureReplayCoreBinary } = await import(pathToFileURL(resolverPath).href);
  const { startCollectorServer } = await import(pathToFileURL(serverPath).href);

  console.log("[aerograph] Checking aerograph-replay-core binary...");
  const binaryPath = await ensureReplayCoreBinary({
    onProgress: (msg: string) => console.log(`[aerograph] ${msg}`)
  });
  console.log(`[aerograph] Using replay-core: ${binaryPath}`);

  const started = await startCollectorServer({
    port,
    orchestratorPort: orchPort,
    dbPath
  });

  const webUrl = `http://127.0.0.1:${started.port}`;
  const orchUrl = `http://127.0.0.1:${started.orchestratorPort}`;

  console.log("");
  console.log("AeroGraph is running:");
  console.log(`  Collector${started.webUiEnabled ? " + Web UI" : ""}: ${webUrl}`);
  console.log(`  Orchestrator:       ${orchUrl}`);
  console.log(`  SQLite DB:          ${path.resolve(dbPath)}`);
  if (!started.webUiEnabled) {
    console.log(`  Note: Web UI dist not found. Run "npm run build -w apps-web" to serve UI on ${webUrl}.`);
  }
  console.log("Press Ctrl+C to stop.");
  console.log("");

  if (shouldOpen && started.webUiEnabled) {
    openBrowserUrl(webUrl);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[aerograph] Received ${signal}, shutting down cleanly...`);
    try {
      await started.close();
      process.exit(0);
    } catch (err: any) {
      console.error(`[aerograph] Shutdown error: ${err?.message || err}`);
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
