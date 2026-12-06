// scripts/db-copy.mjs (used by db-export.mjs / db-import.mjs): moving your classes, subjects and questions to a new
// database, and full backups. Two throwaway in-memory databases stand in for "the old one" and "the new one"
// (PGlite, built from the real migration files). No real database is ever touched.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { ALL_TABLES, CONTENT_TABLES, exportTables, importDump, summarize } from "../scripts/db-copy.mjs";

async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  const dir = path.resolve(__dirname, "../migrations");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
  return db;
}

const PICTURE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300, 7)]);
const SCHEME_PICTURE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200, 9)]);

/** "The old database": content, plus a teacher, two students, tests, answers and AI usage. */
async function seedSource(db: PGlite) {
  await db.exec(`
    INSERT INTO classes (name) VALUES ('Year 12A'), ('Year 12B');
    INSERT INTO subjects (name) VALUES ('Computer Science');
    INSERT INTO topics (subject_id, name) VALUES (1, 'Data representation'), (1, 'Networks');
    INSERT INTO questions (topic_id, level, type, text, options, max_marks) VALUES
      (1, 'AS', 'long', 'Explain binary.', NULL, 3),
      (1, 'AS', 'mcq', 'Which is base 16?', '["Binary","Hex"]'::jsonb, 1),
      (2, 'A2', 'short', 'What does IP stand for?', NULL, 1);
    INSERT INTO mark_schemes (question_id, points, correct_option, accepted_answers) VALUES
      (1, '["Two states","Simple circuits"]'::jsonb, NULL, NULL), (2, NULL, 1, NULL), (3, NULL, NULL, '["internet protocol"]'::jsonb);
    INSERT INTO users (email, name, password_hash, role, class_id) VALUES
      ('teacher@school.test', 'Teacher', 'hash-admin', 'admin', NULL),
      ('amira@school.test', 'Amira', 'hash-amira', 'student', 1),
      ('bilal@school.test', 'Bilal', 'hash-bilal', 'student', 2);
    INSERT INTO attempts (user_id, subject_id, topic_id, level, status, finished_at, queued_at, total_mark, max_total, done_at)
      VALUES (2, 1, 1, 'AS', 'done', '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z', 4, 4, '2026-11-02T10:05:00Z');
    INSERT INTO answers (attempt_id, question_id, answer_text, mark, awarded_points, feedback, needs_review, marked_by, review_reason, original_mark, overridden_at)
      VALUES (1, 1, 'Two states', 3, '["Two states"]'::jsonb, 'Good', false, 'teacher', 'was unsure', 2, '2026-11-03T09:00:00Z'),
             (1, 2, '1', 1, NULL, NULL, false, 'code', NULL, NULL, NULL);
    INSERT INTO ai_usage (day, input_tokens, output_tokens, requests) VALUES ('2026-11-02', 12345, 678, 9);
    INSERT INTO teacher_subjects (teacher_id, subject_id, assigned_by) VALUES (1, 1, 1);
    UPDATE attempts SET checked_by = 1, checked_at = '2026-11-02T10:05:00Z' WHERE id = 1;
    INSERT INTO books (title, subject_id, source, storage_key, file_size, original_name, visibility, created_by)
      VALUES ('Past paper notes', 1, 'upload', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 4096, 'notes.pdf', 'classes', 1);
    INSERT INTO book_classes (book_id, class_id) VALUES (1, 1);
    INSERT INTO book_covers (book_id, data) VALUES (1, '\x52494646');
    INSERT INTO books_audit (book_id, changed_by, action, summary) VALUES (1, 1, 'add', '{"title":"Past paper notes"}');
  `);
  await db.query("INSERT INTO question_images (question_id, content_type, data, version) VALUES (1, 'image/png', $1, 'v1')", [PICTURE]);
  await db.query("UPDATE mark_schemes SET image = $1, image_type = 'image/png' WHERE question_id = 1", [SCHEME_PICTURE]);
}

const count = async (db: PGlite, table: string) => ((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]).n;
const everything = async (db: PGlite, table: string) =>
  JSON.stringify((await db.query(`SELECT * FROM ${table} ORDER BY 1`)).rows, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v));

let source: PGlite;
let target: PGlite;
beforeEach(async () => {
  source = await freshDb();
  target = await freshDb();
  await seedSource(source);
}, 30_000);

describe("moving content to a new database", () => {
  it("copies classes, subjects, topics, questions, schemes and pictures exactly (same ids, same pictures)", async () => {
    const dump = await exportTables(source, CONTENT_TABLES);
    expect(summarize(dump)).toEqual({ classes: 2, subjects: 1, topics: 2, questions: 3, mark_schemes: 3, question_images: 1 });
    await importDump(target, JSON.parse(JSON.stringify(dump))); // through a real JSON file's worth of text

    for (const table of CONTENT_TABLES) expect(await everything(target, table), table).toBe(await everything(source, table));
    const image = (await target.query<{ data: Uint8Array }>("SELECT data FROM question_images WHERE question_id = 1")).rows[0];
    expect(Buffer.from(image.data).equals(PICTURE)).toBe(true);
    const scheme = (await target.query<{ image: Uint8Array }>("SELECT image FROM mark_schemes WHERE question_id = 1")).rows[0];
    expect(Buffer.from(scheme.image).equals(SCHEME_PICTURE)).toBe(true);
    // The generated fingerprint was worked out again by the new database (so re-uploading a CSV still updates, not duplicates).
    expect((await target.query<{ text_hash: string }>("SELECT text_hash FROM questions WHERE id = 1")).rows[0].text_hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("the content copy leaves the books out (they point at users)", () => {
    for (const t of ["books", "book_classes", "book_covers", "books_audit"]) expect(CONTENT_TABLES).not.toContain(t);
  });

  it("does not touch students or the teacher account, and never changes the source", async () => {
    await target.exec("INSERT INTO users (email, name, password_hash, role) VALUES ('new-teacher@x.test', 'New teacher', 'h', 'admin')");
    const sourceBefore = await Promise.all(ALL_TABLES.map((t) => everything(source, t)));
    await importDump(target, await exportTables(source, CONTENT_TABLES));
    expect(await count(target, "users")).toBe(1);
    expect(await count(target, "attempts")).toBe(0);
    expect(await Promise.all(ALL_TABLES.map((t) => everything(source, t)))).toEqual(sourceBefore);
  });

  it("moves the id counters past the imported ids, so new rows never clash", async () => {
    await importDump(target, await exportTables(source, CONTENT_TABLES));
    await target.exec("INSERT INTO classes (name) VALUES ('Year 13'); INSERT INTO subjects (name) VALUES ('Physics')");
    expect((await target.query<{ id: number }>("SELECT id FROM classes WHERE name = 'Year 13'")).rows[0].id).toBe(3);
    expect((await target.query<{ id: number }>("SELECT id FROM subjects WHERE name = 'Physics'")).rows[0].id).toBe(2);
    await target.exec("INSERT INTO topics (subject_id, name) VALUES (1, 'New topic')");
    await target.exec("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES (1, 'AS', 'long', 'A brand new question', 2)");
    expect((await target.query<{ id: number }>("SELECT id FROM questions WHERE text = 'A brand new question'")).rows[0].id).toBe(4);
  });

  it("refuses a target that already has data, and writes nothing", async () => {
    await target.exec("INSERT INTO classes (name) VALUES ('Existing class')");
    await expect(importDump(target, await exportTables(source, CONTENT_TABLES))).rejects.toThrow(/already has 1 row\(s\) in "classes"/);
    expect(await count(target, "subjects")).toBe(0);
    expect(await count(target, "questions")).toBe(0);
  });

  it("rolls everything back if one table cannot be imported", async () => {
    const dump = await exportTables(source, CONTENT_TABLES);
    dump.tables.mark_schemes[0].question_id = 999; // a scheme for a question that does not exist
    await expect(importDump(target, dump)).rejects.toThrow();
    for (const table of CONTENT_TABLES) expect(await count(target, table), table).toBe(0);
  });

  it("refuses files that are not dumps, unknown tables, and columns the target database does not have", async () => {
    await expect(importDump(target, { hello: "world" })).rejects.toThrow(/not a dump/);
    await expect(importDump(target, { format: "alevel-practice-dump-1", tables: { passwords: [] } })).rejects.toThrow(/Unknown table/);
    const dump = await exportTables(source, ["classes"]);
    dump.tables.classes[0].colour = "violet";
    await expect(importDump(target, dump)).rejects.toThrow(/does not have/);
    expect(await count(target, "classes")).toBe(0);
  });
});

describe("full backup and restore", () => {
  it("restores students (with their password hashes), tests, answers and the teacher's audit trail exactly", async () => {
    await target.exec("INSERT INTO users (email, name, password_hash, role) VALUES ('auto@created.test', 'Teacher', 'new-hash', 'admin')"); // what the app makes on its first start
    const dump = await exportTables(source, ALL_TABLES);
    expect(summarize(dump)).toMatchObject({ users: 3, teacher_subjects: 1, attempts: 1, answers: 2, ai_usage: 1, books: 1, book_classes: 1, book_covers: 1, books_audit: 1 });
    await importDump(target, JSON.parse(JSON.stringify(dump)));

    for (const table of ALL_TABLES) expect(await everything(target, table), table).toBe(await everything(source, table));
    const teacher = (await target.query<{ email: string }>("SELECT email FROM users WHERE role = 'admin'")).rows;
    expect(teacher).toEqual([{ email: "teacher@school.test" }]); // the auto-created one was replaced, not duplicated
    const answer = (await target.query<{ awarded_points: string[]; original_mark: number; review_reason: string }>("SELECT awarded_points, original_mark, review_reason FROM answers WHERE id = 1")).rows[0];
    expect(answer).toEqual({ awarded_points: ["Two states"], original_mark: 2, review_reason: "was unsure" });
    await target.exec("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('new@x.test', 'New', 'h', 'student', 1)");
    expect((await target.query<{ id: number }>("SELECT id FROM users WHERE email = 'new@x.test'")).rows[0].id).toBe(4);
  });

  it("refuses to restore over a database that already has students", async () => {
    await target.exec("INSERT INTO classes (name) VALUES ('C'); INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('s@x.test', 'S', 'h', 'student', 1)");
    // content tables are not empty either, but even the users check alone must stop it
    await expect(importDump(target, await exportTables(source, ["users"]))).rejects.toThrow(/already has/);
    expect(await count(target, "users")).toBe(1);
  });
});

describe("questions that point at users (owner_id, retired_by) and retired questions", () => {
  // Question 1 is owned by the teacher and retired by them; question 2 is owned, not retired; question 3 has neither.
  async function seedOwned(db: PGlite) {
    await db.exec(`
      UPDATE questions SET owner_id = 1, retired_at = '2026-11-20T08:00:00Z', retired_by = 1 WHERE id = 1;
      UPDATE questions SET owner_id = 2 WHERE id = 2;
    `);
  }
  const state = async (db: PGlite) =>
    (await db.query<{ id: number; owner_id: number | null; retired_at: unknown; retired_by: number | null }>("SELECT id, owner_id, retired_at, retired_by FROM questions ORDER BY id")).rows;

  it("the content copy works into an empty database: people are not copied, so owner and retired-by stay empty, but a retired question stays retired", async () => {
    await seedOwned(source);
    await importDump(target, JSON.parse(JSON.stringify(await exportTables(source, CONTENT_TABLES))));
    const rows = await state(target);
    expect(rows.map((r) => [r.owner_id, r.retired_by])).toEqual([[null, null], [null, null], [null, null]]);
    expect(rows[0].retired_at).not.toBeNull();
    expect(rows[1].retired_at).toBeNull();
    expect(await count(target, "users")).toBe(0);
  });

  it("the full backup restores owner, retired-by and retired-at exactly", async () => {
    await seedOwned(source);
    await importDump(target, JSON.parse(JSON.stringify(await exportTables(source, ALL_TABLES))));
    expect(JSON.stringify(await state(target))).toBe(JSON.stringify(await state(source)));
    expect((await state(target))[0]).toMatchObject({ owner_id: 1, retired_by: 1 });
  });

  it("an older dump without the retired columns still imports", async () => {
    const dump = JSON.parse(JSON.stringify(await exportTables(source, CONTENT_TABLES)));
    for (const row of dump.tables.questions) {
      delete row.retired_at;
      delete row.retired_by;
    }
    await importDump(target, dump);
    expect(await count(target, "questions")).toBe(3);
  });
});
