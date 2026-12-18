// Subjects and the student list, tested against an in-memory Postgres (tests/helpers/pglite.ts).
// The real Neon database is never touched.
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());

import { memoryDb } from "./helpers/pglite";
import { createSubject, getSubject, listSubjects, listSubjectsWithTopics, renameSubject } from "@/lib/admin/subjects";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { buildTemplateCsv } from "@/lib/admin/question-template";
import { STUDENTS_PAGE_SIZE, listStudents } from "@/lib/admin/students";

let db: Awaited<ReturnType<typeof memoryDb>>;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;

beforeAll(async () => {
  db = await memoryDb();
});

describe("subjects", () => {
  it("creates subjects and lists them A-Z", async () => {
    expect(await createSubject("Physics")).toBeNull();
    expect(await createSubject("biology")).toBeNull();
    expect((await listSubjects()).map((s) => s.name)).toEqual(["biology", "Physics"]);
  });

  it("names are unique ignoring capital letters", async () => {
    expect(await createSubject("PHYSICS")).toContain("already exists");
    expect(await createSubject("pHySiCs")).toContain("already exists");
  });

  it("renames, refuses a rename onto another subject's name, allows changing only the case", async () => {
    const [bio] = await rows("SELECT id FROM subjects WHERE name = 'biology'");
    const id = bio.id as number;
    expect(await renameSubject(id, "PHYSICS")).toContain("already exists");
    expect(await renameSubject(id, "BIOLOGY")).toBeNull(); // same subject, new capitals: fine
    expect((await getSubject(id))?.name).toBe("BIOLOGY");
    expect(await renameSubject(id, "Biology")).toBeNull();
  });

  it("getSubject returns null for nonsense ids", async () => {
    expect(await getSubject(999999)).toBeNull();
    expect(await getSubject(-1)).toBeNull();
    expect(await getSubject(Number("abc"))).toBeNull();
  });

  it("the database itself refuses a case-variant duplicate subject or topic (migration 005)", async () => {
    await expect(db.run("INSERT INTO subjects (name) VALUES ('PHYSICS')")).rejects.toThrow();
    const [physics] = await rows("SELECT id FROM subjects WHERE name = 'Physics'");
    await db.run("INSERT INTO topics (subject_id, name) VALUES ($1, 'Temp topic')", [physics.id]);
    await expect(db.run("INSERT INTO topics (subject_id, name) VALUES ($1, 'TEMP TOPIC')", [physics.id])).rejects.toThrow();
    await db.run("DELETE FROM topics WHERE name = 'Temp topic'");
  });

  it("lists every subject with its topics and question counts", async () => {
    const [physics] = await rows("SELECT id FROM subjects WHERE name = 'Physics'");
    await importQuestions(physics.id as number, parseQuestionCsv(buildTemplateCsv(), "Physics").questions, await testAdmin());

    const summary = await listSubjectsWithTopics();
    expect(summary.map((s) => s.name)).toEqual(["Biology", "Physics"]);
    const bio = summary.find((s) => s.name === "Biology")!;
    expect(bio).toMatchObject({ questions: 0, topics: [] }); // a subject with no topics still shows
    const phys = summary.find((s) => s.name === "Physics")!;
    expect(phys.questions).toBe(6);
    expect(phys.topics).toEqual([
      { id: expect.any(Number), name: "Forces", questions: 3, intro: "" },
      { id: expect.any(Number), name: "Motion", questions: 3, intro: "" },
    ]);
  });
});

describe("student list", () => {
  let classA: number;
  let classB: number;

  beforeAll(async () => {
    classA = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
    classB = (await rows("INSERT INTO classes (name) VALUES ('Year 12B') RETURNING id"))[0].id as number;
    // An admin (must never appear in the list) and a few named students.
    await db.run("INSERT INTO users (email, name, password_hash, role) VALUES ('admin@example.com', 'Admin Person', 'secret-hash', 'admin')");
    await db.run(
      `INSERT INTO users (email, name, password_hash, role, class_id) VALUES
         ('zara@example.com', 'Zara Khan', 'secret-hash', 'student', $1),
         ('amir@example.com', 'amir Rahimov', 'secret-hash', 'student', $1),
         ('lola@school.org', 'Lola 50% Smith', 'secret-hash', 'student', $2)`,
      [classA, classB],
    );
    // 120 more students so we can test paging.
    await db.run(
      `INSERT INTO users (email, name, password_hash, role, class_id)
       SELECT 'bulk' || g || '@example.com', 'Bulk ' || lpad(g::text, 3, '0'), 'secret-hash', 'student', $1
         FROM generate_series(1, 120) g`,
      [classB],
    );
  });

  it("lists only students (never the admin) with name, email, class and registered date", async () => {
    const { rows: found, total } = await listStudents({ search: "zara", page: 1 });
    expect(total).toBe(1);
    expect(found[0]).toMatchObject({ name: "Zara Khan", email: "zara@example.com", className: "Year 12A" });
    expect(found[0].createdAt).toBeInstanceOf(Date);
    expect((await listStudents({ search: "admin", page: 1 })).total).toBe(0);
  });

  it("NEVER returns password hashes", async () => {
    const { rows: found } = await listStudents({ page: 1 });
    for (const row of found) {
      // (phase 5 added the finished-test count and the average: still nothing secret.)
      expect(Object.keys(row).sort()).toEqual(["avatarVersion", "averagePercent", "classId", "className", "createdAt", "email", "id", "name", "testsFinished"]);
    }
    expect(JSON.stringify(found)).not.toContain("secret-hash");
    // The query code never even names the column, and never uses SELECT u.*.
    const source = fs.readFileSync(path.resolve(__dirname, "../lib/admin/students.ts"), "utf8");
    expect(source).not.toMatch(/password_hash/);
    expect(source).not.toMatch(/\bu\.\*/);
  });

  it("filters by class and searches name or email, ignoring capitals", async () => {
    expect((await listStudents({ classId: classA, page: 1 })).total).toBe(2);
    expect((await listStudents({ search: "AMIR", page: 1 })).rows[0].name).toBe("amir Rahimov");
    expect((await listStudents({ search: "school.org", page: 1 })).rows[0].name).toBe("Lola 50% Smith"); // by email
    expect((await listStudents({ classId: classA, search: "lola", page: 1 })).total).toBe(0); // filters combine
  });

  it("searches % literally", async () => {
    expect((await listStudents({ search: "50%", page: 1 })).total).toBe(1);
    expect((await listStudents({ search: "%", page: 1 })).total).toBe(1); // only Lola has a literal %
  });

  it("pages 100 at a time and always reports the full total", async () => {
    const first = await listStudents({ page: 1 });
    expect(first.total).toBe(123);
    expect(first.rows).toHaveLength(STUDENTS_PAGE_SIZE);
    const second = await listStudents({ page: 2 });
    expect(second.total).toBe(123);
    expect(second.rows).toHaveLength(23);
    const past = await listStudents({ page: 9 });
    expect(past.rows).toHaveLength(0);
    expect(past.total).toBe(123); // total is right even past the last page
  });

  it("is sorted by name, ignoring capitals", async () => {
    const names = (await listStudents({ classId: classA, page: 1 })).rows.map((s) => s.name);
    expect(names).toEqual(["amir Rahimov", "Zara Khan"]);
  });
});
