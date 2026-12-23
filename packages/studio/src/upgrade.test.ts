import { afterEach, describe, expect, it, vi } from "vitest";
import { compareSemver, runUpgradeCommand } from "./upgrade.js";

describe("studio upgrade", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("compares semver strings accurately", () => {
    expect(compareSemver("0.4.5", "0.5.0")).toBe(-1);
    expect(compareSemver("0.5.0", "0.5.0")).toBe(0);
    expect(compareSemver("0.5.1", "0.5.0")).toBe(1);
    expect(compareSemver("v1.0.0", "0.9.9")).toBe(1);
  });

  it("reports up-to-date when installed version matches latest", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const installSpy = vi.fn();

    const res = await runUpgradeCommand({
      currentVersion: "0.5.0",
      fetchRegistryImpl: async () => JSON.stringify({ version: "0.5.0" }),
      runNpmInstallImpl: installSpy
    });

    expect(res).toEqual({ current: "0.5.0", latest: "0.5.0", upToDate: true, upgraded: false });
    expect(installSpy).not.toHaveBeenCalled();
  });

  it("does not install when --check is passed and update is available", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const installSpy = vi.fn();

    const res = await runUpgradeCommand({
      check: true,
      currentVersion: "0.4.5",
      fetchRegistryImpl: async () => JSON.stringify({ version: "0.5.0" }),
      runNpmInstallImpl: installSpy
    });

    expect(res).toEqual({ current: "0.4.5", latest: "0.5.0", upToDate: false, upgraded: false });
    expect(installSpy).not.toHaveBeenCalled();
  });

  it("runs npm global install and binary prefetch when newer version exists", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const installSpy = vi.fn(async () => 0);
    const ensureBinSpy = vi.fn(async () => "/tmp/aerograph-replay-core");

    const res = await runUpgradeCommand({
      currentVersion: "0.4.5",
      fetchRegistryImpl: async () => JSON.stringify({ version: "0.5.0" }),
      runNpmInstallImpl: installSpy,
      ensureBinaryImpl: ensureBinSpy
    });

    expect(res).toEqual({ current: "0.4.5", latest: "0.5.0", upToDate: false, upgraded: true });
    expect(installSpy).toHaveBeenCalledWith([
      "install",
      "-g",
      "@aerograph/studio@0.5.0",
      "aerograph-studio@0.5.0"
    ]);
    expect(ensureBinSpy).toHaveBeenCalledWith("0.5.0");
  });

  it("reports Python SDK sync notice when aerograph-sdk is behind", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const res = await runUpgradeCommand({
      currentVersion: "0.5.6",
      fetchRegistryImpl: async () => JSON.stringify({ version: "0.5.6" }),
      detectPythonSdkVersionImpl: () => "0.5.3"
    });

    expect(res.upToDate).toBe(true);
    const output = logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(output).toContain("aerograph-sdk");
    expect(output).toContain("pip install -U aerograph-sdk==0.5.6");
  });
});
