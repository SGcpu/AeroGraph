import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStudioOpenUrl, createStudioProgram } from "./cli.js";
import { isPidAlive } from "./daemon.js";
import { emitDemoTrace } from "./demo.js";
import { detectProjectRuntime, runInitCommand } from "./init.js";
import { resolveAeroreplCliPath } from "./repl.js";
import { renderBox, renderStudioBanner } from "./ui.js";

describe("studio CLI & aerorepl integration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("registers all Studio commands and flags", () => {
    const program = createStudioProgram();
    const names = program.commands.map((cmd) => cmd.name());
    expect(names).toEqual(
      expect.arrayContaining(["up", "down", "open", "init", "demo", "repl", "status", "upgrade"])
    );

    const upCmd = program.commands.find((cmd) => cmd.name() === "up");
    expect(upCmd?.options.some((opt) => opt.long === "--repl")).toBe(true);
    expect(upCmd?.options.some((opt) => opt.long === "--daemon")).toBe(true);
    expect(upCmd?.options.some((opt) => opt.long === "--verbose")).toBe(true);

    const replCmd = program.commands.find((cmd) => cmd.name() === "repl");
    expect(replCmd?.aliases()).toContain("aerorepl");

    const downCmd = program.commands.find((cmd) => cmd.name() === "down");
    expect(downCmd?.aliases()).toContain("stop");
  });

  it("uses the 0.5.6 studio version on the CLI program", () => {
    const program = createStudioProgram();
    expect(program.version()).toBe("0.5.6");
  });

  it("builds deep-link URLs for aerograph open", () => {
    expect(buildStudioOpenUrl(4317)).toBe("http://127.0.0.1:4317");
    expect(buildStudioOpenUrl(4317, "t_123")).toBe("http://127.0.0.1:4317/?traceId=t_123");
    expect(buildStudioOpenUrl(5000, "t_123", "waterfall")).toBe(
      "http://127.0.0.1:5000/?traceId=t_123&view=waterfall"
    );
  });

  it("resolves bundled or workspace aerorepl cli.js", () => {
    const resolved = resolveAeroreplCliPath();
    expect(resolved).not.toBeNull();
    expect(resolved?.replace(/\\/g, "/")).toMatch(/aerorepl\/(dist\/)?cli\.js$/);
  });

  it("detects runtime and creates starter config files via runInitCommand", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aero-init-test-"));
    try {
      fs.writeFileSync(path.join(tmp, "agent.py"), "print('hi')\n", "utf-8");
      const detected = detectProjectRuntime(tmp);
      expect(detected.runtime).toBe("python");
      expect(detected.suggestedCommand).toContain("agent.py");

      vi.spyOn(console, "log").mockImplementation(() => {});
      const first = await runInitCommand({ cwd: tmp, yes: true });
      expect(fs.existsSync(first.projectConfigPath)).toBe(true);
      expect(fs.existsSync(first.replayPolicyPath)).toBe(true);
      expect(first.skipped).toEqual([]);

      // Second run without --force preserves existing files
      const second = await runInitCommand({ cwd: tmp, yes: true });
      expect(second.skipped).toHaveLength(2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("emits a valid multi-event demo trace to /v1/events", async () => {
    let postedBody: any = null;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      postedBody = JSON.parse(String(init?.body || "{}"));
      return new Response("", { status: 201 });
    });

    const res = await emitDemoTrace("http://127.0.0.1:4317");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.eventCount).toBe(10);
    expect(Array.isArray(postedBody?.events)).toBe(true);
    expect(postedBody.events).toHaveLength(10);
    expect(postedBody.events[0].schemaVersion).toBe("1.1.0");
    expect(postedBody.events.some((e: any) => e.replaySource === "cache")).toBe(true);
    expect(postedBody.events.some((e: any) => e.payload?.usage?.cachedInputTokens > 0)).toBe(true);
    expect(postedBody.events.some((e: any) => e.payload?.usage?.reasoningTokens > 0)).toBe(true);
  });

  it("checks current PID liveness accurately", () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(-1)).toBe(false);
  });

  it("renders studio banner and box cleanly", () => {
    const banner = renderStudioBanner("0.5.6", { columns: 90, rows: 30 });
    expect(banner).toContain("AeroGraph Studio");
    expect(banner).toContain("0.5.6");
    expect(banner).toContain("aerorepl");

    const box = renderBox("Quick Commands", ["aerograph up", "aerograph repl"]);
    expect(box).toContain("Quick Commands");
    expect(box).toContain("aerograph repl");
  });
});
