// Do the hot queries use their indexes when the database is BIG? (300 students, ~9,000 attempts, ~110,000
// answers.) A query that scans a whole big table is fine with 5 students and slow with a school.
//
// This builds that data in a throwaway in-memory Postgres (PGlite; the real Neon database is never touched),
// runs ANALYZE so the planner knows the sizes, and asks EXPLAIN how each query would run. It fails if a
// query reads the whole `attempts` or `answers` table. Run with SHOW_PLANS=1 to print every plan.
//
// The SQL below is copied from the real code (the file named in each comment). If you change a hot query
// there, change it here too.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

let db: PGlite;
let student = 0;
let doneAttempt = 0;
let openAttempt = { id: 0, topic_id: 0 };

beforeAll(async () => {
  db = new PGlite(); // memory only
  const dir = path.resolve(__dirname, "../migrations");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(fs.readFileSync(path.join(dir, f), "utf8"));

  await db.exec(`
    INSERT INTO classes (name) SELECT 'Class ' || g FROM generate_series(1, 10) g;
    INSERT INTO users (email, name, password_hash, role) VALUES ('teacher@x.com', 'Teacher', 'x', 'admin');
    INSERT INTO users (email, name, password_hash, role, class_id)
      SELECT 's' || g || '@x.com', 'Student ' || g, 'x', 'student', (g % 10) + 1 FROM generate_series(1, 300) g;
    INSERT INTO subjects (name) SELECT 'Subject ' || g FROM generate_series(1, 3) g;
    INSERT INTO topics (subject_id, name) SELECT s.id, 'Topic ' || t FROM subjects s, generate_series(1, 10) t;
    INSERT INTO questions (topic_id, level, type, text, max_marks)
      SELECT t.id, CASE WHEN q % 2 = 0 THEN 'AS' ELSE 'A2' END, 'long', 'Question ' || t.id || '-' || q, 3
        FROM topics t, generate_series(1, 30) q;
    INSERT INTO mark_schemes (question_id, points) SELECT id, '["p1","p2"]'::jsonb FROM questions;

    -- 30 attempts per student: the newest is in progress, the next is queued (for some), the rest are done.
    INSERT INTO attempts (user_id, subject_id, topic_id, level, status, started_at, finished_at, queued_at, total_mark, max_total, done_at)
      SELECT u.id, tp.subject_id, tp.id, 'AS',
             CASE WHEN n = 1 THEN 'in_progress' WHEN n = 2 AND u.id % 10 = 0 THEN 'queued' ELSE 'done' END,
             now() - (n || ' hours')::interval, now() - (n || ' hours')::interval, now() - (n || ' hours')::interval,
             CASE WHEN n > 2 OR u.id % 10 <> 0 THEN 10 END, CASE WHEN n > 2 OR u.id % 10 <> 0 THEN 15 END,
             CASE WHEN n > 2 OR u.id % 10 <> 0 THEN now() - (n || ' hours')::interval END
        FROM users u CROSS JOIN generate_series(1, 30) n
        JOIN topics tp ON tp.id = ((u.id + n) % 30) + 1
       WHERE u.role = 'student';
    UPDATE attempts SET total_mark = NULL, max_total = NULL, done_at = NULL, finished_at = NULL, queued_at = NULL WHERE status = 'in_progress';

    -- 12 answers per attempt; a few are flagged for review.
    INSERT INTO answers (attempt_id, question_id, answer_text, mark, marked_by, needs_review, marked_at)
      SELECT a.id, q.id, 'text', 1, 'ai', (a.id % 500 = 0), now()
        FROM attempts a
        JOIN LATERAL (SELECT id FROM questions WHERE topic_id = a.topic_id AND level = 'AS' ORDER BY id LIMIT 12) q ON true;
  `);
  await db.exec("ANALYZE");

  student = ((await db.query<{ id: number }>("SELECT id FROM users WHERE role = 'student' ORDER BY id LIMIT 1")).rows[0]).id;
  doneAttempt = ((await db.query<{ id: number }>("SELECT id FROM attempts WHERE user_id = $1 AND status = 'done' LIMIT 1", [student])).rows[0]).id;
  openAttempt = (await db.query<{ id: number; topic_id: number }>("SELECT id, topic_id FROM attempts WHERE user_id = $1 AND status = 'in_progress' LIMIT 1", [student])).rows[0];
}, 120_000);

/** Every hot query: [name, SQL, parameters]. */
function hotQueries(): [string, string, unknown[]][] {
  const cls = 1;
  return [
    // app/actions/auth.ts, lib/auth.ts, lib/rate-limit.ts (every login and every page)
    ["login by email", "SELECT id, password_hash, role, session_version, must_change_password FROM users WHERE email = $1", ["s5@x.com"]],
    ["session user", `SELECT u.id, u.email, u.name, u.role, u.class_id, c.name FROM users u LEFT JOIN classes c ON c.id = u.class_id WHERE u.id = $1`, [student]],
    ["rate limit lookup", "SELECT fail_count FROM login_attempts WHERE key = $1", ["login:email:x"]],
    // lib/student/catalog.ts (student home, subject page)
    ["subject cards", `SELECT s.id, s.name, count(DISTINCT t.id)::int AS topics, count(q.id)::int AS questions FROM subjects s JOIN topics t ON t.subject_id = s.id JOIN questions q ON q.topic_id = t.id GROUP BY s.id ORDER BY lower(s.name)`, []],
    ["topics of a subject", `SELECT t.id, t.name, (count(*) FILTER (WHERE q.level = 'AS'))::int AS a, (count(*) FILTER (WHERE q.level = 'A2'))::int AS b FROM topics t JOIN questions q ON q.topic_id = t.id WHERE t.subject_id = $1 GROUP BY t.id ORDER BY lower(t.name)`, [1]],
    ["subject page: subject + topics in ONE query", `SELECT s.name, x.id, x.name, x."asCount", x."a2Count" FROM subjects s LEFT JOIN (SELECT t.id, t.name, t.subject_id, (count(*) FILTER (WHERE q.level = 'AS'))::int AS "asCount", (count(*) FILTER (WHERE q.level = 'A2'))::int AS "a2Count" FROM topics t JOIN questions q ON q.topic_id = t.id WHERE t.subject_id = $1 GROUP BY t.id) x ON x.subject_id = s.id WHERE s.id = $1 ORDER BY lower(x.name)`, [1]],
    // lib/student/attempts.ts
    ["start: find my open attempt", `SELECT id FROM attempts WHERE user_id = $1 AND status = 'in_progress' AND topic_id = $2 AND level IS NOT DISTINCT FROM $3::text`, [student, openAttempt.topic_id, "AS"]],
    ["start: questions in the topic", `SELECT t.subject_id, count(q.id)::int AS n FROM topics t LEFT JOIN questions q ON q.topic_id = t.id AND ($2::text IS NULL OR q.level = $2::text) WHERE t.id = $1 GROUP BY t.id`, [openAttempt.topic_id, "AS"]],
    ["test page: the attempt", `SELECT a.id, a.status, s.name, t.name, a.level FROM attempts a JOIN subjects s ON s.id = a.subject_id LEFT JOIN topics t ON t.id = a.topic_id WHERE a.id = $1 AND a.user_id = $2`, [openAttempt.id, student]],
    ["test page: the questions", `SELECT q.id, q.type, q.text, q.options, q.max_marks, q.image_url, ans.answer_text FROM attempts a JOIN answers ans ON ans.attempt_id = a.id JOIN questions q ON q.id = ans.question_id WHERE a.id = $1 AND a.user_id = $2 ORDER BY q.id`, [doneAttempt, student]],
    ["AUTOSAVE (the busiest query)", `WITH mine AS (SELECT id FROM attempts WHERE id = $2 AND user_id = $1 AND status = 'in_progress' FOR SHARE) UPDATE answers ans SET answer_text = $4, save_seq = $5, updated_at = now() FROM mine, questions q WHERE ans.attempt_id = mine.id AND ans.question_id = $3 AND q.id = ans.question_id AND ans.save_seq <= $5 AND CASE q.type WHEN 'fill_blank' THEN CASE $6::text WHEN 'empty' THEN true WHEN 'strings' THEN jsonb_array_length($4::text::jsonb) = q.blank_count ELSE false END WHEN 'match' THEN CASE $6::text WHEN 'empty' THEN true WHEN 'numbers' THEN jsonb_array_length($4::text::jsonb) = jsonb_array_length(q.items) ELSE false END ELSE true END RETURNING ans.id`, [student, openAttempt.id, 1, "x", 5, "none"]],
    ["finish: answers with scheme", `SELECT ans.id, ans.answer_text, q.type, q.max_marks, m.correct_option, m.accepted_answers FROM answers ans JOIN questions q ON q.id = ans.question_id LEFT JOIN mark_schemes m ON m.question_id = q.id WHERE ans.attempt_id = $1`, [doneAttempt]],
    ["status poll", "SELECT status FROM attempts WHERE id = $1 AND user_id = $2", [doneAttempt, student]],
    ["results page", `SELECT q.id, q.type, q.text, ans.answer_text, ans.mark, ans.feedback, ans.needs_review FROM attempts a JOIN answers ans ON ans.attempt_id = a.id JOIN questions q ON q.id = ans.question_id WHERE a.id = $1 AND a.user_id = $2 ORDER BY q.id`, [doneAttempt, student]],
    ["history (my attempts)", `SELECT a.id, a.status, a.started_at, s.name, t.name, a.level, a.total_mark, a.max_total FROM attempts a JOIN subjects s ON s.id = a.subject_id LEFT JOIN topics t ON t.id = a.topic_id WHERE a.user_id = $1 ORDER BY a.started_at DESC LIMIT 100`, [student]],
    // lib/student/progress.ts
    ["my progress chart", `SELECT a.id, a.done_at, a.total_mark, a.max_total, s.name, t.name, a.level, EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.needs_review) AS provisional FROM attempts a JOIN subjects s ON s.id = a.subject_id LEFT JOIN topics t ON t.id = a.topic_id WHERE a.user_id = $1 AND a.status = 'done' AND a.total_mark IS NOT NULL ORDER BY a.done_at DESC LIMIT 200`, [student]],
    // lib/marking/queue.ts (the worker polls this every 3 seconds)
    ["worker: claim next attempt", `SELECT id FROM attempts WHERE (status = 'queued' OR (status = 'marking' AND locked_until < now())) AND (retry_after IS NULL OR retry_after <= now()) ORDER BY queued_at NULLS LAST, id LIMIT 1 FOR UPDATE SKIP LOCKED`, []],
    ["worker: next unmarked answer", `SELECT ans.id FROM answers ans JOIN questions q ON q.id = ans.question_id LEFT JOIN mark_schemes m ON m.question_id = q.id LEFT JOIN question_images qi ON qi.question_id = q.id WHERE ans.attempt_id = $1 AND ans.mark IS NULL ORDER BY ans.id LIMIT 1`, [doneAttempt]],
    // lib/admin/*
    ["teacher: dashboard counts", `SELECT (SELECT count(*) FROM attempts WHERE status = 'queued'), (SELECT count(*) FROM attempts WHERE status = 'marking'), (SELECT min(queued_at) FROM attempts WHERE status IN ('queued', 'marking')), (SELECT count(*) FROM answers WHERE needs_review)`, []],
    ["teacher: students list + averages", `WITH page AS (SELECT u.id, u.name FROM users u WHERE u.role = 'student' ORDER BY lower(u.name), u.id LIMIT 100) SELECT p.id, st.tests, st.average FROM page p LEFT JOIN (SELECT a.user_id, count(*)::int AS tests, round(avg(round(100.0 * a.total_mark / a.max_total)))::int AS average FROM attempts a WHERE a.status = 'done' AND a.total_mark IS NOT NULL AND a.max_total > 0 AND a.user_id IN (SELECT id FROM page) GROUP BY a.user_id) st ON st.user_id = p.id`, []],
    ["teacher: class, finished tests", `SELECT a.id, a.user_id, a.status, a.done_at, a.total_mark, a.max_total, EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.needs_review) AS provisional FROM attempts a JOIN users u ON u.id = a.user_id WHERE u.class_id = $1 AND u.role = 'student' AND a.status = 'done' AND a.total_mark IS NOT NULL AND a.max_total > 0 ORDER BY a.done_at, a.id`, [cls]],
    ["teacher: class, last activity", `SELECT a.user_id, max(greatest(a.started_at, a.finished_at, a.done_at)) FROM attempts a JOIN users x ON x.id = a.user_id WHERE x.class_id = $1 GROUP BY a.user_id`, [cls]],
    ["teacher: class, review counts", `SELECT a.user_id, count(*) FROM answers ans JOIN attempts a ON a.id = ans.attempt_id JOIN users x ON x.id = a.user_id WHERE ans.needs_review AND x.class_id = $1 GROUP BY a.user_id`, [cls]],
    ["teacher: review list", `SELECT ans.id, a.id, u.id, q.text FROM answers ans JOIN attempts a ON a.id = ans.attempt_id JOIN users u ON u.id = a.user_id LEFT JOIN classes c ON c.id = u.class_id JOIN questions q ON q.id = ans.question_id WHERE ans.needs_review ORDER BY ans.marked_at ASC NULLS LAST, ans.id ASC LIMIT 50`, []],
    ["teacher: one student's attempts", `WITH page AS (SELECT a.id, a.subject_id, a.topic_id FROM attempts a WHERE a.user_id = $1 ORDER BY a.started_at DESC, a.id DESC LIMIT 50) SELECT p.id, coalesce(r.n, 0) FROM page p LEFT JOIN (SELECT attempt_id, count(*) AS n FROM answers WHERE needs_review AND attempt_id IN (SELECT id FROM page) GROUP BY attempt_id) r ON r.attempt_id = p.id`, [student]],
  ];
}

async function planOf(sql: string, params: unknown[]): Promise<string> {
  const result = await db.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) ${sql}`, params);
  return result.rows.map((r) => r["QUERY PLAN"]).join("\n");
}

describe("hot queries stay on their indexes with a big database", () => {
  it("the test data really is big (otherwise the check proves nothing)", async () => {
    const count = async (t: string) => ((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]).n;
    expect(await count("users")).toBeGreaterThanOrEqual(300);
    expect(await count("attempts")).toBeGreaterThanOrEqual(8000);
    expect(await count("answers")).toBeGreaterThanOrEqual(90_000);
  });

  it("every student-facing query and the marking worker use indexes (no scan of the whole attempts / answers table)", async () => {
    const offenders: string[] = [];
    const checked: string[] = [];
    for (const [name, sql, params] of hotQueries().filter(([n]) => !n.startsWith("teacher:"))) {
      const plan = await planOf(sql, params);
      if (process.env.SHOW_PLANS) console.log(`\n=== ${name}\n${plan}`);
      checked.push(name);
      const scanned = [...plan.matchAll(/Seq Scan on (\w+)/g)].map((m) => m[1]).filter((t) => t === "attempts" || t === "answers");
      if (scanned.length > 0) offenders.push(`${name}: reads the whole ${[...new Set(scanned)].join(" and ")} table`);
    }
    expect(checked).toContain("AUTOSAVE (the busiest query)");
    expect(checked.length).toBeGreaterThanOrEqual(15);
    expect(offenders).toEqual([]);
  });

  // The teacher's pages are used by ONE person, so they may read a whole table when a class is a big share of it
  // (here one class = 10% of all attempts, so a hash join is the right plan; they take a few milliseconds). What would be a
  // real danger is a scan repeated for every row (a "loop"), or a query that is simply slow at this size.
  it("the teacher's queries never repeat a table scan per row and stay fast at this size", async () => {
    const problems: string[] = [];
    let checked = 0;
    for (const [name, sql, params] of hotQueries().filter(([n]) => n.startsWith("teacher:"))) {
      const plan = await planOf(sql, params);
      if (process.env.SHOW_PLANS) console.log(`\n=== ${name}\n${plan}`);
      checked++;
      for (const m of plan.matchAll(/Seq Scan on (attempts|answers)[^\n]*loops=(\d+)/g)) {
        if (Number(m[2]) > 1) problems.push(`${name}: scans ${m[1]} ${m[2]} times (once per row)`);
      }
      const ms = Number(/Execution Time: ([\d.]+) ms/.exec(plan)?.[1]);
      if (!(ms < 250)) problems.push(`${name}: took ${ms} ms (limit 250 ms)`);
    }
    expect(checked).toBeGreaterThanOrEqual(7);
    expect(problems).toEqual([]);
  });
});
