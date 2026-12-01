import crypto from "crypto";
import fs from "fs";
import https from "https";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_RELEASE_BASE = "https://github.com/SGcpu/AeroGraph/releases/download";

export type PlatformTarget = {
  assetName: string;
  localExt: string;
};

export type ResolveBinaryOptions = {
  version?: string;
  cacheRoot?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  releaseBaseUrl?: string;
  fetchImpl?: (url: string) => Promise<Buffer>;
  onProgress?: (message: string) => void;
};

/**
 * Reads the package version from apps/collector/package.json (or falls back to 0.5.0).
 */
export function getCollectorVersion(): string {
  const candidates = [
    path.resolve(__dirname, "..", "..", "package.json"),
    path.resolve(__dirname, "..", "..", "..", "package.json")
  ];
  for (const pkgPath of candidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
        if (typeof parsed.version === "string" && parsed.version.trim()) {
          return parsed.version.trim().replace(/^v/, "");
        }
      }
    } catch {
      // ignore and continue
    }
  }
  return "0.5.0";
}

/**
 * Maps OS + CPU architecture to the exact GitHub Release asset name.
 */
export function getPlatformTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): PlatformTarget {
  if (platform === "darwin" && arch === "arm64") {
    return { assetName: "aerograph-replay-core-darwin-arm64", localExt: "" };
  }
  if (platform === "darwin" && arch === "x64") {
    return { assetName: "aerograph-replay-core-darwin-amd64", localExt: "" };
  }
  if (platform === "linux" && arch === "x64") {
    return { assetName: "aerograph-replay-core-linux-amd64", localExt: "" };
  }
  if (platform === "linux" && arch === "arm64") {
    return { assetName: "aerograph-replay-core-linux-arm64", localExt: "" };
  }
  if (platform === "win32" && arch === "x64") {
    return { assetName: "aerograph-replay-core-windows-amd64.exe", localExt: ".exe" };
  }
  throw new Error(
    `Unsupported platform/arch for aerograph-replay-core: ${platform}/${arch}. ` +
      `Build from source in packages/replay-core and set AERO_REPLAY_CORE_BIN.`
  );
}

/**
 * Returns the deterministic cache path: ~/.aerograph/bin/v<version>/aerograph-replay-core(.exe)
 */
export function getCachedBinaryPath(options: ResolveBinaryOptions = {}): string {
  const version = (options.version ?? getCollectorVersion()).replace(/^v/, "");
  const cacheRoot = options.cacheRoot ?? path.join(os.homedir(), ".aerograph", "bin");
  const { localExt } = getPlatformTarget(options.platform, options.arch);
  return path.join(cacheRoot, `v${version}`, `aerograph-replay-core${localExt}`);
}

/**
 * Synchronous resolution for existing local/env/cached binaries.
 * Order:
 *   1. AERO_REPLAY_CORE_BIN env var
 *   2. Local repo packages/replay-core/bin/aerograph-replay-core(.exe)
 *   3. Cached ~/.aerograph/bin/v<version>/aerograph-replay-core(.exe)
 * Returns null if none exist on disk yet.
 */
export function resolveLocalBinarySync(options: ResolveBinaryOptions = {}): string | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const cwd = options.cwd ?? process.cwd();
  const ext = platform === "win32" ? ".exe" : "";

  if (env.AERO_REPLAY_CORE_BIN && fs.existsSync(env.AERO_REPLAY_CORE_BIN)) {
    return env.AERO_REPLAY_CORE_BIN;
  }

  const repoBinary = path.resolve(cwd, "packages", "replay-core", "bin", `aerograph-replay-core${ext}`);
  if (fs.existsSync(repoBinary)) {
    return repoBinary;
  }

  const relativeBinary = path.resolve(
    __dirname,
    "..",
    "..",
    "..",
    "..",
    "packages",
    "replay-core",
    "bin",
    `aerograph-replay-core${ext}`
  );
  if (fs.existsSync(relativeBinary)) {
    return relativeBinary;
  }

  try {
    const cached = getCachedBinaryPath(options);
    if (fs.existsSync(cached)) {
      return cached;
    }
  } catch {
    // unsupported platform when checking cache
  }

  return null;
}

/**
 * Checks whether `aerograph-replay-core(.exe)` is available on the system PATH.
 */
export function findInPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const ext = platform === "win32" ? ".exe" : "";
  const binName = `aerograph-replay-core${ext}`;
  const pathEnv = env.PATH || env.Path || "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, binName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore unreadable PATH entries
    }
  }
  return null;
}

/**
 * Parses a sha256sum-formatted checksums.txt and returns the expected 64-char hex digest for assetName.
 */
export function parseChecksumForAsset(checksumsText: string, assetName: string): string {
  const lines = checksumsText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Format: "<sha256>  <filename>" or "<sha256> *<filename>" or "<sha256> <filename>"
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const [, hash, file] = match;
    if (path.basename(file.trim()) === assetName) {
      return hash.toLowerCase();
    }
  }
  throw new Error(`Checksum entry for "${assetName}" not found in checksums.txt`);
}

/**
 * Fetches a URL over HTTPS, following up to 5 redirects (GitHub Releases uses 302 to S3/objects).
 */
export function httpsGetBuffer(url: string, maxRedirects = 5): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      reject(new Error(`Refusing non-HTTPS download URL: ${url}`));
      return;
    }

    const req = https.get(url, { headers: { "User-Agent": "aerograph-cli" } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (maxRedirects <= 0) {
          reject(new Error(`Too many redirects fetching ${url}`));
          return;
        }
        const nextUrl = new URL(res.headers.location, url).toString();
        httpsGetBuffer(nextUrl, maxRedirects - 1).then(resolve, reject);
        return;
      }

      if (status < 200 || status >= 300) {
        res.resume();
        reject(new Error(`HTTP ${status} fetching ${url}`));
        return;
      }

      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });

    req.on("error", reject);
  });
}

/**
 * Ensures `aerograph-replay-core` is available locally.
 * Resolution order:
 *   1. AERO_REPLAY_CORE_BIN env var
 *   2. Local repo packages/replay-core/bin/aerograph-replay-core(.exe)
 *   3. Cached ~/.aerograph/bin/v<version>/aerograph-replay-core(.exe)
 *   4. On-demand HTTPS download from GitHub Releases + mandatory SHA-256 verification
 *   5. System PATH fallback (only if download fails due to network/offline)
 */
export async function ensureReplayCoreBinary(options: ResolveBinaryOptions = {}): Promise<string> {
  const local = resolveLocalBinarySync(options);
  if (local) {
    return local;
  }

  const version = (options.version ?? getCollectorVersion()).replace(/^v/, "");
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const { assetName } = getPlatformTarget(platform, arch);
  const cachedPath = getCachedBinaryPath({ ...options, version, platform, arch });
  const releaseBase = (options.releaseBaseUrl ?? DEFAULT_RELEASE_BASE).replace(/\/+$/, "");

  // Enforce strict GitHub Releases origin unless explicitly overridden in tests
  if (!options.releaseBaseUrl && !releaseBase.startsWith(DEFAULT_RELEASE_BASE)) {
    throw new Error(`Untrusted release base URL: ${releaseBase}`);
  }

  const checksumsUrl = `${releaseBase}/v${version}/checksums.txt`;
  const binaryUrl = `${releaseBase}/v${version}/${assetName}`;
  const fetcher = options.fetchImpl ?? ((u: string) => httpsGetBuffer(u));

  let effectiveVersion = version;
  let checksumsBuf: Buffer;
  try {
    options.onProgress?.(`Downloading checksums from ${checksumsUrl}...`);
    checksumsBuf = await fetcher(checksumsUrl);
  } catch (err: any) {
    // If a CLI patch release (e.g. 0.5.1) has no separate binary release, fall back to v<major>.<minor>.0
    const patchFallback = version.replace(/^(\d+\.\d+)\.\d+$/, "$1.0");
    if (patchFallback !== version && /HTTP 404/i.test(err?.message || "")) {
      const fallbackChecksumsUrl = `${releaseBase}/v${patchFallback}/checksums.txt`;
      try {
        options.onProgress?.(`No v${version} binary release; falling back to v${patchFallback}...`);
        checksumsBuf = await fetcher(fallbackChecksumsUrl);
        effectiveVersion = patchFallback;
      } catch (fallbackErr: any) {
        const inPath = findInPath(platform, options.env ?? process.env);
        if (inPath) return inPath;
        throw new Error(
          `Failed to download aerograph-replay-core checksums (${fallbackErr?.message || fallbackErr}). ` +
            `If offline, build packages/replay-core or set AERO_REPLAY_CORE_BIN.`
        );
      }
    } else {
      const inPath = findInPath(platform, options.env ?? process.env);
      if (inPath) return inPath;
      throw new Error(
        `Failed to download aerograph-replay-core checksums (${err?.message || err}). ` +
          `If offline, build packages/replay-core or set AERO_REPLAY_CORE_BIN.`
      );
    }
  }

  const effectiveBinaryUrl =
    effectiveVersion === version
      ? binaryUrl
      : `${releaseBase}/v${effectiveVersion}/${assetName}`;

  const expectedHash = parseChecksumForAsset(checksumsBuf.toString("utf-8"), assetName);

  options.onProgress?.(`Downloading ${assetName} (v${effectiveVersion})...`);
  let binaryBuf: Buffer;
  try {
    binaryBuf = await fetcher(effectiveBinaryUrl);
  } catch (err: any) {
    const inPath = findInPath(platform, options.env ?? process.env);
    if (inPath) return inPath;
    throw new Error(
      `Failed to download ${assetName} (${err?.message || err}). ` +
        `If offline, build packages/replay-core or set AERO_REPLAY_CORE_BIN.`
    );
  }

  const cacheDir = path.dirname(cachedPath);
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmpPath = path.join(
    cacheDir,
    `${path.basename(cachedPath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  );

  try {
    fs.writeFileSync(tmpPath, binaryBuf);
    const actualHash = crypto.createHash("sha256").update(binaryBuf).digest("hex").toLowerCase();
    if (actualHash !== expectedHash) {
      throw new Error(
        `SHA-256 checksum mismatch for ${assetName}: expected ${expectedHash}, got ${actualHash}. Aborting.`
      );
    }

    if (platform !== "win32") {
      fs.chmodSync(tmpPath, 0o755);
    }

    fs.renameSync(tmpPath, cachedPath);
    options.onProgress?.(`Verified and cached ${assetName} at ${cachedPath}`);
    return cachedPath;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}
