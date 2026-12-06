// Multi-part LONG questions on the student test page: one answer box per part (lib/question-parts.ts), stored as ONE text.
// Runs on the in-memory Postgres (tests/helpers/pglite.ts): the real Neon database is never touched, and the AI is never called
// (a constructor that throws stands in for the SDK; nothing here starts the marking worker).
//
// Journey: CSV import -> start -> the test page draws a box per part -> autosave per part -> resume shows the parts again ->
// Finish with every part empty = marked 0 by code; Finish with text = queued for the AI -> results and teacher pages readable.
// Also: picture questions (picture first, then the boxes) and old free-text answers (kept in the single box).
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" | "admin" | "teacher" } }));

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => {
  const student = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "student") throw new Error("REDIRECT:/admin");
    return auth.user;
  };
  const staff = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role === "student") throw new Error("REDIRECT:/dashboard");
    return auth.user;
  };
  return { getCurrentUser: async () => auth.user, getActiveUser: async () => auth.user, requireStudent: student, requireStaff: staff, requireAdmin: staff };
});
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      throw new Error("the AI must not be called by this test");
    }
  },
}));

import { memoryDb } from "./helpers/pglite";
import { finishAttemptAction, saveAnswerAction } from "@/app/actions/attempts";
import AttemptReviewPage from "@/app/admin/attempts/[id]/page";
import ResultsPage from "@/app/test/[attemptId]/results/page";
import TestPage from "@/app/test/[attemptId]/page";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { createSubject } from "@/lib/admin/subjects";
import { getTestForUser, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";
import { parsePartAnswers, serialisePartAnswers } from "@/lib/question-parts";

// A real converted question (Topical 2021-2025/converted/replace-fully-converted.csv). The scheme words are distinctive ("zz...")
// so the test can prove they never reach the student.
const MULTI = [
  "May/June 2021 · Paper 11 · Question 1",
  "Anya scans an image into her computer for a school project.",
  "(c)(i) Convert the hexadecimal code FC into denary. [1]",
  "(c)(ii) Add 15 to 00100011 and give your answer in binary. Show your working. [3]",
  "(c)(iii) Subtract 10 from 00100011 and give your answer in binary. Show your working. [3]",
  "Start each answer with its label.",
].join("\n");
const SINGLE = "May/June 2024 · Paper 11 · Question 4\nDescribe the principal operation of a microphone. [3]";
const LABELS = ["(c)(i)", "(c)(ii)", "(c)(iii)"];
const csvCell = (s: string) => `"${s.replace(/"/g, '""')}"`;
const CSV = [
  "topic,level,type,question,max_marks,marking_scheme",
  `Data,AS,long,${csvCell(MULTI)},7,${csvCell("(c)(i) zz252\n(c)(ii) zzworking\n(c)(iii) zzanswer")}`,
  `Data,AS,long,${csvCell(SINGLE)},3,${csvCell("zzdiaphragm\nzzcoil\nzzsignal")}`,
].join("\n");

const PICTURE = "Oct/Nov 2022 · Paper 12 · Question 3\nAnswer each part and start each answer with its label: (a) [2], (b)(i) [1], (b)(ii) [3]";

let db: Awaited<ReturnType<typeof memoryDb>>;
let subjectId: number;
let dataTopic: number;
let classId: number;
let n = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const idOf = async (text: string) => (await rows("SELECT id FROM questions WHERE text = $1", [text]))[0].id as number;

async function newStudent(): Promise<number> {
  n++;
  return (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1,$2,'x','student',$3) RETURNING id", [`p${n}@test.invalid`, `Student ${n}`, classId]))[0].id as number;
}
const asStudent = (id: number) => void (auth.user = { id, role: "student" });

async function start(studentId: number, topicId = dataTopic): Promise<number> {
  const r = await startOrResumeAttempt(studentId, topicId, "AS");
  if (!r.ok) throw new Error("could not start");
  return r.attemptId;
}
const testHtml = async (attemptId: number) =>
  renderToStaticMarkup(await TestPage({ params: Promise.resolve({ attemptId: String(attemptId) }), searchParams: Promise.resolve({}) }));

/** The section of the page that belongs to one question (from its heading to the next question). */
function sectionOf(html: string, marker: string): string {
  const at = html.indexOf(marker);
  expect(at, `"${marker}" is on the page`).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<section class="card question"', at);
  const end = html.indexOf("</section>", at);
  return html.slice(start, end);
}

function expectNoScheme(text: string) {
  for (const word of ["zz252", "zzworking", "zzanswer", "zzdiaphragm", "zzcoil", "zzsignal"]) expect(text).not.toContain(word);
}

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('13P') RETURNING id"))[0].id as number;
  await createSubject("Computer Science P");
  subjectId = (await rows("SELECT id FROM subjects WHERE name = 'Computer Science P'"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Computer Science P");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, await testAdmin());
  dataTopic = (await rows("SELECT id FROM topics WHERE name = 'Data'"))[0].id as number;
});

describe("the test page draws one answer box per part", () => {
  it("context first, then each part's label, text and [marks] with its own textarea; the single question keeps one box", async () => {
    const s = await newStudent();
    const attemptId = await start(s);
    asStudent(s);
    const html = await testHtml(attemptId);
    expectNoScheme(html);
    const multiId = await idOf(MULTI);
    const multi = sectionOf(html, "Paper 11 · Question 1");

    expect(multi).toContain("Anya scans an image into her computer");
    expect(multi).not.toContain("Start each answer with its label"); // not needed with a box per part
    expect(multi).toContain('class="qt-parts"');
    expect((multi.match(/class="qt-part"/g) ?? []).length).toBe(3);
    expect((multi.match(/<textarea/g) ?? []).length).toBe(3);
    expect(multi).not.toContain("answer-long");
    for (const [k, label] of LABELS.entries()) {
      expect(multi).toContain(`<span class="qt-part-label">${label}</span>`);
      expect(multi).toContain(`data-qid="${multiId}" data-part="${k}"`);
      expect(multi).toContain(`aria-label="Your answer to part ${label} of question 1"`);
    }
    expect(multi).toContain('<span class="qt-part-text">Convert the hexadecimal code FC into denary.</span>');
    expect(multi).toContain('<span class="qt-part-marks">[1]');
    expect(multi).toContain('<span class="qt-part-marks">[3]');
    // reading order: the context, then (c)(i) with its box, then (c)(ii) ...
    const order = ["Anya scans", "(c)(i)</span>", 'data-part="0"', "(c)(ii)</span>", 'data-part="1"', "(c)(iii)</span>", 'data-part="2"'].map((m) => multi.indexOf(m));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(multi).toMatch(/class="qt-part-answer"[^>]*rows="2"/); // 1 mark = a small box
    expect(multi).toMatch(/class="qt-part-answer"[^>]*rows="4"/); // 3 marks = a bigger one

    const single = sectionOf(html, "Describe the principal operation of a microphone.");
    expect(single).toContain('class="answer-long"');
    expect(single).not.toContain("qt-part");
    expect(single).toContain('maxLength="20000"');
  });

  it("a picture question: the picture first, then the part boxes", async () => {
    const topic = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'Pictures') RETURNING id", [subjectId]))[0].id as number;
    await rows("INSERT INTO questions (topic_id, level, type, text, max_marks, image_url) VALUES ($1,'AS','long',$2,6,'/api/question-images/77?v=abc')", [topic, PICTURE]);
    const s = await newStudent();
    const attemptId = await start(s, topic);
    asStudent(s);
    const section = sectionOf(await testHtml(attemptId), "Paper 12 · Question 3");
    expect(section).not.toContain("start each answer with its label");
    const picture = section.indexOf('class="q-image"');
    expect(picture).toBeGreaterThan(-1);
    expect(picture).toBeLessThan(section.indexOf('class="qt-parts"'));
    for (const label of ["(a)", "(b)(i)", "(b)(ii)"]) expect(section).toContain(`aria-label="Your answer to part ${label} of question 1"`);
    expect(section).not.toContain("qt-part-text"); // the picture holds the parts' text
  });
});

describe("autosave per part, and resume", () => {
  it("the boxes' text is saved as ONE labelled text; reopening the test shows each part in its own box again", async () => {
    const s = await newStudent();
    const attemptId = await start(s);
    asStudent(s);
    const multiId = await idOf(MULTI);
    const text = serialisePartAnswers(LABELS, ["252", "00100011 + 00001111\n= 00110010", ""]);
    expect(await saveAnswerAction(attemptId, multiId, text, 10)).toEqual({ ok: true });
    expect((await rows("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, multiId]))[0].answer_text).toBe(text);

    // Resume: starting the same test again opens the same attempt, and the page puts each part back in its box.
    expect(await startOrResumeAttempt(s, dataTopic, "AS")).toEqual({ ok: true, attemptId, resumed: true });
    const test = await getTestForUser(attemptId, s);
    expect(parsePartAnswers(test!.questions.find((q) => q.id === multiId)!.answer, LABELS)).toEqual(["252", "00100011 + 00001111\n= 00110010", ""]);
    const section = sectionOf(await testHtml(attemptId), "Paper 11 · Question 1");
    expect(section).toMatch(/data-part="0"[^>]*>252<\/textarea>/);
    expect(section).toMatch(/data-part="1"[^>]*>00100011 \+ 00001111\n= 00110010<\/textarea>/);
    expect(section).toMatch(/data-part="2"[^>]*><\/textarea>/);
    expect(section).not.toContain("▶"); // the storage format never shows inside the boxes
  });

  it("an old free-text answer is kept, untouched, in the single box (not squeezed into part (c)(i))", async () => {
    const s = await newStudent();
    const attemptId = await start(s);
    asStudent(s);
    const multiId = await idOf(MULTI);
    const old = "(c)(i) 252\n(c)(ii) 00110010";
    expect(await saveAnswer(s, attemptId, multiId, old, 5)).toBe("saved");
    const section = sectionOf(await testHtml(attemptId), "Paper 11 · Question 1");
    expect(section).toContain('class="answer-long"');
    expect(section).not.toContain("qt-part-answer");
    expect(section).toContain(">(c)(i) 252\n(c)(ii) 00110010</textarea>");
    expect(section).toContain("Start each answer with its label."); // the old instructions still apply to the old box
  });

  it("the whole answer stays within the server's 20,000-character limit; one character more is refused", async () => {
    const s = await newStudent();
    const attemptId = await start(s);
    const multiId = await idOf(MULTI);
    expect(await saveAnswer(s, attemptId, multiId, "x".repeat(20_000), 1)).toBe("saved");
    expect(await saveAnswer(s, attemptId, multiId, "x".repeat(20_001), 2)).toBe("invalid");
  });
});

describe("finish", () => {
  it("every part left empty = the empty text = marked 0 by code at once (no AI)", async () => {
    const s = await newStudent();
    const attemptId = await start(s);
    asStudent(s);
    const multiId = await idOf(MULTI);
    const empty = serialisePartAnswers(LABELS, ["", "  ", "\n"]);
    expect(empty).toBe("");
    expect(await saveAnswerAction(attemptId, multiId, empty, 10)).toEqual({ ok: true });
    expect(await finishAttemptAction(attemptId)).toEqual({ ok: true, path: `/test/${attemptId}/results` });
    expect((await rows("SELECT status, total_mark, max_total FROM attempts WHERE id = $1", [attemptId]))[0]).toEqual({ status: "done", total_mark: 0, max_total: 10 });
    const marks = await rows("SELECT q.max_marks, ans.mark, ans.marked_by FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY q.max_marks", [attemptId]);
    expect(marks).toEqual([
      { max_marks: 3, mark: 0, marked_by: "code" },
      { max_marks: 7, mark: 0, marked_by: "code" },
    ]);
  });

  it("a part with text = queued for the AI; the results and teacher pages show each label with the student's answer", async () => {
    const s = await newStudent();
    const attemptId = await start(s);
    asStudent(s);
    const multiId = await idOf(MULTI);
    const text = serialisePartAnswers(LABELS, ["252", "", "00011001"]);
    expect(await saveAnswerAction(attemptId, multiId, text, 10)).toEqual({ ok: true });
    expect(await finishAttemptAction(attemptId)).toEqual({ ok: true, path: `/test/${attemptId}/results` });
    expect((await rows("SELECT status FROM attempts WHERE id = $1", [attemptId]))[0].status).toBe("queued");
    const answer = (await rows("SELECT mark, marked_by FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, multiId]))[0];
    expect(answer).toEqual({ mark: null, marked_by: null }); // waits for the AI

    const results = renderToStaticMarkup(await ResultsPage({ params: Promise.resolve({ attemptId: String(attemptId) }) }));
    expectNoScheme(results);
    expect(results).toContain("▶ (c)(i)\n252\n\n▶ (c)(ii)\n\n\n▶ (c)(iii)\n00011001");

    auth.user = await testAdmin();
    const teacher = renderToStaticMarkup(await AttemptReviewPage({ params: Promise.resolve({ id: String(attemptId) }) }));
    expect(teacher).toContain("▶ (c)(i)\n252\n\n▶ (c)(ii)\n\n\n▶ (c)(iii)\n00011001");
  });
});
