// "What is still a photo" (lib/admin/photo-questions.ts, /admin/questions/photos). In-memory Postgres only.
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ role: "admin" }));
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => {
    if (auth.role !== "admin") throw new Error("REDIRECT:/admin");
    return { id: 1, role: "admin" };
  },
}));

import { memoryDb } from "./helpers/pglite";
import PhotoQuestionsPage from "@/app/admin/questions/photos/page";
import { countPhotoQuestions, listPhotoQuestions } from "@/lib/admin/photo-questions";
import { createSubject } from "@/lib/admin/subjects";
import { questionText } from "@/lib/admin/topical-pack";

let bio = 0;
let maths = 0;
const show = async (params: { subject?: string; page?: string }) => renderToStaticMarkup(await PhotoQuestionsPage({ searchParams: Promise.resolve(params) }));

beforeAll(async () => {
  const { run } = await memoryDb();
  for (const name of ["Biology", "Maths"]) await createSubject(name);
  const subjects = (await run("SELECT id, name FROM subjects")).rows as { id: number; name: string }[];
  bio = subjects.find((s) => s.name === "Biology")!.id;
  maths = subjects.find((s) => s.name === "Maths")!.id;
  const topic = async (subject: number, name: string) =>
    (await run("INSERT INTO topics (subject_id, name) VALUES ($1, $2) RETURNING id", [subject, name])).rows[0].id as number;
  const enzymes = await topic(bio, "Enzymes");
  const algebra = await topic(maths, "Algebra");
  const add = async (topicId: number, type: string, text: string, image: boolean, extra: { retired?: boolean; twinOf?: number } = {}) =>
    (await run(
      `INSERT INTO questions (topic_id, level, type, text, options, max_marks, image_url, retired_at, text_version_of)
       VALUES ($1, 'AS', $2, $3, $4::jsonb, $5, $6, CASE WHEN $7 THEN now() END, $8) RETURNING id`,
      [topicId, type, text, type === "long" ? null : '["A","B","C","D"]', type === "long" ? 3 : 1, image ? "/api/question-images/1?v=x" : null, Boolean(extra.retired), extra.twinOf ?? null],
    )).rows[0].id as number;

  // Photos: written with parts, written without parts, multiple choice.
  await add(enzymes, "long", questionText("PHOTO-PARTS", [{ l: "(a)", m: 1 }, { l: "(b)", m: 2 }]), true);
  await add(enzymes, "long", questionText("PHOTO-WHOLE", [{ l: "—", m: 3 }]), true);
  await add(enzymes, "pic_mcq", "PHOTO-MCQ", true);
  // Not photos: retired, the text twin of a photo, typed text with a diagram, plain text, the same words without a picture.
  const old = await add(enzymes, "long", questionText("RETIRED-PHOTO", [{ l: "(a)", m: 3 }]), true, { retired: true });
  await add(enzymes, "long", "TWIN\n(a) Explain. [3]", true, { twinOf: old });
  await add(enzymes, "long", "TYPED-DIAGRAM\nStart each answer with its label.\n(a) Label it. [1]\n(b) Explain it. [2]", true);
  await add(enzymes, "long", questionText("NO-PICTURE", [{ l: "(a)", m: 3 }]), false);
  await add(algebra, "long", "Solve it. [3]", false);
});

describe("questions that are still photos", () => {
  it("counts only whole photos in use; text with a diagram is counted apart", async () => {
    const rows = await countPhotoQuestions();
    expect(rows.map((r) => [r.subject, r.topic, r.level, r.written, r.choice, r.diagram, r.total])).toEqual([
      ["Biology", "Enzymes", "AS", 2, 1, 2, 6],
      ["Maths", "Algebra", "AS", 0, 0, 0, 1],
    ]);
    expect((await listPhotoQuestions(bio, 1)).map((r) => r.source)).toEqual(["PHOTO-PARTS", "PHOTO-WHOLE", "PHOTO-MCQ"]);
    expect(await listPhotoQuestions(maths, 1)).toEqual([]);
  });

  it("the page shows the summary, and the list of one subject", async () => {
    const summary = await show({});
    expect(summary).toContain("3 photo questions in use");
    expect(summary).not.toContain("PHOTO-MCQ");
    const list = await show({ subject: String(bio) });
    for (const text of ["PHOTO-PARTS", "PHOTO-WHOLE", "PHOTO-MCQ"]) expect(list).toContain(text);
    for (const text of ["RETIRED-PHOTO", "TWIN", "TYPED-DIAGRAM", "NO-PICTURE"]) expect(list).not.toContain(text);
  });

  it("junk in the address never breaks the page", async () => {
    for (const subject of ["0", "-1", "abc", "1e9", "99999999999999999999", String(maths), "1; DROP TABLE questions"]) {
      expect(await show({ subject }), subject).not.toContain("every photo question");
    }
    for (const page of ["0", "-5", "abc", "999", "1e300"]) expect(await show({ subject: String(bio), page }), page).toContain("PHOTO-PARTS");
  });

  it("is for the Hakimov only", async () => {
    auth.role = "teacher";
    await expect(show({})).rejects.toThrow("REDIRECT");
    auth.role = "admin";
  });
});
