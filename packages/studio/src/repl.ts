import child_process from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AeroreplLaunchOptions {
  port?: number;
  orchPort?: number;
  cwd?: string;
}

/**
 * Resolves the bundled or workspace `aerorepl` CLI entrypoint (`cli.js`).
 */
export function resolveAeroreplCliPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "..", "aerorepl", "cli.js"),
    path.resolve(__dirname, "..", "..", "aerorepl", "dist", "cli.js"),
    path.resolve(process.cwd(), "packages", "aerorepl", "dist", "cli.js")
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Launches `aerorepl` in the current terminal with inherited stdio so interactive
 * sessions, prompts, colors, and flags pass straight through cleanly.
 */
export function runAeroreplSubprocess(
  args: string[] = [],
  options: AeroreplLaunchOptions = {}
): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options.port) {
    env.AEROGRAPH_COLLECTOR_URL = `http://127.0.0.1:${options.port}`;
  }
  if (options.orchPort) {
    env.AEROGRAPH_ORCHESTRATOR_URL = `http://127.0.0.1:${options.orchPort}`;
  }

  const cliPath = resolveAeroreplCliPath();
  if (!cliPath) {
    throw new Error(
      'Could not locate bundled aerorepl CLI. Rebuild @aerograph/studio or run "npm run build -w @aerograph/aerorepl".'
    );
  }

  return new Promise((resolve, reject) => {
    const child = child_process.spawn(process.execPath, [cliPath, ...args], {
      cwd: options.cwd ?? process.cwd(),
      env,
      stdio: "inherit",
      shell: false
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 0));
  });
}
