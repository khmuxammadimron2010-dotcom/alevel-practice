// Adds fake students (and a fake class, subject, topic and 10 questions) to a THROWAWAY database.
//
//   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/loadtest" node load-test/seed.mjs
//
// Options (environment variables):
//   STUDENTS=300                      how many fake students (default 300)
//   LOAD_TEST_PASSWORD=...            their shared password (default in lib.mjs; k6 needs the same value)
//   LOAD_TEST_DATABASE_IS_THROWAWAY=yes   needed only when the database is NOT on this computer
//
// This script never reads your .env file. It refuses Neon addresses. It prints only the host name.
import pg from "pg";
import { DEFAULT_PASSWORD, checkDatabaseIsThrowaway, emailFor, seedLoadTest } from "./lib.mjs";

const url = process.env.DATABASE_URL;
const safety = checkDatabaseIsThrowaway(url);
if (!safety.ok) {
  console.error(`REFUSED: ${safety.reason}`);
  process.exit(1);
}

const students = Number(process.env.STUDENTS ?? 300);
if (!Number.isInteger(students) || students < 1 || students > 5000) {
  console.error("STUDENTS must be a whole number from 1 to 5000.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url, ssl: process.env.DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined });
try {
  await client.connect();
  // The app must have started once against this database so its tables exist.
  const tables = await client.query("SELECT to_regclass('public.users') AS users, to_regclass('public.questions') AS questions");
  if (!tables.rows[0].users || !tables.rows[0].questions) {
    console.error("The database has no tables yet. Start the app once against it (npm start), then run this again.");
    process.exit(1);
  }
  const result = await seedLoadTest(client, { students, password: process.env.LOAD_TEST_PASSWORD || DEFAULT_PASSWORD });
  console.log(`Database host: ${safety.host}`);
  console.log(`Fake class, subject and topic ready; ${result.questions} questions.`);
  console.log(`Fake students: ${result.studentsAdded} added, ${result.studentsTotal} in total (${emailFor(1)} ... ${emailFor(result.studentsTotal)}).`);
  console.log(`Password for all of them: ${process.env.LOAD_TEST_PASSWORD ? "(the one you set in LOAD_TEST_PASSWORD)" : DEFAULT_PASSWORD}`);
  console.log("Next: start the app with RUN_WORKER=0, then run the load test (see load-test/README.md).");
} catch (err) {
  console.error("Seeding failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
