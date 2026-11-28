// fill_blank and match on an in-memory Postgres (tests/helpers/pglite.ts, built from the real migrations).
// The real Neon database is never touched and the AI is never called.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
// The AI must never be reached by these question types: constructing the client would fail the test.
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      throw new Error("the AI must not be used for fill_blank / match");
    }
  },
}));

import { memoryDb } from "./helpers/pglite";
import { createSubject } from "@/lib/admin/subjects";
import { getQuestionForEdit, importQuestions, updateQuestion } from "@/lib/admin/questions";
import { parseQuestionCsv, validateQuestionFields, type QuestionFields } from "@/lib/admin/question-validation";
import { finishAttempt } from "@/lib/marking/finish";
import { getSubjectWithTopics, listSubjectCards } from "@/lib/student/catalog";
import { getTestForUser, startOrResumeAttempt } from "@/lib/student/attempts";
import { STUDENT_UI_TYPES } from "@/lib/student/question-types";

let db: Awaited<ReturnType<typeof memoryDb>>;
let subjectId: number;
let studentId: number;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const idOf = async (text: string) => (await rows("SELECT id FROM questions WHERE text = $1", [text]))[0].id as number;

const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer,blanks,items",
  'Units,AS,fill_blank,"Pressure is {{1}}, force is {{2}}.",3,,,,"pascal|Pa @2\nnewton|N",',
  'Units,AS,match,Match quantity to unit.,3,,"newton\njoule\npascal","1=A\n2=B @2",,"Force\nEnergy"',
  "Units,AS,short,Unit of power?,1,,,watt,,",
  "Solo,AS,fill_blank,{{1}} is the SI unit of mass.,1,,,,kilogram|kg,",
].join("\n");

beforeAll(async () => {
  db = await memoryDb();
  await createSubject("Physics");
  subjectId = (await rows("SELECT id FROM subjects WHERE name = 'Physics'"))[0].id as number;
  const classId = (await rows("INSERT INTO classes (name) VALUES ('12A') RETURNING id"))[0].id as number;
  studentId = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('s@test.invalid','S','x','student',$1) RETURNING id", [classId]))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Physics");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, await testAdmin());
});

describe("migration 014", () => {
  it("allows the new types and the new columns exist", async () => {
    const types = await rows("SELECT type FROM questions ORDER BY id");
    expect(types.map((r) => r.type)).toEqual(["fill_blank", "match", "short", "fill_blank"]);
    const cols = await rows("SELECT column_name FROM information_schema.columns WHERE table_name IN ('questions','mark_schemes')");
    const names = cols.map((c) => c.column_name);
    for (const c of ["items", "blank_count", "blanks", "pairs"]) expect(names).toContain(c);
  });

  it("the database refuses a bad type, a fill_blank without a count and a match without items", async () => {
    const topic = (await rows("SELECT id FROM topics LIMIT 1"))[0].id as number;
    const insert = (type: string, extra = "") =>
      db.run(`INSERT INTO questions (topic_id, level, type, text, max_marks ${extra ? ", " + extra.split("|")[0] : ""}) VALUES (${topic}, 'AS', '${type}', 'x-${type}-${extra}', 1 ${extra ? ", " + extra.split("|")[1] : ""})`);
    await expect(insert("essay")).rejects.toThrow();
    await expect(insert("fill_blank")).rejects.toThrow();
    await expect(insert("fill_blank", "blank_count|0")).rejects.toThrow();
    await expect(insert("match")).rejects.toThrow();
    await expect(insert("match", "items|'[\"a\"]'")).rejects.toThrow(); // options still missing
  });
});

describe("import, edit round trip and re-upload", () => {
  it("stores student-safe data on the question and the scheme in mark_schemes", async () => {
    const f = (await rows("SELECT q.blank_count, q.items, m.blanks, m.pairs FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE q.text LIKE 'Pressure is%'"))[0];
    expect(f.blank_count).toBe(2);
    expect(f.items).toBeNull();
    expect(f.blanks).toEqual([{ accepted: ["pascal", "Pa"], marks: 2 }, { accepted: ["newton", "N"], marks: 1 }]);
    const m = (await rows("SELECT q.blank_count, q.items, q.options, m.blanks, m.pairs FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE q.type = 'match'"))[0];
    expect(m.items).toEqual(["Force", "Energy"]);
    expect(m.options).toEqual(["newton", "joule", "pascal"]);
    expect(m.pairs).toEqual([{ option: 0, marks: 1 }, { option: 1, marks: 2 }]);
    expect(m.blanks).toBeNull();
  });

  it("the edit form shows the same text that was imported, and saving it changes nothing", async () => {
    for (const text of ["Pressure is {{1}}, force is {{2}}.", "Match quantity to unit."]) {
      const id = await idOf(text);
      const before = await rows("SELECT q.items, q.options, q.blank_count, m.blanks, m.pairs FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE q.id = $1", [id]);
      const form = (await getQuestionForEdit(id)) as Record<string, string>;
      expect(form.blanks + form.items).not.toBe("");
      const result = validateQuestionFields(form as QuestionFields);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(await updateQuestion(id, subjectId, result.question, await testAdmin())).toBeNull();
      const after = await rows("SELECT q.items, q.options, q.blank_count, m.blanks, m.pairs FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE q.id = $1", [id]);
      expect(after).toEqual(before);
    }
    const form = (await getQuestionForEdit(await idOf("Pressure is {{1}}, force is {{2}}."))) as Record<string, string>;
    expect(form.blanks).toBe("pascal|Pa @2\nnewton|N");
    const match = (await getQuestionForEdit(await idOf("Match quantity to unit."))) as Record<string, string>;
    expect(match.correct_answer).toBe("1=A\n2=B @2");
  });

  it("re-uploading the CSV updates instead of duplicating", async () => {
    const parsed = parseQuestionCsv(CSV.replace("pascal|Pa @2", "pascal|Pa|N m^-2 @2"), "Physics");
    const summary = await importQuestions(subjectId, parsed.questions, await testAdmin());
    expect(summary).toMatchObject({ created: 0, updated: 4 });
    const blanks = (await rows("SELECT m.blanks FROM mark_schemes m JOIN questions q ON q.id = m.question_id WHERE q.text LIKE 'Pressure is%'"))[0].blanks;
    expect((blanks as { accepted: string[] }[])[0].accepted).toEqual(["pascal", "Pa", "N m^-2"]);
  });

  it("changing the type clears the other type's columns", async () => {
    const id = await idOf("{{1}} is the SI unit of mass.");
    const result = validateQuestionFields({ topic: "Solo", level: "AS", type: "short", question: "{{1}} is the SI unit of mass.", max_marks: "1", correct_answer: "kg" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await updateQuestion(id, subjectId, result.question, await testAdmin())).toBeNull();
    const r = (await rows("SELECT q.blank_count, q.items, m.blanks, m.pairs, m.accepted_answers FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE q.id = $1", [id]))[0];
    expect(r).toMatchObject({ blank_count: null, items: null, blanks: null, pairs: null, accepted_answers: ["kg"] });
  });

  it("a teacher cannot edit a fill_blank / match question they do not own", async () => {
    const teacher = (await rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('t@test.invalid','T','x','teacher','approved') RETURNING id"))[0].id as number;
    const id = await idOf("Match quantity to unit.");
    const form = (await getQuestionForEdit(id)) as Record<string, string>;
    const result = validateQuestionFields(form as QuestionFields);
    if (!result.ok) throw new Error("form should be valid");
    expect(await updateQuestion(id, subjectId, result.question, { id: teacher, role: "teacher" })).toBe("You can only edit your own questions.");
  });
});

describe("finishing a test with these types (marked by code, never by the AI)", () => {
  async function attemptWith(answersByText: Record<string, string>): Promise<number> {
    const attemptId = (await rows("INSERT INTO attempts (user_id, subject_id) VALUES ($1, $2) RETURNING id", [studentId, subjectId]))[0].id as number;
    for (const [text, answer] of Object.entries(answersByText)) {
      await rows("INSERT INTO answers (attempt_id, question_id, answer_text) VALUES ($1, $2, $3)", [attemptId, await idOf(text), answer]);
    }
    return attemptId;
  }
  const FILL = "Pressure is {{1}}, force is {{2}}.";
  const MATCH = "Match quantity to unit.";
  const result = async (attemptId: number) => ({
    attempt: (await rows("SELECT status, total_mark, max_total FROM attempts WHERE id = $1", [attemptId]))[0],
    answers: await rows("SELECT q.type, ans.mark, ans.marked_by, ans.feedback FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY q.type", [attemptId]),
  });

  it("gives partial marks, finishes straight away and writes no feedback", async () => {
    const id = await attemptWith({ [FILL]: '[" PA ","wrong"]', [MATCH]: "[0,0]" });
    expect(await finishAttempt(id, studentId)).toEqual({ result: "finished", status: "done" });
    const r = await result(id);
    expect(r.attempt).toEqual({ status: "done", total_mark: 3, max_total: 6 }); // fill 2 + match 1
    expect(r.answers).toEqual([
      { type: "fill_blank", mark: 2, marked_by: "code", feedback: null },
      { type: "match", mark: 1, marked_by: "code", feedback: null },
    ]);
  });

  it("bad JSON and blank answers score 0 and never get stuck in the queue", async () => {
    const id = await attemptWith({ [FILL]: "{{not json", [MATCH]: "" });
    expect(await finishAttempt(id, studentId)).toEqual({ result: "finished", status: "done" });
    expect((await result(id)).attempt).toMatchObject({ status: "done", total_mark: 0 });
  });

  it("full marks", async () => {
    const id = await attemptWith({ [FILL]: '["pascal","N"]', [MATCH]: "[0,1]" });
    await finishAttempt(id, studentId);
    expect((await result(id)).attempt).toMatchObject({ status: "done", total_mark: 6, max_total: 6 });
  });
});

describe("student side: the new types are answerable now", () => {
  it("STUDENT_UI_TYPES lists the new types", () => {
    expect(STUDENT_UI_TYPES).toContain("fill_blank");
    expect(STUDENT_UI_TYPES).toContain("match");
  });

  it("the catalogue counts every question a student can answer", async () => {
    const cards = await listSubjectCards();
    expect(cards).toEqual([{ id: subjectId, name: "Physics", topics: 2, questions: 4 }]); // fill + match + short in Units, plus "Solo" (changed to short above)
    const subject = await getSubjectWithTopics(subjectId);
    expect(subject?.topics.map((t) => t.name)).toEqual(["Solo", "Units"]);
  });

  it("starting a test creates answers for the new types too, with no scheme data in what the student gets", async () => {
    const units = (await rows("SELECT id FROM topics WHERE name = 'Units'"))[0].id as number;
    const started = await startOrResumeAttempt(studentId, units, null);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const test = await getTestForUser(started.attemptId, studentId);
    expect(test?.questions.map((q) => q.type).sort()).toEqual(["fill_blank", "match", "short"]);
    expect(JSON.stringify(test)).not.toMatch(/blanks|pairs|accepted/);
  });
});
