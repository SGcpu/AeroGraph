import fs from "fs";
import path from "path";
import readline from "readline";
import yaml from "js-yaml";
import { ansi, icons, renderBox } from "./ui.js";

export interface DetectedRuntime {
  runtime: "python" | "node";
  virtualEnv: string | null;
  suggestedCommand: string[];
  projectId: string;
}

export function detectProjectRuntime(projectRoot: string = process.cwd()): DetectedRuntime {
  const folderName =
    path
      .basename(path.resolve(projectRoot))
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "") || "my-agent";

  const venvCandidates = [
    process.env.VIRTUAL_ENV,
    process.env.CONDA_PREFIX,
    path.join(projectRoot, ".venv"),
    path.join(projectRoot, "venv")
  ].filter(Boolean) as string[];

  let virtualEnv: string | null = null;
  for (const dir of venvCandidates) {
    if (!fs.existsSync(dir)) continue;
    const py =
      process.platform === "win32"
        ? path.join(dir, "Scripts", "python.exe")
        : path.join(dir, "bin", "python");
    if (fs.existsSync(py)) {
      virtualEnv = dir;
      break;
    }
  }

  const pyEntry = ["agent.py", "main.py", "app.py"].find((f) =>
    fs.existsSync(path.join(projectRoot, f))
  );
  const hasPyproject = fs.existsSync(path.join(projectRoot, "pyproject.toml"));
  const hasRequirements = fs.existsSync(path.join(projectRoot, "requirements.txt"));

  const tsEntry = ["src/agent.ts", "agent.ts", "src/index.ts", "index.ts"].find((f) =>
    fs.existsSync(path.join(projectRoot, f))
  );
  const hasPkgJson = fs.existsSync(path.join(projectRoot, "package.json"));

  if (virtualEnv || pyEntry || hasPyproject || hasRequirements) {
    const script = pyEntry ?? "agent.py";
    const hasUvLock = fs.existsSync(path.join(projectRoot, "uv.lock"));
    const suggestedCommand = hasUvLock
      ? ["uv", "run", script]
      : virtualEnv
        ? [process.platform === "win32" ? path.join(virtualEnv, "Scripts", "python.exe") : path.join(virtualEnv, "bin", "python"), script]
        : ["python", script];
    return { runtime: "python", virtualEnv, suggestedCommand, projectId: folderName };
  }

  if (tsEntry || hasPkgJson) {
    const suggestedCommand = tsEntry ? ["npx", "tsx", tsEntry] : ["npm", "run", "start"];
    return { runtime: "node", virtualEnv: null, suggestedCommand, projectId: folderName };
  }

  return { runtime: "python", virtualEnv: null, suggestedCommand: ["python", "agent.py"], projectId: folderName };
}

function askQuestion(rl: readline.Interface, prompt: string, fallback: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(`${prompt} ${ansi.dim}(${fallback})${ansi.reset}: `, (answer) => {
      const trimmed = answer.trim();
      resolve(trimmed || fallback);
    });
  });
}

function splitCommandString(input: string): string[] {
  const parts = input.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  return parts.map((p) => p.replace(/^["']|["']$/g, ""));
}

export interface InitOptions {
  cwd?: string;
  yes?: boolean;
  force?: boolean;
}

export async function runInitCommand(options: InitOptions = {}): Promise<{
  projectConfigPath: string;
  replayPolicyPath: string;
  skipped: string[];
}> {
  const projectRoot = path.resolve(options.cwd ?? process.cwd());
  const detected = detectProjectRuntime(projectRoot);
  const interactive = !options.yes && Boolean(process.stdin.isTTY);

  let projectId = detected.projectId;
  let command = detected.suggestedCommand;
  let fastForwardSleeps = false;

  if (interactive) {
    console.log(
      renderBox("AeroGraph Project Setup", [
        `${icons.bullet} Detected runtime: ${ansi.white}${detected.runtime}${ansi.reset}` +
          (detected.virtualEnv ? ` ${ansi.dim}(venv: ${detected.virtualEnv})${ansi.reset}` : ""),
        `${icons.bullet} Press Enter on any prompt to accept the default.`
      ])
    );
    console.log("");

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      projectId = await askQuestion(rl, `${icons.arrow} 1/3 Project ID`, detected.projectId);
      const rawCmd = await askQuestion(
        rl,
        `${icons.arrow} 2/3 Agent command`,
        detected.suggestedCommand.join(" ")
      );
      command = splitCommandString(rawCmd);
      const ffRaw = await askQuestion(
        rl,
        `${icons.arrow} 3/3 Fast-forward sleep backoffs during replay? (y/N)`,
        "n"
      );
      fastForwardSleeps = /^y(es)?$/i.test(ffRaw);
    } finally {
      rl.close();
    }
  }

  const aeroDir = path.join(projectRoot, ".aerograph");
  fs.mkdirSync(aeroDir, { recursive: true });
  const projectConfigPath = path.join(aeroDir, "aerograph.project.yaml");
  const replayPolicyPath = path.join(projectRoot, "aerograph.replay.yaml");
  const skipped: string[] = [];

  if (!fs.existsSync(projectConfigPath) || options.force) {
    const projectYaml = yaml.dump(
      {
        version: "1.0.0",
        projectId,
        command,
        collectorUrl: "http://127.0.0.1:4317",
        orchestratorUrl: "http://127.0.0.1:4318"
      },
      { lineWidth: 100 }
    );
    fs.writeFileSync(projectConfigPath, projectYaml, "utf-8");
  } else {
    skipped.push(projectConfigPath);
  }

  if (!fs.existsSync(replayPolicyPath) || options.force) {
    const replayYaml = yaml.dump(
      {
        version: "1.0.0",
        fast_forward_sleeps: fastForwardSleeps,
        default_class: "must_execute",
        normalization: {
          mask_patterns: [
            "timestamp=[0-9T:.+-Z]+",
            "session_id=[0-9a-fA-F-]{8,}"
          ]
        },
        tools: [
          { pattern: "*openai.com/*", class: "replay_safe" },
          { pattern: "*anthropic.com/*", class: "replay_safe" },
          { pattern: "*generativelanguage.googleapis.com/*", class: "replay_safe" },
          { pattern: "*openrouter.ai/*", class: "replay_safe" },
          { pattern: "*api.stripe.com/*", class: "must_execute" },
          { pattern: "*hooks.slack.com/*", class: "must_execute" }
        ]
      },
      { lineWidth: 100 }
    );
    fs.writeFileSync(replayPolicyPath, replayYaml, "utf-8");
  } else {
    skipped.push(replayPolicyPath);
  }

  const lines = [
    `${skipped.includes(projectConfigPath) ? icons.dotWarn : icons.ok} Project Config: ${ansi.white}${path.relative(projectRoot, projectConfigPath)}${ansi.reset}` +
      (skipped.includes(projectConfigPath) ? ` ${ansi.dim}(kept existing — use --force to overwrite)${ansi.reset}` : ""),
    `${skipped.includes(replayPolicyPath) ? icons.dotWarn : icons.ok} Replay Policy:  ${ansi.white}${path.relative(projectRoot, replayPolicyPath)}${ansi.reset}` +
      (skipped.includes(replayPolicyPath) ? ` ${ansi.dim}(kept existing — use --force to overwrite)${ansi.reset}` : ""),
    `${icons.arrow} Next:           ${ansi.amber}aerograph up${ansi.reset}  ${ansi.dim}then${ansi.reset}  ${ansi.white}aerograph repl record -w${ansi.reset}`
  ];

  console.log("");
  console.log(renderBox("AeroGraph Initialized", lines));
  console.log("");

  return { projectConfigPath, replayPolicyPath, skipped };
}
