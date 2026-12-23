import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const studioRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(studioRoot, "..", "..");

const collectorDist = path.join(repoRoot, "apps", "collector", "dist");
const webDist = path.join(repoRoot, "apps", "web", "dist");
const aeroreplDist = path.join(repoRoot, "packages", "aerorepl", "dist");

const targetCollector = path.join(studioRoot, "collector");
const targetWebDist = path.join(studioRoot, "web-dist");
const targetAerorepl = path.join(studioRoot, "aerorepl");

if (!fs.existsSync(path.join(collectorDist, "server.js"))) {
  throw new Error(
    `Missing built collector at ${collectorDist}. Run "npm run build -w apps-collector" first.`
  );
}
if (!fs.existsSync(path.join(webDist, "index.html"))) {
  throw new Error(
    `Missing built Web UI at ${webDist}. Run "npm run build -w apps-web" first.`
  );
}
if (!fs.existsSync(path.join(aeroreplDist, "cli.js"))) {
  throw new Error(
    `Missing built aerorepl CLI at ${aeroreplDist}. Run "npm run build -w @aerograph/aerorepl" first.`
  );
}

fs.rmSync(targetCollector, { recursive: true, force: true });
fs.cpSync(collectorDist, targetCollector, { recursive: true });

fs.rmSync(targetWebDist, { recursive: true, force: true });
fs.cpSync(webDist, targetWebDist, { recursive: true });

fs.rmSync(targetAerorepl, { recursive: true, force: true });
fs.cpSync(aeroreplDist, targetAerorepl, {
  recursive: true,
  filter: (src) => !/\.(test|spec)\.(js|d\.ts|js\.map|d\.ts\.map)$/.test(src)
});

/**
 * Ensures all relative ESM specifiers inside bundled collector/*.js have explicit
 * .js or /index.js extensions so Node's native ESM loader resolves them cleanly.
 */
function fixRelativeEsmExtensions(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      fixRelativeEsmExtensions(full);
      continue;
    }
    if (!entry.name.endsWith(".js")) continue;
    const src = fs.readFileSync(full, "utf-8");
    const fixed = src.replace(
      /(from\s+["']|import\s*\(\s*["'])(\.\.?\/[^"']+)(["'])/g,
      (match, prefix, spec, suffix) => {
        if (/\.(js|mjs|cjs|json)$/.test(spec)) return match;
        const resolved = path.resolve(path.dirname(full), spec);
        if (fs.existsSync(`${resolved}.js`)) {
          return `${prefix}${spec}.js${suffix}`;
        }
        if (fs.existsSync(path.join(resolved, "index.js"))) {
          return `${prefix}${spec}/index.js${suffix}`;
        }
        return match;
      }
    );
    if (fixed !== src) {
      fs.writeFileSync(full, fixed, "utf-8");
    }
  }
}

fixRelativeEsmExtensions(targetCollector);
fixRelativeEsmExtensions(targetAerorepl);

// Record real bundled aerorepl & studio versions so `aerograph repl --version` reports accurately.
try {
  const studioPkg = JSON.parse(fs.readFileSync(path.join(studioRoot, "package.json"), "utf-8"));
  const replPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages", "aerorepl", "package.json"), "utf-8"));
  fs.writeFileSync(
    path.join(targetAerorepl, "bundle-meta.json"),
    JSON.stringify(
      {
        aeroreplVersion: String(replPkg.version || "0.5.5"),
        studioVersion: String(studioPkg.version || "0.5.6")
      },
      null,
      2
    ) + "\n",
    "utf-8"
  );
} catch (err) {
  console.warn(`[studio] Warning: failed to write aerorepl bundle-meta.json: ${err?.message || err}`);
}

// Ensure POSIX LF line endings on CLI entrypoints (macOS/Linux shebang requirement)
for (const entry of [
  path.join(studioRoot, "dist", "cli.js"),
  path.join(targetAerorepl, "cli.js")
]) {
  if (fs.existsSync(entry)) {
    const cliText = fs.readFileSync(entry, "utf-8").replace(/\r\n/g, "\n");
    fs.writeFileSync(entry, cliText, "utf-8");
  }
}

console.log(`[studio] Bundled collector -> ${targetCollector}`);
console.log(`[studio] Bundled web-dist  -> ${targetWebDist}`);
console.log(`[studio] Bundled aerorepl  -> ${targetAerorepl}`);
