// Put a file made by db-export.mjs into a NEW, EMPTY database (the second half of a move, or a restore).
//
//   TARGET_DATABASE_URL="postgresql://..." node scripts/db-import.mjs backups/alevel-content-....json
//
// Before it writes anything it tells you the host name and asks you to type it back. Add --yes to skip
// that question (for scripts). The import is all-or-nothing, and it REFUSES to run if the target already
// has the data (so it can never mix two databases or overwrite your live students).
//
// Prepare the target first: start the app once against it (so its tables exist), and for a "content"
// move do this BEFORE any student registers. This script never reads your .env.
import fs from "node:fs";
import readline from "node:readline/promises";
import pg from "pg";
import { importDump, summarize } from "./db-copy.mjs";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Say which file to import:  node scripts/db-import.mjs backups/alevel-content-....json");
  process.exit(1);
}
const url = process.env.TARGET_DATABASE_URL;
let host;
try {
  host = new URL(url ?? "").hostname;
} catch {
  console.error("Set TARGET_DATABASE_URL to the NEW, EMPTY database you want to copy INTO (see the top of this file).");
  process.exit(1);
}

const dump = JSON.parse(fs.readFileSync(file, "utf8"));
console.log(`File: ${file}`);
for (const [table, count] of Object.entries(summarize(dump))) console.log(`  ${table.padEnd(16)} ${count}`);
console.log(`Target host: ${host}`);

if (!process.argv.includes("--yes")) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`Type the target host name (${host}) to confirm the import: `)).trim();
  rl.close();
  if (answer !== host) {
    console.error("Not confirmed. Nothing was written.");
    process.exit(1);
  }
}

const client = new pg.Client({ connectionString: url, ssl: process.env.TARGET_DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined });
try {
  await client.connect();
  const done = await importDump(client, dump);
  console.log("Imported:");
  for (const [table, count] of Object.entries(done)) console.log(`  ${table.padEnd(16)} ${count}`);
  console.log("Done. Open the site as the teacher and check Classes, Subjects and Questions.");
} catch (err) {
  console.error("Import failed (nothing was written):", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
