import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureReplayCoreBinary,
  getCachedBinaryPath,
  getPlatformTarget,
  parseChecksumForAsset,
  resolveLocalBinarySync
} from "./binaryResolver.js";

describe("binaryResolver", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aerograph-bin-test-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("maps all 5 supported platform/arch targets", () => {
    expect(getPlatformTarget("darwin", "arm64").assetName).toBe("aerograph-replay-core-darwin-arm64");
    expect(getPlatformTarget("darwin", "x64").assetName).toBe("aerograph-replay-core-darwin-amd64");
    expect(getPlatformTarget("linux", "x64").assetName).toBe("aerograph-replay-core-linux-amd64");
    expect(getPlatformTarget("linux", "arm64").assetName).toBe("aerograph-replay-core-linux-arm64");
    expect(getPlatformTarget("win32", "x64").assetName).toBe("aerograph-replay-core-windows-amd64.exe");
  });

  it("prioritizes AERO_REPLAY_CORE_BIN over local repo and cache", () => {
    const customBin = path.join(tmpDir, "custom-replay-core");
    fs.writeFileSync(customBin, "custom");

    const repoBinDir = path.join(tmpDir, "repo", "packages", "replay-core", "bin");
    fs.mkdirSync(repoBinDir, { recursive: true });
    fs.writeFileSync(path.join(repoBinDir, "aerograph-replay-core"), "repo");

    const resolved = resolveLocalBinarySync({
      env: { AERO_REPLAY_CORE_BIN: customBin },
      cwd: path.join(tmpDir, "repo"),
      platform: "linux",
      arch: "x64"
    });
    expect(resolved).toBe(customBin);
  });

  it("resolves cached binary when local repo binary is absent", () => {
    const cacheRoot = path.join(tmpDir, "cache");
    const cached = getCachedBinaryPath({
      version: "0.5.0",
      cacheRoot,
      platform: "linux",
      arch: "x64"
    });
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(cached, "cached-bin");

    const resolved = resolveLocalBinarySync({
      version: "0.5.0",
      cacheRoot,
      cwd: tmpDir,
      env: {},
      platform: "linux",
      arch: "x64"
    });
    expect(resolved).toBe(cached);
  });

  it("downloads binary on demand, verifies SHA-256, and writes atomically to cache", async () => {
    const cacheRoot = path.join(tmpDir, "cache");
    const fakeBinary = Buffer.from("fake-replay-core-binary-content");
    const sha = crypto.createHash("sha256").update(fakeBinary).digest("hex");
    const checksums = `${sha}  aerograph-replay-core-linux-amd64\n`;

    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/checksums.txt")) {
        return Buffer.from(checksums, "utf-8");
      }
      if (url.endsWith("/aerograph-replay-core-linux-amd64")) {
        return fakeBinary;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const resolved = await ensureReplayCoreBinary({
      version: "0.5.0",
      cacheRoot,
      cwd: tmpDir,
      env: {},
      platform: "linux",
      arch: "x64",
      fetchImpl
    });

    expect(resolved).toBe(
      path.join(cacheRoot, "v0.5.0", "aerograph-replay-core")
    );
    expect(fs.existsSync(resolved)).toBe(true);
    expect(fs.readFileSync(resolved).equals(fakeBinary)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects tampered binary with SHA-256 mismatch and deletes temp file", async () => {
    const cacheRoot = path.join(tmpDir, "cache");
    const goodBinary = Buffer.from("legit-binary");
    const tamperedBinary = Buffer.from("tampered-binary");
    const goodSha = crypto.createHash("sha256").update(goodBinary).digest("hex");
    const checksums = `${goodSha}  aerograph-replay-core-linux-amd64\n`;

    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/checksums.txt")) {
        return Buffer.from(checksums, "utf-8");
      }
      return tamperedBinary;
    });

    await expect(
      ensureReplayCoreBinary({
        version: "0.5.0",
        cacheRoot,
        cwd: tmpDir,
        env: {},
        platform: "linux",
        arch: "x64",
        fetchImpl
      })
    ).rejects.toThrow(/SHA-256 checksum mismatch/);

    const versionDir = path.join(cacheRoot, "v0.5.0");
    if (fs.existsSync(versionDir)) {
      expect(fs.readdirSync(versionDir)).toEqual([]);
    }
  });

  it("rejects when asset is missing from checksums.txt", () => {
    expect(() =>
      parseChecksumForAsset(
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  other-file\n",
        "aerograph-replay-core-linux-amd64"
      )
    ).toThrow(/not found in checksums\.txt/);
  });

  it("falls back to v<major>.<minor>.0 when patch release returns HTTP 404", async () => {
    const cacheRoot = path.join(tmpDir, "cache");
    const fakeBinary = Buffer.from("patch-fallback-binary");
    const sha = crypto.createHash("sha256").update(fakeBinary).digest("hex");
    const checksums = `${sha}  aerograph-replay-core-darwin-arm64\n`;

    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/v0.5.1/")) {
        throw new Error("HTTP 404 fetching " + url);
      }
      if (url.endsWith("/v0.5.0/checksums.txt")) {
        return Buffer.from(checksums, "utf-8");
      }
      if (url.endsWith("/v0.5.0/aerograph-replay-core-darwin-arm64")) {
        return fakeBinary;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const resolved = await ensureReplayCoreBinary({
      version: "0.5.1",
      cacheRoot,
      cwd: tmpDir,
      env: {},
      platform: "darwin",
      arch: "arm64",
      fetchImpl
    });

    expect(fs.existsSync(resolved)).toBe(true);
    expect(fs.readFileSync(resolved).equals(fakeBinary)).toBe(true);
  });
});
