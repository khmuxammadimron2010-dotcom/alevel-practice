// Questions + marking scheme import, add and edit, tested against an in-memory Postgres
// (tests/helpers/pglite.ts). The real Neon database is never touched.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());

// The upload action needs the logged-in admin, cache refreshing and redirects: fake those three.
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => ({ id: 1, role: "admin" }),
  requireStaff: async () => ({ id: 1, role: "admin" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { memoryDb } from "./helpers/pglite";
import { uploadQuestionsAction, createQuestionAction } from "@/app/actions/questions";
import { buildTemplateCsv } from "@/lib/admin/question-template";
import { parseQuestionCsv, type ParsedQuestion } from "@/lib/admin/question-validation";
import { createSubject } from "@/lib/admin/subjects";
import { createQuestion, getQuestionForEdit, importQuestions, listQuestions, updateQuestion } from "@/lib/admin/questions";

let db: Awaited<ReturnType<typeof memoryDb>>;
let physicsId: number;
let chemistryId: number;

const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const count = async (table: string) => ((await rows(`SELECT count(*)::int AS n FROM ${table}`))[0].n as number);
const template = (subject = "Physics") => parseQuestionCsv(buildTemplateCsv(), subject).questions;

function uploadForm(subjectId: number | string, csv: string): FormData {
  const form = new FormData();
  form.set("subject_id", String(subjectId));
  form.set("file", new File([csv], "questions.csv", { type: "text/csv" }));
  return form;
}

beforeAll(async () => {
  db = await memoryDb();
  await createSubject("Physics");
  await createSubject("Chemistry");
  physicsId = (await rows("SELECT id FROM subjects WHERE name = 'Physics'"))[0].id as number;
  chemistryId = (await rows("SELECT id FROM subjects WHERE name = 'Chemistry'"))[0].id as number;
});

describe("import", () => {
  it("imports the template into the chosen subject and creates only topics", async () => {
    const summary = await importQuestions(physicsId, template(), await testAdmin());
    expect(summary).toEqual({ created: 6, updated: 0, newTopics: 2 }); // Motion + Forces
    expect(await count("subjects")).toBe(2); // no subject was created
    const topics = await rows("SELECT name, subject_id FROM topics ORDER BY name");
    expect(topics).toEqual([
      { name: "Forces", subject_id: physicsId },
      { name: "Motion", subject_id: physicsId },
    ]);
  });

  it("stores each kind of marking scheme", async () => {
    const m = await rows(
      `SELECT q.type, m.points, m.correct_option, m.accepted_answers
         FROM questions q JOIN mark_schemes m ON m.question_id = q.id ORDER BY q.id`,
    );
    expect(m[0]).toMatchObject({ type: "long", points: ["Acceleration is the rate of change of velocity", "The SI unit is metre per second squared (m s^-2)"], correct_option: null, accepted_answers: null });
    expect(m[1]).toMatchObject({ type: "short", points: null, accepted_answers: ["newton", "N"] });
    expect(m[2]).toMatchObject({ type: "mcq", correct_option: 2, points: null }); // option C = Velocity
  });

  it("re-uploading the same questions UPDATES them (same ids, no duplicates)", async () => {
    const idsBefore = (await rows("SELECT id FROM questions ORDER BY id")).map((r) => r.id);
    const summary = await importQuestions(physicsId, template(), await testAdmin());
    expect(summary).toEqual({ created: 0, updated: 6, newTopics: 0 });
    expect((await rows("SELECT id FROM questions ORDER BY id")).map((r) => r.id)).toEqual(idsBefore);
    expect(await count("mark_schemes")).toBe(6);
  });

  it("a re-upload with a changed scheme and marks replaces the old scheme", async () => {
    const changed: ParsedQuestion = { ...template()[0], points: ["only one point now"], maxMarks: 5 };
    await importQuestions(physicsId, [changed], await testAdmin());
    const r = await rows("SELECT q.max_marks, m.points FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE q.type = 'long'");
    expect(r).toEqual([{ max_marks: 5, points: ["only one point now"] }]);
    expect(await count("questions")).toBe(6);
  });

  it("topic names match case-insensitively inside the subject", async () => {
    const shouting: ParsedQuestion = { ...template()[1], topic: "MOTION" };
    expect(await importQuestions(physicsId, [shouting], await testAdmin())).toEqual({ created: 0, updated: 1, newTopics: 0 });
  });

  it("changing a question's type on re-upload replaces its scheme completely", async () => {
    const asLong: ParsedQuestion = { ...template()[1], type: "long", acceptedAnswers: null, points: ["newton"] };
    await importQuestions(physicsId, [asLong], await testAdmin());
    const r = await rows("SELECT m.points, m.accepted_answers FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE q.text LIKE 'What is the SI unit of force%'");
    expect(r).toEqual([{ points: ["newton"], accepted_answers: null }]);
  });

  it("the same wording in ANOTHER subject is a separate question", async () => {
    const summary = await importQuestions(chemistryId, template("Chemistry"), await testAdmin());
    expect(summary.created).toBe(6);
    expect(await count("questions")).toBe(12);
  });

  it("is all-or-nothing: one bad question rolls back everything, including new topics", async () => {
    const before = await count("questions");
    const good: ParsedQuestion = { ...template()[0], topic: "Brand new topic", text: "A brand new question?" };
    const bad = { ...template()[0], topic: "Brand new topic", text: "Another one", level: "XX" } as unknown as ParsedQuestion;
    await expect(importQuestions(physicsId, [good, bad], await testAdmin())).rejects.toThrow();
    expect(await count("questions")).toBe(before);
    expect(await rows("SELECT 1 FROM topics WHERE name = 'Brand new topic'")).toHaveLength(0);
  });
});

describe("the upload action (what the admin's browser calls)", () => {
  const HEADER = "subject,topic,level,type,question,max_marks,marking_scheme,options,correct_answer";

  it("rejects an upload with no subject chosen, and a made-up subject id", async () => {
    expect((await uploadQuestionsAction({}, uploadForm("", buildTemplateCsv()))).fatal).toContain("choose a subject");
    expect((await uploadQuestionsAction({}, uploadForm(99999, buildTemplateCsv()))).fatal).toContain("choose a subject");
  });

  it("a subject mismatch rejects the WHOLE file with the row number and saves nothing", async () => {
    const before = await count("questions");
    const csv = [
      HEADER,
      ",Motion,AS,short,A fine new question?,1,,,yes", // row 2: fine
      "Chemistry,Motion,AS,short,Wrong subject row?,1,,,yes", // row 3: not the chosen subject
    ].join("\n");
    const result = await uploadQuestionsAction({}, uploadForm(physicsId, csv));
    expect(result.summary).toBeUndefined();
    expect(result.errors).toEqual([{ row: 3, message: expect.stringContaining("does not match the subject chosen") }]);
    expect(await count("questions")).toBe(before); // the fine row 2 was NOT imported either
    expect(await rows("SELECT 1 FROM questions WHERE text = 'A fine new question?'")).toHaveLength(0);
  });

  it("a good file imports, and uploading it again updates instead of duplicating", async () => {
    const csv = `${HEADER}\n,Waves,AS,short,Unit of frequency?,1,,,hertz\nPhysics,Waves,A2,short,Unit of wavelength?,1,,,metre`;
    const first = await uploadQuestionsAction({}, uploadForm(physicsId, csv));
    expect(first.summary).toMatchObject({ rows: 2, created: 2, updated: 0, newTopics: 1, subject: "Physics" });
    const second = await uploadQuestionsAction({}, uploadForm(physicsId, csv));
    expect(second.summary).toMatchObject({ created: 0, updated: 2 });
    expect(await rows("SELECT 1 FROM questions WHERE text = 'Unit of frequency?'")).toHaveLength(1);
  });

  it("the add-one-question action also needs a real subject", async () => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ topic: "Motion", level: "AS", type: "short", question: "Q?", max_marks: "1", correct_answer: "a" })) form.set(k, v);
    expect((await createQuestionAction({}, form)).error).toContain("choose a subject");
    form.set("subject_id", String(physicsId));
    await expect(createQuestionAction({}, form)).rejects.toThrow("REDIRECT:/admin/questions"); // success = redirect
  });
});

describe("add / edit / list", () => {
  it("createQuestion makes the topic inside the chosen subject and refuses a duplicate", async () => {
    const q: ParsedQuestion = { ...template()[3], topic: "Fresh topic", text: "Fresh question?" };
    expect(await createQuestion(chemistryId, q, (await testAdmin()).id)).toBeNull();
    expect((await rows("SELECT subject_id FROM topics WHERE name = 'Fresh topic'"))[0].subject_id).toBe(chemistryId);
    expect(await createQuestion(chemistryId, { ...q, text: "  FRESH question?  " }, (await testAdmin()).id)).toContain("already exists");
  });

  it("getQuestionForEdit returns the scheme and the subject id in the form's own format", async () => {
    const [mcq] = await rows("SELECT id FROM questions WHERE type = 'mcq' LIMIT 1");
    expect(await getQuestionForEdit(mcq.id as number)).toMatchObject({
      subject_id: String(physicsId),
      type: "mcq",
      options: "Speed\nDistance\nVelocity\nMass",
      correct_answer: "Velocity",
      marking_scheme: "",
    });
    expect(await getQuestionForEdit(999999)).toBeNull();
  });

  it("updateQuestion edits in place, can move subject/topic, and refuses to collide", async () => {
    const [target] = await rows("SELECT id FROM questions WHERE text = 'Fresh question?'");
    const id = target.id as number;
    const edited: ParsedQuestion = { ...template()[3], topic: "Another topic", text: "Fresh question? (edited)", maxMarks: 3 };
    expect(await updateQuestion(id, physicsId, edited, await testAdmin())).toBeNull(); // moved Chemistry -> Physics
    const moved = await rows("SELECT t.subject_id, t.name, q.max_marks FROM questions q JOIN topics t ON t.id = q.topic_id WHERE q.id = $1", [id]);
    expect(moved).toEqual([{ subject_id: physicsId, name: "Another topic", max_marks: 3 }]);

    // Collides with an existing Physics/Forces/AS question with identical wording.
    const collide: ParsedQuestion = { ...template()[3] };
    expect(await updateQuestion(id, physicsId, collide, await testAdmin())).toContain("already exists");
    expect(await updateQuestion(999999, physicsId, edited, await testAdmin())).toContain("no longer exists");
  });

  it("listQuestions filters by subject, topic, level and type, and searches safely", async () => {
    const all = await listQuestions({ page: 1 });
    const physics = await listQuestions({ subjectId: physicsId, page: 1 });
    const chemistry = await listQuestions({ subjectId: chemistryId, page: 1 });
    expect(physics.total + chemistry.total).toBe(all.total);
    expect(physics.rows.every((r) => r.subject === "Physics")).toBe(true);

    const mcqs = await listQuestions({ type: "mcq", page: 1 });
    expect(mcqs.rows.length).toBeGreaterThan(0);
    expect(mcqs.rows.every((r) => r.type === "mcq")).toBe(true);

    const [topic] = await rows("SELECT id FROM topics WHERE name = 'Forces' AND subject_id = $1", [physicsId]);
    const forces = await listQuestions({ topicId: topic.id as number, level: "AS", page: 1 });
    expect(forces.rows.every((r) => r.topic === "Forces" && r.level === "AS")).toBe(true);

    expect((await listQuestions({ search: "SI UNIT", page: 1 })).total).toBeGreaterThanOrEqual(1);
    expect((await listQuestions({ search: "%", page: 1 })).total).toBe(0); // a literal %, not "match everything"
  });
});
