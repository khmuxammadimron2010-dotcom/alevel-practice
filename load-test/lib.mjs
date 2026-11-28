// Shared code for the load-test tools: seed.mjs (adds fake students) and cleanup.mjs (removes them).
// Plain JavaScript on purpose: you run these with `node`, no build step. tests/load-test-tools.test.ts
// runs the same functions against an in-memory Postgres, so they cannot silently break.
//
// SAFETY: these tools write to a database. They must only ever be pointed at a THROWAWAY database,
// never your real one. See checkDatabaseIsThrowaway() below, and load-test/README.md.
import crypto from "node:crypto";

export const LOAD_EMAIL_DOMAIN = "loadtest.invalid"; // ".invalid" can never be a real address
export const LOAD_CLASS = "Load test class";
export const LOAD_SUBJECT = "Load test subject";
export const LOAD_TOPIC = "Load test topic";
export const DEFAULT_PASSWORD = "LoadTest-Password-1";

/** The email of fake student number n: loadtest-0001@loadtest.invalid */
export const emailFor = (n) => `loadtest-${String(n).padStart(4, "0")}@${LOAD_EMAIL_DOMAIN}`;

/**
 * A password hash in the same format as lib/password.ts: scrypt$N$r$p$salt$hash (base64).
 * One hash is shared by every fake student (their salt is the same): fine for throwaway data, and it
 * keeps seeding 300 students instant. A test checks the app's own verifyPassword accepts it.
 */
export function makePasswordHash(password) {
  const N = 16384;
  const r = 8;
  const p = 1;
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

/**
 * Refuse to run against anything that does not look like a throwaway database.
 * - localhost / 127.0.0.1 / ::1 is fine.
 * - Neon addresses are ALWAYS refused (your real database lives there).
 * - Any other address needs LOAD_TEST_DATABASE_IS_THROWAWAY=yes (for a staging copy on Railway).
 * Returns { ok, host, reason }. The connection string itself is never returned or printed.
 */
export function checkDatabaseIsThrowaway(connectionString, env = process.env) {
  let host;
  try {
    host = new URL(connectionString).hostname;
  } catch {
    return { ok: false, host: "?", reason: "DATABASE_URL is missing or is not a valid address." };
  }
  if (/neon\.(tech|build)$/i.test(host) || /\.neon\./i.test(host)) {
    return { ok: false, host, reason: "That is a Neon address. The load-test tools are never allowed to touch it." };
  }
  if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) return { ok: true, host, reason: "" };
  if (env.LOAD_TEST_DATABASE_IS_THROWAWAY === "yes") return { ok: true, host, reason: "" };
  return {
    ok: false,
    host,
    reason: `"${host}" is not a local database. If it really is a throwaway/staging database (NOT your live one), run again with LOAD_TEST_DATABASE_IS_THROWAWAY=yes.`,
  };
}

// The fake test: 6 written questions (3 marks), 2 short answers (1 mark), 2 multiple choice (1 mark).
const LONG = Array.from({ length: 6 }, (_, i) => ({
  text: `Load test question ${i + 1}: explain one reason computers use binary.`,
  marks: 3,
  points: ["Transistors have two states", "On and off map to 1 and 0", "Simple and reliable circuits"],
}));
const SHORT = [
  { text: "Load test short 1: how many bits are in a byte?", answers: ["8", "eight"] },
  { text: "Load test short 2: what is the base of hexadecimal?", answers: ["16", "sixteen"] },
];
const MCQ = [
  { text: "Load test choice 1: which of these is a base-16 system?", options: ["Binary", "Denary", "Hexadecimal", "Octal"], correct: 2 },
  { text: "Load test choice 2: which of these has only two digits?", options: ["Binary", "Denary", "Hexadecimal", "Octal"], correct: 0 },
];

/**
 * Add the fake class, subject, topic, 10 questions and `students` fake students.
 * Safe to run again: anything that exists is kept, missing students are added.
 * `db` is anything with query(text, params) => Promise<{ rows }> (a pg Client, or PGlite in the tests).
 */
export async function seedLoadTest(db, { students = 300, password = DEFAULT_PASSWORD } = {}) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;

  // Class (name is unique ignoring capitals).
  let cls = (await q("SELECT id FROM classes WHERE lower(name) = lower($1)", [LOAD_CLASS]))[0];
  cls ??= (await q("INSERT INTO classes (name) VALUES ($1) RETURNING id", [LOAD_CLASS]))[0];

  // Subject, topic and questions.
  let subject = (await q("SELECT id FROM subjects WHERE lower(name) = lower($1)", [LOAD_SUBJECT]))[0];
  subject ??= (await q("INSERT INTO subjects (name) VALUES ($1) RETURNING id", [LOAD_SUBJECT]))[0];
  let topic = (await q("SELECT id FROM topics WHERE subject_id = $1 AND lower(name) = lower($2)", [subject.id, LOAD_TOPIC]))[0];
  topic ??= (await q("INSERT INTO topics (subject_id, name) VALUES ($1, $2) RETURNING id", [subject.id, LOAD_TOPIC]))[0];

  const addQuestion = async (type, text, maxMarks, options, scheme) => {
    // (topic, level, wording) identifies a question, so running the seed twice never duplicates.
    const row = (
      await q(
        `INSERT INTO questions (topic_id, level, type, text, options, max_marks)
         VALUES ($1, 'AS', $2, $3, $4::jsonb, $5)
         ON CONFLICT (topic_id, level, text_hash) DO UPDATE SET max_marks = EXCLUDED.max_marks
         RETURNING id`,
        [topic.id, type, text, options ? JSON.stringify(options) : null, maxMarks],
      )
    )[0];
    await q(
      `INSERT INTO mark_schemes (question_id, points, correct_option, accepted_answers)
       VALUES ($1, $2::jsonb, $3, $4::jsonb)
       ON CONFLICT (question_id) DO UPDATE SET points = EXCLUDED.points, correct_option = EXCLUDED.correct_option, accepted_answers = EXCLUDED.accepted_answers`,
      [row.id, scheme.points ? JSON.stringify(scheme.points) : null, scheme.correct ?? null, scheme.answers ? JSON.stringify(scheme.answers) : null],
    );
  };
  for (const l of LONG) await addQuestion("long", l.text, l.marks, null, { points: l.points });
  for (const s of SHORT) await addQuestion("short", s.text, 1, null, { answers: s.answers });
  for (const m of MCQ) await addQuestion("mcq", m.text, 1, m.options, { correct: m.correct });

  // The fake students: one statement, all at once.
  const before = (await q("SELECT count(*)::int AS n FROM users WHERE email LIKE $1", [`%@${LOAD_EMAIL_DOMAIN}`]))[0].n;
  await q(
    `INSERT INTO users (email, name, password_hash, role, class_id)
     SELECT 'loadtest-' || lpad(g::text, 4, '0') || '@${LOAD_EMAIL_DOMAIN}', 'Load Test ' || lpad(g::text, 4, '0'), $1, 'student', $2
       FROM generate_series(1, $3::int) g
     ON CONFLICT (email) DO NOTHING`,
    [makePasswordHash(password), cls.id, students],
  );
  const after = (await q("SELECT count(*)::int AS n FROM users WHERE email LIKE $1", [`%@${LOAD_EMAIL_DOMAIN}`]))[0].n;

  return { classId: cls.id, subjectId: subject.id, topicId: topic.id, questions: LONG.length + SHORT.length + MCQ.length, studentsAdded: after - before, studentsTotal: after };
}

/**
 * Remove EVERYTHING the seed made: the fake students (their attempts and answers go with them), the
 * login counters for them, then the fake class and subject (only if nothing else uses them).
 * Real students, classes and subjects are never touched: everything is matched by the exact fake names.
 */
export async function removeLoadTest(db) {
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  const like = `%@${LOAD_EMAIL_DOMAIN}`;

  const students = (await q("DELETE FROM users WHERE email LIKE $1 AND role = 'student' RETURNING id", [like])).length;
  await q("DELETE FROM login_attempts WHERE key LIKE $1", [`login:email:%@${LOAD_EMAIL_DOMAIN}`]);

  // Attempts of fake students are gone (cascade), so the subject can be removed if no real attempt uses it.
  const subject = (
    await q(
      `DELETE FROM subjects s WHERE lower(s.name) = lower($1)
          AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.subject_id = s.id) RETURNING id`,
      [LOAD_SUBJECT],
    )
  ).length;
  const cls = (
    await q(
      `DELETE FROM classes c WHERE lower(c.name) = lower($1)
          AND NOT EXISTS (SELECT 1 FROM users u WHERE u.class_id = c.id) RETURNING id`,
      [LOAD_CLASS],
    )
  ).length;
  return { studentsRemoved: students, subjectRemoved: subject === 1, classRemoved: cls === 1 };
}
