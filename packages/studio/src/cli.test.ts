import { describe, expect, it } from "vitest";
import { createStudioProgram } from "./cli.js";
import { resolveAeroreplCliPath } from "./repl.js";
import { renderBox, renderStudioBanner } from "./ui.js";

describe("studio CLI & aerorepl integration", () => {
  it("registers up (--repl), repl (alias aerorepl), status, and upgrade commands", () => {
    const program = createStudioProgram();
    const names = program.commands.map((cmd) => cmd.name());
    expect(names).toContain("up");
    expect(names).toContain("repl");
    expect(names).toContain("status");
    expect(names).toContain("upgrade");

    const upCmd = program.commands.find((cmd) => cmd.name() === "up");
    expect(upCmd?.options.some((opt) => opt.long === "--repl")).toBe(true);

    const replCmd = program.commands.find((cmd) => cmd.name() === "repl");
    expect(replCmd?.aliases()).toContain("aerorepl");
  });

  it("uses the 0.5.6 studio version on the CLI program", () => {
    const program = createStudioProgram();
    expect(program.version()).toBe("0.5.6");
  });

  it("resolves bundled or workspace aerorepl cli.js", () => {
    const resolved = resolveAeroreplCliPath();
    expect(resolved).not.toBeNull();
    expect(resolved?.replace(/\\/g, "/")).toMatch(/aerorepl\/(dist\/)?cli\.js$/);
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
