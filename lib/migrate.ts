// Tiny migration runner. Applies migrations/*.sql in filename order, each once.
// Runs on every server start; already-applied files are skipped.
import fs from "node:fs/promises";
import path from "node:path";
import { getPool } from "./db";

// Any number; just has to be the same in every server so they take turns.
const MIGRATION_LOCK_ID = 7_315_001;

// The turbopackIgnore comments tell the bundler "this is a runtime file read, don't
// try to trace/bundle the folder" (it would otherwise warn during `next build`).
export async function runMigrations(
  dir = path.join(/*turbopackIgnore: true*/ process.cwd(), "migrations"),
): Promise<void> {
  const files = (await fs.readdir(/*turbopackIgnore: true*/ dir)).filter((f) => f.endsWith(".sql")).sort();
  const client = await getPool().connect();
  try {
    // If two servers start at the same moment, the second waits here until the
    // first has finished, then finds everything already applied.
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name),
    );

    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await fs.readFile(path.join(/*turbopackIgnore: true*/ dir, file), "utf8");
      console.log(`[migrate] applying ${file}`);
      try {
        // Each file runs in a transaction: it either fully applies or not at all.
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
}
