import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const studioRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(studioRoot, "..", "..");

const collectorDist = path.join(repoRoot, "apps", "collector", "dist");
const webDist = path.join(repoRoot, "apps", "web", "dist");

const targetCollector = path.join(studioRoot, "collector");
const targetWebDist = path.join(studioRoot, "web-dist");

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

fs.rmSync(targetCollector, { recursive: true, force: true });
fs.cpSync(collectorDist, targetCollector, { recursive: true });

fs.rmSync(targetWebDist, { recursive: true, force: true });
fs.cpSync(webDist, targetWebDist, { recursive: true });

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

// Ensure POSIX LF line endings on CLI entrypoints (macOS/Linux shebang requirement)
const studioCliJs = path.join(studioRoot, "dist", "cli.js");
if (fs.existsSync(studioCliJs)) {
  const cliText = fs.readFileSync(studioCliJs, "utf-8").replace(/\r\n/g, "\n");
  fs.writeFileSync(studioCliJs, cliText, "utf-8");
}

console.log(`[studio] Bundled collector -> ${targetCollector}`);
console.log(`[studio] Bundled web-dist  -> ${targetWebDist}`);
