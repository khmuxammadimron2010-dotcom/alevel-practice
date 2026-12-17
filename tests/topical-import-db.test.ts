// Importing a topical pack (picture questions + picture mark schemes), tested against an in-memory
// Postgres (tests/helpers/pglite.ts). The real Neon database is never touched.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" | "admin" } }));

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => auth.user,
  getActiveUser: async () => auth.user,
  requireStudent: async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "student") throw new Error("REDIRECT:/admin");
    return auth.user;
  },
  requireAdmin: async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "admin") throw new Error("REDIRECT:/dashboard");
    return auth.user;
  },
  // requireStaff = the Hakimov or an approved teacher; this file only plays the Hakimov and a student.
  requireStaff: async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "admin") throw new Error("REDIRECT:/dashboard");
    return { ...auth.user };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { memoryDb } from "./helpers/pglite";
import { GET as questionImageRoute } from "@/app/api/question-images/[id]/route";
import { GET as schemeImageRoute } from "@/app/admin/questions/[id]/scheme-image/route";
import { updateQuestionAction } from "@/app/actions/questions";
import { importTopicalPackAction } from "@/app/actions/topical";
import { finishAttemptAction } from "@/app/actions/attempts";
import { createQuestion } from "@/lib/admin/questions";
import { createSubject } from "@/lib/admin/subjects";
import { importTopicalPack } from "@/lib/admin/topical-import";
import { parseTopicalPack } from "@/lib/admin/topical-pack";
import { getResultsForUser, getTestForUser, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";

// --- test data: tiny fake PNGs (signature + filler), each recognisable by its filler byte --------------
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const fakePng = (filler: number) => Buffer.concat([SIG, Buffer.alloc(300, filler)]);
const b64 = (buf: Buffer) => buf.toString("base64");

const q = (id: string, src: string, parts: { l: string; m: number }[], questionFiller: number, schemeFiller: number) => ({
  id, n: 1, src, code: "x", oq: 1, parts, q: [b64(fakePng(questionFiller)), 840, 600], ms: [b64(fakePng(schemeFiller)), 840, 400],
});
const pack = (subs: { code: string; name: string; qs: unknown[] }[]) =>
  `<html><script id="data" type="application/json">${JSON.stringify({ chapters: [{ n: "1", name: "Chapter", subs }] })}</script></html>`;

const Q1 = (qf = 11) => q("1.1-A", "May/June 2021 · Paper 11 · Question 1", [{ l: "(c)(i)", m: 1 }, { l: "(c)(ii)", m: 3 }], qf, 91);
const Q2 = q("1.1-B", "Oct/Nov 2021 · Paper 12 · Question 2", [{ l: "(a)", m: 2 }], 12, 92);
const Q3 = q("1.2-C", "May/June 2022 · Paper 13 · Question 3", [{ l: "(b)", m: 4 }], 13, 93);
const PACK = (qf = 11) =>
  pack([
    { code: "1.1", name: "Data representation", qs: [Q1(qf), Q2] },
    { code: "1.2", name: "Multimedia", qs: [Q3] },
  ]);
const items = (html: string) => {
  const parsed = parseTopicalPack(html);
  expect(parsed.errors).toEqual([]);
  return parsed.questions;
};

let db: Awaited<ReturnType<typeof memoryDb>>;
let subjectId: number;
let classId: number;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const count = async (table: string) => ((await rows(`SELECT count(*)::int AS n FROM ${table}`))[0].n as number);
const idOf = async (srcStart: string) => (await rows("SELECT id FROM questions WHERE text LIKE $1", [`${srcStart}%`]))[0].id as number;
const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const bytes = (value: unknown) => Buffer.from(value as Uint8Array);

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  await createSubject("Computer Science");
  subjectId = (await rows("SELECT id FROM subjects WHERE name = 'Computer Science'"))[0].id as number;
});

describe("importing a pack", () => {
  it("creates long questions with their pictures, and the scheme picture as the scheme", async () => {
    const summary = await importTopicalPack(subjectId, "AS", items(PACK()), (await testAdmin()).id);
    expect(summary).toMatchObject({ created: 3, updated: 0, newTopics: 2 });
    expect(summary.perTopic).toEqual([
      { topic: "1.1 Data representation", count: 2 },
      { topic: "1.2 Multimedia", count: 1 },
    ]);

    const qs = await rows("SELECT type, level, max_marks, text, image_url FROM questions ORDER BY id");
    expect(qs.map((r) => [r.type, r.level, r.max_marks])).toEqual([["long", "AS", 4], ["long", "AS", 2], ["long", "AS", 4]]);
    expect(qs[0].text).toBe("May/June 2021 · Paper 11 · Question 1\nAnswer each part and start each answer with its label: (c)(i) [1], (c)(ii) [3]");
    for (const r of qs) expect(r.image_url).toMatch(/^\/api\/question-images\/\d+\?v=[0-9a-f]{12}$/);

    const id1 = await idOf("May/June 2021");
    const image = (await rows("SELECT data, content_type FROM question_images WHERE question_id = $1", [id1]))[0];
    expect(bytes(image.data).equals(fakePng(11))).toBe(true);
    const scheme = (await rows("SELECT image, image_type, points, correct_option, accepted_answers FROM mark_schemes WHERE question_id = $1", [id1]))[0];
    expect(bytes(scheme.image).equals(fakePng(91))).toBe(true);
    expect(scheme).toMatchObject({ image_type: "image/png", points: null, correct_option: null, accepted_answers: null });
  });

  it("topics are created inside the chosen subject, named with the syllabus number", async () => {
    expect(await rows("SELECT name, subject_id FROM topics ORDER BY name")).toEqual([
      { name: "1.1 Data representation", subject_id: subjectId },
      { name: "1.2 Multimedia", subject_id: subjectId },
    ]);
  });

  it("importing the same pack again UPDATES (same ids, no duplicates); a changed picture gets a new address", async () => {
    const ids = (await rows("SELECT id FROM questions ORDER BY id")).map((r) => r.id);
    const before = (await rows("SELECT image_url FROM questions WHERE id = $1", [ids[0]]))[0].image_url as string;

    expect(await importTopicalPack(subjectId, "AS", items(PACK()), (await testAdmin()).id)).toMatchObject({ created: 0, updated: 3, newTopics: 0 });
    expect((await rows("SELECT id FROM questions ORDER BY id")).map((r) => r.id)).toEqual(ids);
    expect(((await rows("SELECT image_url FROM questions WHERE id = $1", [ids[0]]))[0].image_url)).toBe(before); // unchanged picture = same address

    await importTopicalPack(subjectId, "AS", items(PACK(55)), (await testAdmin()).id); // question 1 now has a different picture
    const after = (await rows("SELECT image_url FROM questions WHERE id = $1", [ids[0]]))[0].image_url as string;
    expect(after).not.toBe(before); // a new ?v=... so browsers do not keep showing the old picture
    expect(bytes((await rows("SELECT data FROM question_images WHERE question_id = $1", [ids[0]]))[0].data).equals(fakePng(55))).toBe(true);
    expect(await count("questions")).toBe(3);
    expect(await count("question_images")).toBe(3);
    await importTopicalPack(subjectId, "AS", items(PACK()), (await testAdmin()).id); // back to normal for the next tests
  });

  it("a re-import does not wipe scheme text the teacher added by hand", async () => {
    const id = await idOf("Oct/Nov 2021");
    await db.run("UPDATE mark_schemes SET points = $2::jsonb WHERE question_id = $1", [id, JSON.stringify(["a hand-written point"])]);
    await importTopicalPack(subjectId, "AS", items(PACK()), (await testAdmin()).id);
    const scheme = (await rows("SELECT points, image FROM mark_schemes WHERE question_id = $1", [id]))[0];
    expect(scheme.points).toEqual(["a hand-written point"]);
    expect(bytes(scheme.image).equals(fakePng(92))).toBe(true);
    await db.run("UPDATE mark_schemes SET points = NULL WHERE question_id = $1", [id]);
  });

  it("is all-or-nothing: one bad question rolls back everything, including new topics", async () => {
    const before = { questions: await count("questions"), topics: await count("topics"), images: await count("question_images") };
    const good = items(pack([{ code: "9.9", name: "Brand new topic", qs: [q("9.9-A", "Brand new source", [{ l: "(a)", m: 1 }], 21, 22)] }]));
    await expect(importTopicalPack(subjectId, "XX" as "AS", good, (await testAdmin()).id)).rejects.toThrow(); // the database refuses level XX
    expect({ questions: await count("questions"), topics: await count("topics"), images: await count("question_images") }).toEqual(before);
  });
});

describe("the import action (what the admin's browser calls)", () => {
  const form = (subject: number | string, file: string, level = "AS") => {
    const f = new FormData();
    f.set("subject_id", String(subject));
    f.set("level", level);
    f.set("file", new File([file], "pack.html", { type: "text/html" }));
    return f;
  };

  it("only an admin can use it", async () => {
    auth.user = { id: 5, role: "student" };
    await expect(importTopicalPackAction({}, form(subjectId, PACK()))).rejects.toThrow("REDIRECT:/dashboard");
    auth.user = null;
    await expect(importTopicalPackAction({}, form(subjectId, PACK()))).rejects.toThrow("REDIRECT:/login");
  });

  it("checks the choices and the file, and reports problems without saving anything", async () => {
    auth.user = { id: 1, role: "admin" };
    const before = await count("questions");
    expect((await importTopicalPackAction({}, form("", PACK()))).fatal).toContain("choose a subject");
    expect((await importTopicalPackAction({}, form(999999, PACK()))).fatal).toContain("choose a subject");
    expect((await importTopicalPackAction({}, form(subjectId, PACK(), "GCSE"))).fatal).toContain("AS or A2");
    expect((await importTopicalPackAction({}, form(subjectId, "<html>nothing</html>"))).fatal).toContain("not a topical pack");

    const broken = pack([{ code: "1.1", name: "Data representation", qs: [{ ...Q2, parts: [] }, Q3] }]);
    const result = await importTopicalPackAction({}, form(subjectId, broken));
    expect(result.errors?.[0]).toContain("its parts need a label");
    expect(result.summary).toBeUndefined();
    expect(await count("questions")).toBe(before);
  });

  it("imports a good file and reports what happened", async () => {
    auth.user = { id: 1, role: "admin" };
    const result = await importTopicalPackAction({}, form(subjectId, PACK()));
    expect(result.summary).toMatchObject({ total: 3, created: 0, updated: 3, subject: "Computer Science", level: "AS" });
  });
});

describe("pictures: who can see what", () => {
  it("the QUESTION picture needs a login (student or teacher) and is cached by version", async () => {
    const id = await idOf("May/June 2021");
    auth.user = null;
    expect((await questionImageRoute(new Request("http://x"), ctx(id))).status).toBe(401);

    auth.user = { id: 5, role: "student" };
    const res = await questionImageRoute(new Request("http://x"), ctx(id));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(Buffer.from(await res.arrayBuffer()).equals(fakePng(11))).toBe(true);

    expect((await questionImageRoute(new Request("http://x"), ctx(999999))).status).toBe(404);
    expect((await questionImageRoute(new Request("http://x"), { params: Promise.resolve({ id: "abc" }) })).status).toBe(404);
  });

  it("the MARK SCHEME picture is for the teacher only", async () => {
    const id = await idOf("May/June 2021");
    auth.user = { id: 5, role: "student" };
    await expect(schemeImageRoute(new Request("http://x"), ctx(id))).rejects.toThrow("REDIRECT:/dashboard");
    auth.user = null;
    await expect(schemeImageRoute(new Request("http://x"), ctx(id))).rejects.toThrow("REDIRECT:/login");

    auth.user = { id: 1, role: "admin" };
    const res = await schemeImageRoute(new Request("http://x"), ctx(id));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(fakePng(91))).toBe(true); // the SCHEME, not the question
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});

describe("a student working on picture questions", () => {
  it("sees the question picture address and text, but never the scheme; written answers are queued", async () => {
    const studentId = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('amira@example.com', 'Amira', 'x', 'student', $1) RETURNING id", [classId]))[0].id as number;
    const topicId = (await rows("SELECT id FROM topics WHERE name = '1.1 Data representation'"))[0].id as number;
    const started = await startOrResumeAttempt(studentId, topicId, "AS");
    if (!started.ok) throw new Error("no attempt");

    const test = await getTestForUser(started.attemptId, studentId);
    expect(test?.questions).toHaveLength(2);
    for (const question of test?.questions ?? []) {
      expect(Object.keys(question).sort()).toEqual(["answer", "blankCount", "id", "imageUrl", "items", "maxMarks", "options", "sent", "text", "type"]);
      expect(question.type).toBe("long");
      expect(question.imageUrl).toMatch(/^\/api\/question-images\/\d+\?v=/);
    }

    // Answer the first question, leave the second blank, finish.
    const first = test!.questions.find((x) => x.text.startsWith("May/June 2021"))!;
    expect(await saveAnswer(studentId, started.attemptId, first.id, "(c)(i) 252\n(c)(ii) 0011 0010")).toBe("saved");
    auth.user = { id: studentId, role: "student" };
    expect(await finishAttemptAction(started.attemptId)).toEqual({ ok: true, path: `/test/${started.attemptId}/results` });

    const results = await getResultsForUser(started.attemptId, studentId);
    expect(results?.attempt.status).toBe("queued"); // a written answer waits for the AI marker (phase 4)
    const marks = Object.fromEntries((results?.rows ?? []).map((r) => [r.text.slice(0, 12), r.mark]));
    expect(marks).toEqual({ "May/June 202": null, "Oct/Nov 2021": 0 }); // the blank answer is 0 at once

    // Nothing the student received contains the scheme picture (as bytes or as text) or any scheme field.
    const everything = JSON.stringify([test, results]);
    expect(everything).not.toContain(b64(fakePng(91)).slice(0, 40));
    expect(everything).not.toContain(b64(fakePng(92)).slice(0, 40));
    expect(everything).not.toMatch(/"image"|image_type|schemeImage/);
  });
});

describe("editing an imported question", () => {
  const editForm = (id: number, extra: Record<string, string> = {}) => {
    const f = new FormData();
    const fields: Record<string, string> = {
      id: String(id), subject_id: String(subjectId), topic: "1.1 Data representation", level: "AS", type: "long",
      question: "Edited wording\nAnswer each part", max_marks: "4", marking_scheme: "", options: "", correct_answer: "", image_url: "",
      ...extra,
    };
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };

  it("a picture question can be saved with an EMPTY text scheme (the picture is the scheme) and keeps its pictures", async () => {
    const id = await idOf("May/June 2021");
    const url = (await rows("SELECT image_url FROM questions WHERE id = $1", [id]))[0].image_url as string;
    auth.user = { id: 1, role: "admin" };
    await expect(updateQuestionAction({}, editForm(id, { image_url: url, max_marks: "5" }))).rejects.toThrow("REDIRECT:/admin/questions");

    expect((await rows("SELECT max_marks, text FROM questions WHERE id = $1", [id]))[0]).toMatchObject({ max_marks: 5, text: "Edited wording\nAnswer each part" });
    const scheme = (await rows("SELECT image, points FROM mark_schemes WHERE question_id = $1", [id]))[0];
    expect(bytes(scheme.image).equals(fakePng(91))).toBe(true); // still there
    expect(scheme.points).toBeNull();
    expect(await count("question_images")).toBe(3);
  });

  it("a normal text question still needs its scheme points", async () => {
    expect(await createQuestion(subjectId, { topic: "Typed", level: "AS", type: "long", text: "A typed question", maxMarks: 2, imageUrl: null, options: null, points: ["one point"], correctOption: null, acceptedAnswers: null, items: null, blankCount: null, blanks: null, pairs: null }, (await testAdmin()).id)).toBeNull();
    const id = await idOf("A typed question");
    auth.user = { id: 1, role: "admin" };
    const result = await updateQuestionAction({}, editForm(id, { topic: "Typed", question: "A typed question", marking_scheme: "" }));
    expect(result.error).toContain("marking_scheme is empty");
  });
});
