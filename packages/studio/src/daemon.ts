import child_process from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

export interface StudioDaemonState {
  pid: number;
  port: number;
  orchPort: number;
  dbPath: string;
  logFile: string;
  startedAt: string;
}

export function getStudioHomeDir(): string {
  return path.join(os.homedir(), ".aerograph");
}

export function getDaemonPidFile(): string {
  return path.join(getStudioHomeDir(), "studio.pid.json");
}

export function getDaemonLogFile(): string {
  return path.join(getStudioHomeDir(), "studio.log");
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === "EPERM";
  }
}

export function readDaemonState(): StudioDaemonState | null {
  const pidFile = getDaemonPidFile();
  if (!fs.existsSync(pidFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pidFile, "utf-8")) as StudioDaemonState;
    if (!parsed || !Number.isInteger(parsed.pid)) return null;
    if (!isPidAlive(parsed.pid)) {
      clearDaemonState();
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeDaemonState(state: StudioDaemonState): void {
  const dir = getStudioHomeDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(getDaemonPidFile(), JSON.stringify(state, null, 2) + "\n", "utf-8");
}

export function clearDaemonState(): void {
  const pidFile = getDaemonPidFile();
  try {
    if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
  } catch {
    // ignore
  }
}

export async function waitForHealth(url: string, timeoutMs = 10000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

export interface SpawnDaemonOptions {
  cliEntryPath: string;
  port: number;
  orchPort: number;
  dbPath: string;
  verbose?: boolean;
}

export async function spawnStudioDaemon(opts: SpawnDaemonOptions): Promise<StudioDaemonState> {
  const dir = getStudioHomeDir();
  fs.mkdirSync(dir, { recursive: true });
  const logFile = getDaemonLogFile();
  const logFd = fs.openSync(logFile, "a");

  const args = [
    opts.cliEntryPath,
    "up",
    "--port",
    String(opts.port),
    "--orch-port",
    String(opts.orchPort),
    "--db",
    opts.dbPath,
    "--no-open"
  ];
  if (opts.verbose) {
    args.push("--verbose");
  }

  const child = child_process.spawn(process.execPath, args, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AEROGRAPH_DAEMON_CHILD: "1",
      FORCE_COLOR: "0"
    },
    detached: true,
    stdio: ["ignore", logFd, logFd],
    shell: false
  });
  fs.closeSync(logFd);

  if (!child.pid) {
    throw new Error("Failed to spawn background AeroGraph Studio process.");
  }

  const state: StudioDaemonState = {
    pid: child.pid,
    port: opts.port,
    orchPort: opts.orchPort,
    dbPath: path.resolve(opts.dbPath),
    logFile,
    startedAt: new Date().toISOString()
  };
  writeDaemonState(state);
  child.unref();

  const healthy = await waitForHealth(`http://127.0.0.1:${opts.port}/health`, 12000);
  if (!healthy) {
    clearDaemonState();
    throw new Error(
      `Background Studio process (PID ${child.pid}) did not become healthy in time. Check logs at ${logFile}`
    );
  }
  return state;
}

export async function stopStudioDaemon(): Promise<{ stopped: boolean; state: StudioDaemonState | null }> {
  const state = readDaemonState();
  if (!state) {
    return { stopped: false, state: null };
  }

  try {
    process.kill(state.pid, "SIGTERM");
  } catch {
    // fallback if already gone
  }

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && isPidAlive(state.pid)) {
    await new Promise((r) => setTimeout(r, 150));
  }

  if (isPidAlive(state.pid)) {
    try {
      process.kill(state.pid, "SIGKILL");
    } catch {
      // ignore
    }
  }

  clearDaemonState();
  return { stopped: true, state };
}
