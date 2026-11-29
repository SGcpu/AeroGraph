import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

export function getDatabase(dbPath: string): Database.Database {
  const dir = path.dirname(dbPath);
  if (dir !== "." && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  try {
    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    return db;
  } catch (err: any) {
    const msg = err?.message || String(err);
    if (/NODE_MODULE_VERSION|better_sqlite3\.node|bindings|ELF|dlopen/i.test(msg)) {
      throw new Error(
        `Failed to load native SQLite bindings (better-sqlite3) for Node ${process.version}: ${msg}\n` +
          `Fix: run "npm rebuild better-sqlite3" or use Node.js 20.x / 22.x LTS.`
      );
    }
    throw err;
  }
}
