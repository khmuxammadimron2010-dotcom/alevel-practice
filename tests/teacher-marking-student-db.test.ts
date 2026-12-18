// Teacher checking, the STUDENT side (MARKING_MODE is not "auto"): nothing is marked automatically, and a student sees no
// mark, comment or total until the whole test is 'done'. Runs on the in-memory Postgres (tests/helpers/pglite.ts): the real
// Neon database is never touched, and the AI is never called (a constructor that throws stands in for the SDK).
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

const auth = vi.hoisted(() => {
  process.env.MARKING_MODE = "teacher";
  return { user: null as null | { id: number; role: "student"; name: string } };
});

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => {
  const student = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    return auth.user;
  };
  return { getCurrentUser: async () => auth.user, getActiveUser: async () => auth.user, requireStudent: student };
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
vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      throw new Error("the AI must not be called by this test");
    }
  },
}));

import { memoryDb } from "./helpers/pglite";
import { finishAttemptAction } from "@/app/actions/attempts";
import { GET as statusRoute } from "@/app/api/attempts/[id]/status/route";
import DashboardPage from "@/app/dashboard/page";
import HelpPage from "@/app/help/page";
import HistoryPage from "@/app/history/page";
import PrivacyPage from "@/app/privacy/page";
import { PublicHero } from "@/app/PublicArt";
import TestPage from "@/app/test/[attemptId]/page";
import ResultsPage from "@/app/test/[attemptId]/results/page";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { createSubject } from "@/lib/admin/subjects";
import { withTransaction } from "@/lib/db";
import { finishAttempt } from "@/lib/marking/finish";
import { completeAttempt } from "@/lib/marking/totals";
import { startMarkingWorker } from "@/lib/marking/worker";
import { getMarkingState } from "@/lib/marking-status";
import { getResultsForUser, listMyAttempts, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";
import { getMyDashboardResults } from "@/lib/student/progress";

const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer",
  'Mixed,AS,long,Define velocity.,3,"rate of change of displacement",,',
  'Mixed,AS,short,State the SI unit of force.,1,,,newton',
  'Mixed,AS,mcq,Which quantity is a scalar?,1,,"Velocity\nSpeed",B',
  'Choices,AS,mcq,Which quantity is a vector?,2,,"Mass\nForce",B',
].join("\n");

const DRAFT = "DRAFT-COMMENT-91c2"; // a teacher's comment that has been saved but not handed back yet

let db: Awaited<ReturnType<typeof memoryDb>>;
let classId: number;
let mixedId: number;
let choicesId: number;
let teacherId: number;
let n = 0;

const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;

async function newStudent(): Promise<number> {
  n++;
  const id = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1,$2,'x','student',$3) RETURNING id", [`t${n}@test.invalid`, `Student ${n}`, classId]))[0].id as number;
  auth.user = { id, role: "student", name: `Student ${n}` };
  return id;
}

async function start(studentId: number, topicId = mixedId): Promise<number> {
  const r = await startOrResumeAttempt(studentId, topicId, "AS");
  if (!r.ok) throw new Error("could not start");
  return r.attemptId;
}

const answerRows = (attemptId: number) =>
  rows("SELECT ans.id, ans.mark, ans.marked_by, ans.marked_at, ans.feedback, q.type FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY q.id", [attemptId]);
const attemptRow = async (attemptId: number) => (await rows("SELECT status, finished_at, queued_at, done_at, total_mark, max_total FROM attempts WHERE id = $1", [attemptId]))[0];

const resultsHtml = async (attemptId: number) => renderToStaticMarkup(await ResultsPage({ params: Promise.resolve({ attemptId: String(attemptId) }) }));

/** Answer all three questions of the mixed topic (the MCQ and short ones correctly) and finish. */
async function handIn(): Promise<{ studentId: number; attemptId: number }> {
  const studentId = await newStudent();
  const attemptId = await start(studentId);
  const questions = await rows("SELECT q.id, q.type FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1", [attemptId]);
  for (const q of questions) {
    const text = q.type === "mcq" ? "1" : q.type === "short" ? "newton" : "MY-OWN-ANSWER speed with a direction";
    expect(await saveAnswer(studentId, attemptId, q.id as number, text)).toBe("saved");
  }
  expect(await finishAttemptAction(attemptId)).toEqual({ ok: true, path: `/test/${attemptId}/results` });
  return { studentId, attemptId };
}

/** What a teacher does while checking: marks and comments saved on the answers, the test not finished yet. */
async function saveDrafts(attemptId: number) {
  await rows("UPDATE answers SET mark = 1, marked_by = 'teacher', feedback = $2, needs_review = true, marked_at = now() WHERE attempt_id = $1", [attemptId, DRAFT]);
}

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('13T') RETURNING id"))[0].id as number;
  const admin = await testAdmin();
  teacherId = admin.id;
  await createSubject("Physics");
  const subjectId = (await rows("SELECT id FROM subjects WHERE name = 'Physics'"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Physics");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, admin);
  mixedId = (await rows("SELECT id FROM topics WHERE name = 'Mixed'"))[0].id as number;
  choicesId = (await rows("SELECT id FROM topics WHERE name = 'Choices'"))[0].id as number;
});

afterAll(() => {
  process.env.MARKING_MODE = "auto";
  vi.unstubAllEnvs();
});

describe("Finish marks nothing", () => {
  it("a test with MCQ, short and written answers is queued with no mark at all", async () => {
    const { attemptId } = await handIn();
    expect(await attemptRow(attemptId)).toMatchObject({ status: "queued", done_at: null, total_mark: null, max_total: 5 });
    expect((await attemptRow(attemptId)).finished_at).not.toBeNull();
    expect((await attemptRow(attemptId)).queued_at).not.toBeNull();
    for (const a of await answerRows(attemptId)) expect(a).toMatchObject({ mark: null, marked_by: null, marked_at: null });
  });

  it("an all-blank test and an all-MCQ test are queued too, and Finish twice changes nothing", async () => {
    const s = await newStudent();
    const blank = await start(s);
    expect(await finishAttempt(blank, s)).toEqual({ result: "finished", status: "queued" });
    for (const a of await answerRows(blank)) expect(a.mark).toBeNull();

    const mcq = await start(s, choicesId);
    expect(await finishAttempt(mcq, s)).toEqual({ result: "finished", status: "queued" });
    expect(await attemptRow(mcq)).toMatchObject({ status: "queued", total_mark: null, max_total: 2 });

    const before = await attemptRow(mcq);
    expect(await finishAttempt(mcq, s)).toEqual({ result: "already_finished" });
    expect(await attemptRow(mcq)).toEqual(before);
    expect(await finishAttempt(mcq, s + 999)).toEqual({ result: "not_found" });
  });
});

describe("before the test is done the student gets no mark and no comment", () => {
  it.each(["queued", "marking"])("status %s with draft marks saved: queries and pages give nothing away", async (status) => {
    const { studentId, attemptId } = await handIn();
    await saveDrafts(attemptId);
    // Even a total left on the row must not come out.
    await rows("UPDATE attempts SET status = $2, total_mark = 3 WHERE id = $1", [attemptId, status]);

    const results = await getResultsForUser(attemptId, studentId);
    expect(results?.attempt).toMatchObject({ status, totalMark: null, maxTotal: 5 });
    expect(results?.rows).toHaveLength(3);
    for (const r of results!.rows) expect(r).toMatchObject({ mark: null, markedBy: null, feedback: null, needsReview: false });
    expect((await listMyAttempts(studentId))[0]).toMatchObject({ totalMark: null });
    expect((await getMyDashboardResults(studentId)).progress.points).toEqual([]);

    const html = await resultsHtml(attemptId);
    expect(html).toContain("Waiting for your teacher");
    expect(html).toContain("MY-OWN-ANSWER"); // the student's own answer stays visible
    expect(html).toContain("newton");
    for (const hidden of [DRAFT, "Marking in progress", "Marked so far", "<h2>Your score</h2>", "big-score", "result-good", "result-part", "result-bad", "provisional"]) {
      expect(html, hidden).not.toContain(hidden);
    }

    const history = renderToStaticMarkup(await HistoryPage());
    expect(history).toContain("Waiting for your teacher");
    expect(history).not.toContain("Marking in progress");
    expect(history).not.toContain("3 / 5");

    const answer = await statusRoute(new Request("http://x/"), { params: Promise.resolve({ id: String(attemptId) }) });
    expect(await answer.json()).toEqual({ status });
  });
});

describe("after the teacher has finished", () => {
  it("the student sees the marks, comments and total, but never who checked it", async () => {
    const { studentId, attemptId } = await handIn();
    await saveDrafts(attemptId);
    await rows("UPDATE answers SET needs_review = false WHERE attempt_id = $1", [attemptId]);
    await withTransaction(async (client) => {
      await completeAttempt(client, attemptId);
      await client.query("UPDATE attempts SET checked_by = $2, checked_at = now() WHERE id = $1", [attemptId, teacherId]);
    });

    const results = await getResultsForUser(attemptId, studentId);
    expect(results?.attempt).toMatchObject({ status: "done", totalMark: 3, maxTotal: 5 });
    for (const r of results!.rows) expect(r).toMatchObject({ mark: 1, markedBy: "teacher", feedback: DRAFT });
    expect(Object.keys(results!.attempt).filter((k) => /check/i.test(k))).toEqual([]);
    expect((await listMyAttempts(studentId))[0]).toMatchObject({ totalMark: 3 });
    expect((await getMyDashboardResults(studentId)).progress.points).toHaveLength(1);

    const html = await resultsHtml(attemptId);
    expect(html).toContain("<h2>Your score</h2>");
    expect(html).toContain(DRAFT);
    expect(html).not.toContain("Waiting for your teacher");
    expect(renderToStaticMarkup(await HistoryPage())).toContain("3 / 5");
  });
});

describe("no automatic marking and no AI wording", () => {
  it("the AI worker does not start, even with a key", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key-that-is-never-used");
    vi.stubEnv("RUN_WORKER", "1");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    startMarkingWorker();
    expect(getMarkingState()).toMatchObject({ mode: "off", reason: "Teachers check every test" });
    expect(log).toHaveBeenCalledTimes(1);
    expect((globalThis as { __markingWorkerStarted?: boolean }).__markingWorkerStarted).toBeUndefined();
    log.mockRestore();
  });

  it("help, privacy, dashboard, the log-in panel and the test page say that teachers check", async () => {
    await newStudent();
    const help = renderToStaticMarkup(await HelpPage());
    expect(help).toContain("A teacher checks every test");
    expect(help).not.toContain("marked straight away");

    const privacy = renderToStaticMarkup(await PrivacyPage());
    expect(privacy).toContain("Your teachers read your answers and give the marks.");
    expect(privacy).not.toContain("Marking with AI");

    const hero = renderToStaticMarkup(PublicHero({ eyebrow: "e", title: "t", text: "x" }));
    expect(hero).toContain("Checked by your teachers");
    expect(hero).not.toMatch(/\bAI\b|Instant marks/);

    expect(renderToStaticMarkup(await DashboardPage())).toContain("when your teacher has checked a test");

    const attemptId = await start(auth.user!.id);
    const page = await TestPage({ params: Promise.resolve({ attemptId: String(attemptId) }), searchParams: Promise.resolve({}) });
    expect(renderToStaticMarkup(page)).toContain("Finish test");
    // The form sits inside the "test-guarded" wrapper (copy / paste block).
    type El = { props?: { className?: string; teacherChecks?: boolean; children?: unknown } };
    const children = (page as { props: { children: unknown[] } }).props.children;
    const guarded = children.find((c) => (c as El)?.props?.className === "test-guarded") as El;
    const inner = ([] as unknown[]).concat(guarded.props!.children as unknown[]);
    expect(inner.some((c) => (c as El)?.props?.teacherChecks === true)).toBe(true);
  });

  it("student code never selects who checked a test, or the teachers' subjects", () => {
    const root = path.resolve(__dirname, "..");
    const walk = (dir: string): string[] =>
      fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
    const files = ["lib/student", "app/dashboard", "app/history", "app/subjects", "app/test", "app/api/attempts", "app/help", "components"]
      .flatMap(walk)
      .concat("app/actions/attempts.ts");
    expect(files).toContain("lib/student/attempts.ts");
    expect(files.filter((f) => /checked_by|checked_at|checkedBy|checkedAt|teacher_subjects/.test(fs.readFileSync(path.join(root, f), "utf8")))).toEqual([]);
  });
});
