// Copy data OUT of a database into a JSON file (a backup, or the first half of a move to a new database).
//
//   SOURCE_DATABASE_URL="postgresql://..." node scripts/db-export.mjs content
//   SOURCE_DATABASE_URL="postgresql://..." node scripts/db-export.mjs all
//
//   content  classes, subjects, topics, questions, mark schemes, question pictures (no students)
//   all      everything above PLUS students (with their password hashes), tests, answers, AI usage
//
// The file goes to backups/ (git-ignored and never uploaded). It is only READ from the database: nothing
// in the source database is changed. This script never reads your .env and never prints the address, only
// the host name. Put the address in the command line as shown, in your own terminal.
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { ALL_TABLES, CONTENT_TABLES, exportTables, summarize } from "./db-copy.mjs";

const mode = process.argv[2];
if (mode !== "content" && mode !== "all") {
  console.error('Say what to export:  node scripts/db-export.mjs content   or   node scripts/db-export.mjs all');
  process.exit(1);
}
const url = process.env.SOURCE_DATABASE_URL;
let host;
try {
  host = new URL(url ?? "").hostname;
} catch {
  console.error("Set SOURCE_DATABASE_URL to the database you want to copy FROM (see the top of this file).");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url, ssl: process.env.SOURCE_DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined });
try {
  await client.connect();
  const dump = await exportTables(client, mode === "content" ? CONTENT_TABLES : ALL_TABLES);

  const dir = path.resolve("backups");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const file = process.argv[3] ? path.resolve(process.argv[3]) : path.join(dir, `alevel-${mode}-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(dump), { mode: 0o600 }); // only you can read it

  console.log(`Copied from host: ${host}`);
  for (const [table, count] of Object.entries(summarize(dump))) console.log(`  ${table.padEnd(16)} ${count}`);
  console.log(`Saved: ${file} (${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB)`);
  if (mode === "all") console.log("WARNING: this file contains your students' password hashes and answers. Keep it private; never upload or share it.");
} catch (err) {
  console.error("Export failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
