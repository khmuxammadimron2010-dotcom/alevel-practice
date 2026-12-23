// Text versions of picture questions (migration 025, lib/admin/text-pack.ts, lib/admin/text-versions.ts, lib/question-text.ts).
// Runs on the in-memory Postgres (tests/helpers/pglite.ts); the real database is never touched.
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" | "teacher" | "admin" } }));
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => ({
  getActiveUser: async () => auth.user,
  requireAdmin: async () => {
    if (auth.user?.role !== "admin") throw new Error("REDIRECT:/admin");
    return auth.user;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { memoryDb } from "./helpers/pglite";
import { testAdmin } from "./helpers/test-admin";
import { POST } from "@/app/admin/questions/text-versions/upload/route";
import { QuestionText } from "@/components/QuestionText";
import { countRetired, findReplaceable, restoreRetired, setQuestionRetired } from "@/lib/admin/question-retire";
import { createSubject } from "@/lib/admin/subjects";
import { buildTextVersion, examKey, parseTextPack, type TextPack } from "@/lib/admin/text-pack";
import { questionText } from "@/lib/admin/topical-pack";
import { findQuestionParts } from "@/lib/question-parts";
import { splitTables } from "@/lib/question-text";
import { getTestForUser, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";

const SRC1 = "May/June 2021 · Paper 11 · Question 1";
const SRC2 = "Oct/Nov 2022 · Paper 12 · Question 2";
const picture = (src: string, parts: { l: string; m: number }[]) => ({ text: questionText(src, parts), maxMarks: parts.reduce((s, p) => s + p.m, 0) });

let packJson: { format: string; questions: { paper: string; number: number; blocks: Record<string, unknown>[] }[]; pictures: Record<string, string> };
let pack: TextPack;

beforeAll(async () => {
  const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: "#888888" } }).png().toBuffer();
  packJson = {
    format: "text-pack-1",
    questions: [
      { paper: "2021-MJ-11", number: 1, blocks: [
        { t: "text", text: "Anya scans an image." },
        { t: "picture", file: "one.png", for: ["(a)"] },
        { t: "text", label: "(a)", text: "It is a bitmap." },
        { t: "part", label: "(a)(i)", marks: 2, text: "Describe the terms.\n| Term | Meaning |\n|---|---|\n| Pixel | |", scheme: ["(a)(i) SECRET-PIXEL"] },
        { t: "part", label: "(a)(ii)", marks: 1, text: "Name one more term.", scheme: ["(a)(ii) SECRET-TERM"] },
        { t: "text", text: "The colour is FC.", for: ["(b)"] },
        { t: "text", text: "Use this value.", for: ["(b)", "(c)"] },
        { t: "picture", file: "two.png", for: ["(b)"] },
        { t: "part", label: "(b)", marks: 3, text: "Convert it.", scheme: ["(b) SECRET-252"] },
        { t: "part", label: "(c)", marks: 1, text: "Why?", scheme: ["(c) SECRET-WHY"] },
      ] },
      { paper: "2022-ON-12", number: 2, blocks: [{ t: "part", label: "", marks: 4, text: "Explain RAM.", scheme: ["SECRET-RAM"] }] },
    ],
    pictures: { "one.png": (await png(300, 100)).toString("base64"), "two.png": (await png(200, 50)).toString("base64") },
  };
  pack = parseTextPack(JSON.stringify(packJson)).pack!;
});

describe("the text pack (pure)", () => {
  it("reads where a picture question comes from", () => {
    expect(examKey(`${SRC1}\nAnswer`)).toBe("2021-MJ-11 Q1");
    expect(examKey(SRC2)).toBe("2022-ON-12 Q2");
    expect(examKey("Oct/Nov 2025 P13 Q10")).toBe("2025-ON-13 Q10");
    for (const other of ["What is a bit?", "Question 3", "2021 · Paper 11 · Question 1", ""]) expect(examKey(other), other).toBeNull();
  });

  it("takes only the asked parts, with only their context and diagrams; the test page finds exactly those parts", () => {
    const a = buildTextVersion(picture(SRC1, [{ l: "(a)(i)", m: 2 }, { l: "(a)(ii)", m: 1 }]), pack);
    expect(a).toEqual({
      ok: true,
      text: `${SRC1}\nAnya scans an image.\n(a) It is a bitmap.\n(a)(i) Describe the terms.\n| Term | Meaning |\n|---|---|\n| Pixel | |\n[2]\n(a)(ii) Name one more term. [1]`,
      points: ["(a)(i) SECRET-PIXEL", "(a)(ii) SECRET-TERM"],
      pictures: ["one.png"],
    });
    if (a.ok) expect(findQuestionParts(a.text, 3)?.parts.map((p) => [p.label, p.marks])).toEqual([["(a)(i)", 2], ["(a)(ii)", 1]]);
    // "(a) [3]" on the site covers (a)(i) and (a)(ii)
    expect(buildTextVersion(picture(SRC1, [{ l: "(a)", m: 3 }]), pack)).toMatchObject({ ok: true });
    // Context of two parts stands above both; context of one part stands inside it.
    const bc = buildTextVersion(picture(SRC1, [{ l: "(b)", m: 3 }, { l: "(c)", m: 1 }]), pack);
    expect(bc).toMatchObject({ ok: true, text: `${SRC1}\nAnya scans an image.\nThe colour is FC.\nUse this value.\nThe picture is for (b).\n(b) Convert it. [3]\n(c) Why? [1]`, pictures: ["two.png"] });
    expect(buildTextVersion(picture(SRC2, [{ l: "—", m: 4 }]), pack)).toMatchObject({ ok: true, text: `${SRC2}\nExplain RAM. [4]` });
  });

  it("leaves a question alone when anything does not fit", () => {
    const reason = (p: { text: string; maxMarks: number }) => {
      const r = buildTextVersion(p, pack);
      return r.ok ? "ok" : r.reason;
    };
    expect(reason(picture(SRC1, [{ l: "(b)", m: 2 }]))).toMatch(/marks of \(b\)/);
    expect(reason(picture(SRC1, [{ l: "(d)", m: 2 }]))).toMatch(/marks of \(d\)/);
    expect(reason(picture("May/June 2021 · Paper 11 · Question 9", [{ l: "(a)", m: 2 }]))).toMatch(/not in the file/);
    expect(reason({ text: `${SRC1}\nLook at the picture`, maxMarks: 2 })).toMatch(/could not be read/);
    expect(reason({ text: "A nice question\nAnswer the question [2]", maxMarks: 2 })).toMatch(/does not name/);
  });

  it("refuses a bad file and says what is wrong", () => {
    for (const bad of ["", "[]", "null", "<html>", '{"format":"other"}']) expect(parseTextPack(bad).fatal, bad).toBeTruthy();
    const broken = (change: (p: typeof packJson) => void) => {
      const copy = structuredClone(packJson);
      change(copy);
      const r = parseTextPack(JSON.stringify(copy));
      expect(r.pack).toBeUndefined();
      return r.errors.join("\n");
    };
    expect(broken((p) => { p.pictures["one.png"] = Buffer.from("<svg/>").toString("base64"); })).toMatch(/not a PNG/);
    expect(broken((p) => { p.questions[0].blocks[1].file = "gone.png"; })).toMatch(/gone.png is missing/);
    expect(broken((p) => { p.questions[0].blocks[3].scheme = []; })).toMatch(/marking scheme is missing/);
    expect(broken((p) => { p.questions[0].blocks[3].text = "x\n(b) y"; })).toMatch(/starts with a label/);
    expect(broken((p) => { p.questions[0].blocks[3].marks = "2"; })).toMatch(/wrong marks/);
    expect(broken((p) => { p.questions.push(p.questions[0]); })).toMatch(/twice/);
  });
});

describe("tables in question text", () => {
  it("finds tables, fills short rows and leaves other text alone", () => {
    expect(splitTables("a | b\n| one line |\nend")).toEqual([{ kind: "text", text: "a | b\n| one line |\nend" }]);
    expect(splitTables("Look:\n| A | B |\n|---|---|\n| 1 |\nEnd.")).toEqual([
      { kind: "text", text: "Look:" },
      { kind: "table", head: ["A", "B"], rows: [["1", ""]] },
      { kind: "text", text: "End." },
    ]);
    expect(splitTables("| 1 | 2 |\n| 3 | 4 |")).toEqual([{ kind: "table", head: null, rows: [["1", "2"], ["3", "4"]] }]);
  });

  it("draws a real table, never HTML from the text; text without a table is the paragraph it always was", () => {
    const html = renderToStaticMarkup(QuestionText({ text: "| <b>A</b> | B |\n|---|---|\n| <address> | 1 |" }));
    expect(html).toContain('<th scope="col">&lt;b&gt;A&lt;/b&gt;</th>');
    expect(html).toContain("<td>&lt;address&gt;</td><td>1</td>");
    expect(renderToStaticMarkup(QuestionText({ text: "Hi\nthere" }))).toBe('<p class="q-text">Hi\nthere</p>');
  });
});

describe("replacing picture questions (database)", () => {
  let db: Awaited<ReturnType<typeof memoryDb>>;
  let subjectId: number;
  let adminId: number;
  let student: number;
  const id: Record<string, number> = {};
  const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
  const inUse = async () => (await rows("SELECT id FROM questions WHERE retired_at IS NULL ORDER BY id")).map((r) => r.id as number);
  const twinOf = async (key: string) => (await rows("SELECT * FROM questions WHERE text_version_of = $1", [id[key]]))[0];

  async function send(fields: Record<string, string>, body: unknown = packJson) {
    const form = new FormData();
    form.set("subject_id", String(subjectId));
    form.set("file", new File([typeof body === "string" ? body : JSON.stringify(body)], "pack.json"));
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    const response = await POST(new Request("http://localhost:3000/x", { method: "POST", body: form }));
    return response.json();
  }

  beforeAll(async () => {
    db = await memoryDb();
    adminId = (await testAdmin()).id;
    auth.user = { id: adminId, role: "admin" };
    await createSubject("Computer Science");
    subjectId = (await rows("SELECT id FROM subjects"))[0].id as number;
    const topic = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, '1.2 Multimedia') RETURNING id", [subjectId]))[0].id;
    const cls = (await rows("INSERT INTO classes (name) VALUES ('12A') RETURNING id"))[0].id;
    student = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('s@x.test', 'Sam', 'x', 'student', $1) RETURNING id", [cls]))[0].id as number;
    const add = async (key: string, q: { text: string; maxMarks: number }) => {
      id[key] = (await rows("INSERT INTO questions (topic_id, level, type, text, max_marks, owner_id, difficulty) VALUES ($1, 'AS', 'long', $2, $3, $4, 2) RETURNING id", [topic, q.text, q.maxMarks, adminId]))[0].id as number;
      await rows("INSERT INTO question_images (question_id, data, version) VALUES ($1, $2, 'old')", [id[key], Buffer.from("whole-question")]);
      await rows("INSERT INTO mark_schemes (question_id, image, image_type) VALUES ($1, $2, 'image/png')", [id[key], Buffer.from("scheme-picture")]);
      await rows("UPDATE questions SET image_url = '/api/question-images/' || id || '?v=old' WHERE id = $1", [id[key]]);
    };
    await add("a", picture(SRC1, [{ l: "(a)(i)", m: 2 }, { l: "(a)(ii)", m: 1 }]));
    await add("ram", picture(SRC2, [{ l: "—", m: 4 }]));
    await add("notInPack", picture("May/June 2023 · Paper 11 · Question 5", [{ l: "(a)", m: 2 }]));
  });

  it("only the Hakimov may use it, and a POST from another site is refused", async () => {
    for (const user of [null, { id: student, role: "student" as const }, { id: 5, role: "teacher" as const }]) {
      auth.user = user;
      await expect(send({ step: "apply", expected: "2" })).rejects.toThrow("REDIRECT");
    }
    auth.user = { id: adminId, role: "admin" };
    const evil = await POST(new Request("http://localhost:3000/x", { method: "POST", headers: { origin: "https://evil.example", host: "localhost:3000" }, body: "x" }));
    expect(evil.status).toBe(403);
    expect(await inUse()).toEqual([id.a, id.ram, id.notInPack]);
  });

  it("Check changes nothing; a wrong number, subject or file changes nothing", async () => {
    const { plan } = await send({ step: "check" });
    expect(plan).toMatchObject({ convertible: 2, withPicture: 1, subject: "Computer Science" });
    expect(plan.left).toEqual([{ topic: "1.2 Multimedia", source: "May/June 2023 · Paper 11 · Question 5", reason: "this exam question is not in the file" }]);
    expect((await send({ step: "apply", expected: "3" })).fatal).toMatch(/would now be 2/);
    expect((await send({ step: "apply", expected: "1 OR 1" })).fatal).toBeTruthy();
    expect((await send({ step: "apply", expected: "2", subject_id: "1e3" })).fatal).toMatch(/choose a subject/);
    expect((await send({ step: "apply", expected: "2" }, "junk")).fatal).toMatch(/not a text pack/);
    expect(await inUse()).toEqual([id.a, id.ram, id.notInPack]);
  });

  let attempt: number;
  it("makes the text versions, retires the picture questions, and a student gets text with only the diagram", async () => {
    expect(await send({ step: "apply", expected: "2" })).toEqual({ done: 2 });
    const a = await twinOf("a");
    const ram = await twinOf("ram");
    expect(await inUse()).toEqual([id.notInPack, a.id, ram.id].sort((x, y) => Number(x) - Number(y)));
    expect(a).toMatchObject({ level: "AS", type: "long", max_marks: 3, owner_id: adminId, difficulty: 2 });
    expect(a.text).toContain("(a)(i) Describe the terms.");
    expect(ram.image_url).toBeNull();
    // the diagram is a real, new PNG; the scheme has the text points and the official picture
    const image = (await rows("SELECT data, version FROM question_images WHERE question_id = $1", [a.id]))[0];
    expect(await sharp(Buffer.from(image.data as Uint8Array)).metadata()).toMatchObject({ format: "png", width: 300, height: 100 });
    expect(a.image_url).toBe(`/api/question-images/${a.id}?v=${image.version}`);
    const scheme = (await rows("SELECT points, image FROM mark_schemes WHERE question_id = $1", [a.id]))[0];
    expect(scheme.points).toEqual(["(a)(i) SECRET-PIXEL", "(a)(ii) SECRET-TERM"]);
    expect(Buffer.from(scheme.image as Uint8Array).toString()).toBe("scheme-picture");

    const topicId = a.topic_id as number;
    const started = await startOrResumeAttempt(student, topicId, "AS");
    attempt = (started as { attemptId: number }).attemptId;
    const test = await getTestForUser(attempt, student);
    expect(test!.questions.map((q) => q.id).sort()).toEqual([id.notInPack, a.id, ram.id].sort());
    expect(JSON.stringify(test)).not.toMatch(/SECRET|text_version|scheme/i);
    await saveAnswer(student, attempt, a.id as number, "my answer", 1);
  });

  it("a text version with a diagram is not a picture question any more, and a second Check finds nothing to do", async () => {
    expect(await findReplaceable(subjectId)).toMatchObject({ replaceable: 0, unmatched: 1 });
    expect((await send({ step: "check" })).plan).toMatchObject({ convertible: 0 });
  });

  it("restoring swaps back (never both in use); uploading again reuses the same text question, and nothing was deleted", async () => {
    const a = await twinOf("a");
    const ram = await twinOf("ram");
    expect(await countRetired(subjectId)).toBe(2);
    expect(await setQuestionRetired(adminId, id.a, false)).toBe(true); // one picture question back
    expect((await twinOf("a")).retired_at).not.toBeNull();
    expect(await setQuestionRetired(adminId, a.id as number, false)).toBe(true); // the text version back
    expect((await rows("SELECT retired_at FROM questions WHERE id = $1", [id.a]))[0].retired_at).not.toBeNull();

    expect(await restoreRetired(adminId, subjectId)).toBe(2);
    expect(await inUse()).toEqual([id.a, id.ram, id.notInPack]);
    expect(await countRetired(subjectId)).toBe(0); // the retired text versions are not offered

    const better = structuredClone(packJson);
    better.questions[1].blocks[0].text = "Explain what RAM is.";
    expect(await send({ step: "apply", expected: "2" }, better)).toEqual({ done: 2 });
    expect(await twinOf("ram")).toMatchObject({ id: ram.id, text: `${SRC2}\nExplain what RAM is. [4]`, retired_at: null });
    expect((await rows("SELECT count(*)::int AS n FROM questions"))[0].n).toBe(5);
    expect((await rows("SELECT answer_text FROM answers WHERE question_id = $1", [a.id]))[0].answer_text).toBe("my answer");
  });
});
