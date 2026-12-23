import child_process from "child_process";
import fs from "fs";
import https from "https";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { ansi, icons, renderBox } from "./ui.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type UpgradeOptions = {
  check?: boolean;
  tag?: string;
  currentVersion?: string;
  fetchRegistryImpl?: (url: string) => Promise<string>;
  runNpmInstallImpl?: (args: string[]) => Promise<number>;
  ensureBinaryImpl?: (version: string) => Promise<string>;
  detectPythonSdkVersionImpl?: () => string | null;
};

export function getInstalledStudioVersion(): string {
  const pkgPath = path.resolve(__dirname, "..", "package.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    if (typeof parsed.version === "string" && parsed.version.trim()) {
      return parsed.version.trim().replace(/^v/, "");
    }
  } catch {
    // fallback
  }
  return "0.5.6";
}

/**
 * Detects the installed `aerograph-sdk` version in the active virtualenv or PATH.
 * Returns null silently if Python or `aerograph-sdk` is not installed.
 */
export function detectInstalledPythonSdkVersion(cwd: string = process.cwd()): string | null {
  const candidates: string[] = [];
  for (const dir of [
    process.env.VIRTUAL_ENV,
    process.env.CONDA_PREFIX,
    path.join(cwd, ".venv"),
    path.join(cwd, "venv")
  ]) {
    if (!dir) continue;
    const py =
      process.platform === "win32"
        ? path.join(dir, "Scripts", "python.exe")
        : path.join(dir, "bin", "python");
    if (fs.existsSync(py)) candidates.push(py);
  }
  candidates.push(process.platform === "win32" ? "python" : "python3");

  for (const py of candidates) {
    try {
      const res = child_process.spawnSync(
        py,
        ["-c", "import importlib.metadata as m; print(m.version('aerograph-sdk'))"],
        { encoding: "utf-8", timeout: 2500, shell: false, stdio: ["ignore", "pipe", "ignore"] }
      );
      if (res.status === 0) {
        const ver = (res.stdout || "").trim().replace(/^v/, "");
        if (/^\d+\.\d+\.\d+/.test(ver)) return ver;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function maybeReportPythonSdkSync(targetVersion: string, options: UpgradeOptions): void {
  const detect =
    options.detectPythonSdkVersionImpl ??
    (options.fetchRegistryImpl ? null : detectInstalledPythonSdkVersion);
  if (!detect) return;

  const pyVer = detect();
  if (!pyVer) return;

  if (compareSemver(pyVer, targetVersion) < 0) {
    console.log(
      renderBox("Python SDK Notice", [
        `${icons.dotWarn} Active ${ansi.white}aerograph-sdk${ansi.reset} is ${ansi.amber}v${pyVer}${ansi.reset} ${ansi.dim}(Studio target: v${targetVersion})${ansi.reset}`,
        `${icons.bullet} Sync Python SDK: ${ansi.white}pip install -U aerograph-sdk==${targetVersion}${ansi.reset}`
      ])
    );
  } else {
    console.log(
      `${icons.ok} ${ansi.dim}Python SDK aerograph-sdk v${pyVer} is in sync.${ansi.reset}`
    );
  }
}

/**
 * Compares two semver strings (e.g. "0.5.0" vs "0.5.0").
 * Returns -1 if a < b, 0 if equal, 1 if a > b.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

function fetchHttpsText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": "aerograph-studio", Accept: "application/json" } },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Registry returned HTTP ${status} for ${url}`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
        res.on("error", reject);
      }
    );
    req.on("error", reject);
  });
}

function runNpmGlobalInstall(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child =
      process.platform === "win32"
        ? child_process.spawn(
            process.env.ComSpec || "cmd.exe",
            ["/d", "/s", "/c", "npm.cmd", ...args],
            { stdio: "inherit", shell: false }
          )
        : child_process.spawn("npm", args, {
            stdio: "inherit",
            shell: false
          });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

function resolveBinaryResolverPath(): string | null {
  const candidates = [
    path.resolve(__dirname, "..", "collector", "replay", "binaryResolver.js"),
    path.resolve(__dirname, "..", "..", "..", "apps", "collector", "dist", "replay", "binaryResolver.js")
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export async function runUpgradeCommand(options: UpgradeOptions = {}): Promise<{
  current: string;
  latest: string;
  upToDate: boolean;
  upgraded: boolean;
}> {
  const tag = options.tag ?? "latest";
  const current = (options.currentVersion ?? getInstalledStudioVersion()).replace(/^v/, "");
  const registryUrl = `https://registry.npmjs.org/@aerograph/studio/${encodeURIComponent(tag)}`;
  const fetcher = options.fetchRegistryImpl ?? fetchHttpsText;

  console.log(`${icons.arrow} Checking npm registry for @aerograph/studio (${tag})...`);

  let latest: string;
  try {
    const raw = await fetcher(registryUrl);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.version !== "string") {
      throw new Error("Invalid registry metadata response (missing version)");
    }
    latest = parsed.version.trim().replace(/^v/, "");
  } catch (err: any) {
    console.log(
      renderBox("Upgrade Check Failed", [
        `${icons.err} Could not reach npm registry: ${ansi.dim}${err?.message || err}${ansi.reset}`,
        `${icons.bullet} Manual upgrade: ${ansi.white}npm install -g @aerograph/studio@latest aerograph-studio@latest${ansi.reset}`,
        `${icons.bullet} One-shot run:   ${ansi.white}npx @aerograph/studio@latest up${ansi.reset}`
      ])
    );
    throw err;
  }

  const cmp = compareSemver(current, latest);
  if (cmp >= 0) {
    console.log(
      renderBox("AeroGraph Studio is Up to Date", [
        `${icons.ok} Installed: ${ansi.bold}v${current}${ansi.reset}`,
        `${icons.dotOn} Registry:  ${ansi.green}v${latest}${ansi.reset} (${tag})`
      ])
    );
    maybeReportPythonSdkSync(latest, options);
    return { current, latest, upToDate: true, upgraded: false };
  }

  console.log(
    renderBox("Update Available", [
      `${icons.dotWarn} Installed: ${ansi.amber}v${current}${ansi.reset}`,
      `${icons.dotOn} Latest:    ${ansi.green}${ansi.bold}v${latest}${ansi.reset} (${tag})`
    ])
  );

  if (options.check) {
    console.log(
      `\n${icons.arrow} Run ${ansi.white}aerograph-studio upgrade${ansi.reset} to install v${latest}.\n`
    );
    maybeReportPythonSdkSync(latest, options);
    return { current, latest, upToDate: false, upgraded: false };
  }

  console.log(`\n${icons.arrow} Installing @aerograph/studio@${latest} and aerograph-studio@${latest}...`);
  const installer = options.runNpmInstallImpl ?? runNpmGlobalInstall;
  let exitCode: number;
  try {
    exitCode = await installer([
      "install",
      "-g",
      `@aerograph/studio@${latest}`,
      `aerograph-studio@${latest}`
    ]);
  } catch (err: any) {
    console.log(
      renderBox("Automatic Upgrade Failed", [
        `${icons.err} Failed to launch npm: ${ansi.dim}${err?.message || err}${ansi.reset}`,
        `${icons.bullet} Run manually:`,
        `  ${ansi.white}npm install -g @aerograph/studio@${latest} aerograph-studio@${latest}${ansi.reset}`
      ])
    );
    throw err;
  }

  if (exitCode !== 0) {
    console.log(
      renderBox("Automatic Upgrade Failed", [
        `${icons.err} npm install exited with code ${exitCode}`,
        `${icons.bullet} Try with elevated permissions or run:`,
        `  ${ansi.white}npm install -g @aerograph/studio@${latest} aerograph-studio@${latest}${ansi.reset}`,
        `${icons.bullet} Or run without global install:`,
        `  ${ansi.white}npx @aerograph/studio@${latest} up${ansi.reset}`
      ])
    );
    throw new Error(`npm install exited with code ${exitCode}`);
  }

  // Pre-fetch and SHA-256 verify aerograph-replay-core for the new version (best effort)
  try {
    if (options.ensureBinaryImpl) {
      await options.ensureBinaryImpl(latest);
    } else {
      const resolverPath = resolveBinaryResolverPath();
      if (resolverPath) {
        const { ensureReplayCoreBinary } = await import(pathToFileURL(resolverPath).href);
        await ensureReplayCoreBinary({
          version: latest,
          onProgress: (msg: string) => console.log(`  ${icons.bullet} ${ansi.dim}${msg}${ansi.reset}`)
        });
      }
    }
  } catch {
    // Non-fatal: binary will still be fetched on first `up` if release assets are pending
  }

  console.log(
    renderBox("Upgrade Complete", [
      `${icons.ok} Upgraded ${ansi.dim}v${current}${ansi.reset} ${icons.arrow} ${ansi.green}${ansi.bold}v${latest}${ansi.reset}`,
      `${icons.bullet} Launch with: ${ansi.white}aerograph-studio up${ansi.reset}`
    ])
  );
  maybeReportPythonSdkSync(latest, options);

  return { current, latest, upToDate: false, upgraded: true };
}
