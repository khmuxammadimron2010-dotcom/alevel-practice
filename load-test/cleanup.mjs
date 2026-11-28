// Removes everything seed.mjs made, and everything the load test created for those fake students.
//
//   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/loadtest" node load-test/cleanup.mjs
//
// Only the fake students (loadtest-NNNN@loadtest.invalid), their tests and answers, and the fake class
// and subject are removed. Real students, classes and subjects are never matched. Refuses Neon addresses.
import pg from "pg";
import { checkDatabaseIsThrowaway, removeLoadTest } from "./lib.mjs";

const url = process.env.DATABASE_URL;
const safety = checkDatabaseIsThrowaway(url);
if (!safety.ok) {
  console.error(`REFUSED: ${safety.reason}`);
  process.exit(1);
}

const client = new pg.Client({ connectionString: url, ssl: process.env.DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined });
try {
  await client.connect();
  const result = await removeLoadTest(client);
  console.log(`Database host: ${safety.host}`);
  console.log(`Removed ${result.studentsRemoved} fake student(s) with all their tests and answers.`);
  console.log(`Fake subject removed: ${result.subjectRemoved ? "yes" : "no (nothing to remove, or something else uses it)"}`);
  console.log(`Fake class removed: ${result.classRemoved ? "yes" : "no (nothing to remove, or real students are in it)"}`);
} catch (err) {
  console.error("Cleanup failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
