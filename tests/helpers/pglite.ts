// A throw-away, in-memory Postgres (PGlite) for the tests that need a database.
//
// WHY: the project's only real database is the live Neon one. Tests must never read,
// write or delete anything there. A test that needs a database replaces "@/lib/db" with
// this module, so it runs the REAL query code against a brand-new in-memory Postgres
// that is built from the REAL migration files and disappears when the test ends.
//
// Use it at the top of a test file:
//   vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

type Runner = (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;

export async function createMemoryDbModule() {
  const db = new PGlite(); // no argument = memory only, nothing is written to disk

  const run: Runner = async (text, params = []) => {
    const result = await db.query<Record<string, unknown>>(text, params);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };

  // Build the schema from the real migration files, in order (like lib/migrate.ts does).
  const dir = path.resolve(__dirname, "../../migrations");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(fs.readFileSync(path.join(dir, file), "utf8"));
  }
  // Older tests build tests of mixed questions and expect ALL of them in the test. In the real app questions start in the
  // easy step and the student adds the rest, so here a question WITHOUT an explicit difficulty counts as easy (NULL given
  // on purpose still means "worked out from type and marks": tests/topic-intro-difficulty-db.test.ts).
  await db.exec("ALTER TABLE questions ALTER COLUMN difficulty SET DEFAULT 1");

  // PGlite has ONE connection, but real Postgres gives every request its own. To behave the same
  // when a test fires two requests at once, a transaction takes a turn: other queries wait until it
  // has committed or rolled back (otherwise they would run inside it). Plain queries also take a turn.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = turn.then(fn, fn);
    turn = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  return {
    /** Tests use this to set up and inspect data directly (no queueing: tests call it one at a time). */
    __db: { run },
    // The same exports as lib/db.ts that the code under test uses:
    query: (text: string, params: unknown[] = []) => inTurn(async () => (await run(text, params)).rows),
    withTransaction: <T>(fn: (client: { query: Runner }) => Promise<T>): Promise<T> =>
      inTurn(async () => {
        await db.exec("BEGIN");
        try {
          const result = await fn({ query: run }); // inside the transaction: straight to the database
          await db.exec("COMMIT");
          return result;
        } catch (err) {
          await db.exec("ROLLBACK");
          throw err;
        }
      }),
  };
}

/** Get the setup/inspect helper out of the mocked "@/lib/db". */
export async function memoryDb(): Promise<{ run: Runner }> {
  return ((await import("@/lib/db")) as unknown as { __db: { run: Runner } }).__db;
}
