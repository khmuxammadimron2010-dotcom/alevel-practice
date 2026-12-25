// Phase 5 (teacher tools) against an in-memory Postgres (tests/helpers/pglite.ts). The real Neon
// database and the real Anthropic API are never touched; the AI is a fake.
//
// Covered: dashboard numbers, class results (only 'done' counts), the students list, the review list,
// override rules (whole number, 0..max), the original AI mark kept, the AI worker never undoing an
// override, moving a student, what a student can still see, and "a student cannot reach any admin page
// or action" (the pages and actions are really called, with a student logged in).
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// Who is logged in. requireAdmin behaves like the real one: only the teacher gets past it.
const session = vi.hoisted(() => ({ role: "admin" as "admin" | "student", id: 0 }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => {
    if (session.role !== "admin") throw new Error("REDIRECTED_AWAY"); // the real one redirects a student to /dashboard
    return { id: session.id, email: "teacher@example.com", name: "Teacher", role: "admin", classId: null, className: null, mustChangePassword: false };
  },
  // requireStaff (the Hakimov or an approved teacher) is mocked as the Hakimov here: this file tests the Hakimov's view.
  // The teacher side (approval, what a teacher may and may not do) has its own tests in tests/teachers-db.test.ts with the REAL guards.
  requireStaff: async () => {
    if (session.role !== "admin") throw new Error("REDIRECTED_AWAY");
    return { id: session.id, email: "teacher@example.com", name: "Teacher", role: "admin", teacherStatus: null, classId: null, className: null, mustChangePassword: false };
  },
}));

import { memoryDb } from "./helpers/pglite";
import { createSubject } from "@/lib/admin/subjects";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { listClassesWithCounts } from "@/lib/admin/classes";
import { listStudents } from "@/lib/admin/students";
import { getDashboardStats } from "@/lib/admin/dashboard";
import { getClassResults } from "@/lib/admin/class-results";
import { getStudentInfo, listStudentAttempts, moveStudentToClass } from "@/lib/admin/student-detail";
import { getAttemptForReview, keepAiMark, listReviewAnswers, overrideAnswer, REVIEW_PAGE_SIZE } from "@/lib/admin/review";
import { finishAttempt } from "@/lib/marking/finish";
import type { Marker, MarkingJob } from "@/lib/marking/ai-marker";
import { saveMark } from "@/lib/marking/queue";
import { createWorker } from "@/lib/marking/worker";
import { getMyProgress } from "@/lib/student/progress";
import { getResultsForUser, listMyAttempts, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";

// --- test data ----------------------------------------------------------------------------------------
const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer",
  'Mixed,AS,long,Define velocity.,3,"Rate of change of displacement\nIt is a vector\nSpeed is a scalar",,',
  "Mixed,AS,long,State Newton's first law.,2,\"An object stays at rest\nOr moves at constant velocity\",,",
  "Mixed,AS,short,SI unit of force?,1,,,newton",
  'Mixed,AS,mcq,Which quantity is a scalar?,1,,"Velocity\nDisplacement\nSpeed\nAcceleration",C',
].join("\n");

let db: Awaited<ReturnType<typeof memoryDb>>;
let adminId: number;
let subjectId: number;
let topicId: number;
const qid: Record<"velocity" | "newton" | "si" | "mcq", number> = { velocity: 0, newton: 0, si: 0, mcq: 0 };
let counter = 0;

const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;

const newClass = async () => (await rows("INSERT INTO classes (name) VALUES ($1) RETURNING id", [`Class ${++counter}`]))[0].id as number;
const newStudent = async (classId: number, name = `Student ${++counter}`) =>
  (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, 'x', 'student', $3) RETURNING id", [`s${++counter}@example.com`, name, classId]))[0].id as number;

type AttemptOpts = { status?: string; total?: number | null; max?: number | null; doneAt?: string | null; queuedAt?: string | null };
/** An attempt written straight into the table (so each test controls exactly what exists). */
async function newAttempt(userId: number, o: AttemptOpts = {}): Promise<number> {
  const status = o.status ?? "done";
  const done = status === "done";
  return (await rows(
    `INSERT INTO attempts (user_id, subject_id, topic_id, level, status, queued_at, total_mark, max_total, done_at)
     VALUES ($1, $2, $3, 'AS', $4, $5::timestamptz, $6, $7, $8::timestamptz) RETURNING id`,
    [userId, subjectId, topicId, status, o.queuedAt ?? null, o.total === undefined ? (done ? 5 : null) : o.total, o.max === undefined ? (done ? 10 : null) : o.max, o.doneAt === undefined ? (done ? "2026-11-02T10:00:00Z" : null) : o.doneAt],
  ))[0].id as number;
}

type AnswerOpts = { mark?: number | null; by?: "code" | "ai" | "teacher"; flagged?: boolean; feedback?: string | null; reason?: string | null; text?: string; points?: string[] | null };
async function newAnswer(attemptId: number, questionId: number, o: AnswerOpts = {}): Promise<number> {
  return (await rows(
    `INSERT INTO answers (attempt_id, question_id, answer_text, mark, marked_by, needs_review, feedback, review_reason, awarded_points, marked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now()) RETURNING id`,
    [attemptId, questionId, o.text ?? "my answer", o.mark === undefined ? 1 : o.mark, o.by ?? "ai", o.flagged ?? false, o.feedback ?? null, o.reason ?? null, o.points ? JSON.stringify(o.points) : null],
  ))[0].id as number;
}

/** A finished attempt with all four questions marked (6 out of 7). The first answer is flagged for review. */
async function markedAttempt(userId: number) {
  const attemptId = await newAttempt(userId, { total: 6, max: 7, doneAt: "2026-11-05T10:00:00Z" });
  const velocity = await newAnswer(attemptId, qid.velocity, { mark: 2, flagged: true, feedback: "AI feedback: good start", reason: "Unsure about the vector point", points: ["Rate of change of displacement"] });
  const newton = await newAnswer(attemptId, qid.newton, { mark: 2, feedback: "Well done" });
  const si = await newAnswer(attemptId, qid.si, { mark: 1, by: "code" });
  const mcq = await newAnswer(attemptId, qid.mcq, { mark: 1, by: "code" });
  return { attemptId, velocity, newton, si, mcq };
}

const answerRow = async (id: number) => (await rows("SELECT * FROM answers WHERE id = $1", [id]))[0];
const attemptRow = async (id: number) => (await rows("SELECT * FROM attempts WHERE id = $1", [id]))[0];
const aiMarker = (calls: MarkingJob[] = []): Marker & { calls: MarkingJob[] } => ({
  calls,
  async mark(job) {
    calls.push(job);
    return { raw: { awarded_points: [job.schemePoints?.[0] ?? "x"], mark: 1, feedback: "Good.", needs_review: false, review_reason: "" }, usage: { inputTokens: 10, outputTokens: 5 } } as Awaited<ReturnType<Marker["mark"]>>;
  },
});

beforeAll(async () => {
  db = await memoryDb();
  adminId = (await rows("INSERT INTO users (email, name, password_hash, role) VALUES ('teacher@example.com', 'Teacher', 'x', 'admin') RETURNING id"))[0].id as number;
  await createSubject("Computer Science");
  subjectId = (await rows("SELECT id FROM subjects"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Computer Science");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, await testAdmin());
  topicId = (await rows("SELECT id FROM topics WHERE name = 'Mixed'"))[0].id as number;
  const id = async (prefix: string) => (await rows("SELECT id FROM questions WHERE text LIKE $1", [`${prefix}%`]))[0].id as number;
  qid.velocity = await id("Define velocity");
  qid.newton = await id("State Newton");
  qid.si = await id("SI unit");
  qid.mcq = await id("Which quantity");
});

beforeEach(async () => {
  await db.run("DELETE FROM attempts"); // their answers go too
  await db.run("DELETE FROM ai_usage");
  session.role = "admin";
  session.id = adminId;
});

// --- 1. the dashboard -------------------------------------------------------------------------------------

describe("teacher dashboard numbers", () => {
  it("counts the queue, the oldest waiting test, the answers needing review and today's AI usage", async () => {
    const s = await newStudent(await newClass());
    await newAttempt(s, { status: "queued", queuedAt: "2026-11-01T10:00:00Z" });
    await newAttempt(s, { status: "queued", queuedAt: "2026-11-01T11:00:00Z" });
    await newAttempt(s, { status: "marking", queuedAt: "2026-11-01T09:00:00Z" }); // the longest-waiting one is being marked now
    const done = await newAttempt(s);
    for (const q of [qid.velocity, qid.newton, qid.si]) await newAnswer(done, q, { flagged: true });
    await newAnswer(done, qid.mcq, { flagged: false });
    await db.run("INSERT INTO ai_usage (day, input_tokens, output_tokens, requests) VALUES ((now() AT TIME ZONE 'UTC')::date, 1000, 250, 7)");
    await db.run("INSERT INTO ai_usage (day, input_tokens, output_tokens, requests) VALUES ((now() AT TIME ZONE 'UTC')::date - 1, 999999, 999999, 99)"); // yesterday must not count

    const stats = await getDashboardStats(null);
    expect(stats.queue).toMatchObject({ queued: 2, marking: 1 });
    expect(stats.queue.oldestWaiting?.toISOString()).toBe("2026-11-01T09:00:00.000Z");
    expect(stats.needsReview).toBe(3);
    expect(stats.ai).toEqual({ inputTokens: 1000, outputTokens: 250, totalTokens: 1250, requests: 7, cap: null, capReached: false, capNearlyReached: false, capPercent: null });
    expect(stats.counts).toMatchObject({ students: 1, subjects: 1, questions: 4 });
  });

  it("says 'cap reached' exactly when today's tokens reach AI_DAILY_TOKEN_CAP", async () => {
    await db.run("INSERT INTO ai_usage (day, input_tokens, output_tokens, requests) VALUES ((now() AT TIME ZONE 'UTC')::date, 900, 100, 3)");
    expect((await getDashboardStats(5000)).ai).toMatchObject({ cap: 5000, capReached: false });
    expect((await getDashboardStats(1001)).ai.capReached).toBe(false);
    expect((await getDashboardStats(1000)).ai.capReached).toBe(true); // used 1000 of 1000
    expect((await getDashboardStats(500)).ai.capReached).toBe(true);
  });

  it("an empty system shows zeros and no oldest-waiting date", async () => {
    const stats = await getDashboardStats(null);
    expect(stats.queue).toEqual({ queued: 0, marking: 0, oldestWaiting: null });
    expect(stats.needsReview).toBe(0);
    expect(stats.ai).toMatchObject({ totalTokens: 0, requests: 0, capReached: false });
  });

  it("a finished (done) test is never counted as waiting", async () => {
    const s = await newStudent(await newClass());
    await newAttempt(s, { status: "done", queuedAt: "2026-11-01T08:00:00Z" });
    const stats = await getDashboardStats(null);
    expect(stats.queue).toEqual({ queued: 0, marking: 0, oldestWaiting: null });
  });
});

// --- 2. class results ---------------------------------------------------------------------------------------

describe("class results", () => {
  it("class average, per-student numbers: only 'done' attempts count, other classes are left out", async () => {
    const classId = await newClass();
    const amira = await newStudent(classId, "Amira");
    const bilal = await newStudent(classId, "Bilal");
    const nobody = await newStudent(classId, "Chen"); // no tests at all
    const other = await newStudent(await newClass(), "Other class");

    await newAttempt(amira, { total: 8, max: 10, doneAt: "2026-11-02T10:00:00Z" });
    const second = await newAttempt(amira, { total: 6, max: 10, doneAt: "2026-11-03T10:00:00Z" });
    await newAttempt(bilal, { total: 9, max: 10, doneAt: "2026-11-03T11:00:00Z" });
    await newAttempt(amira, { status: "queued", total: 10, max: 10 }); // would change the numbers if it counted
    await newAttempt(bilal, { status: "marking", total: 10, max: 10 });
    await newAttempt(bilal, { status: "in_progress", total: null, max: null });
    await newAttempt(other, { total: 1, max: 10 }); // someone else's class
    await newAnswer(second, qid.velocity, { flagged: true }); // makes Amira's second test provisional

    const result = (await getClassResults(classId))!;
    const byName = Object.fromEntries(result.progress.students.map((s) => [s.name, s]));
    expect(byName.Amira).toMatchObject({ testsFinished: 2, averagePercent: 70, latestPercent: 60, needsReview: 1, provisional: true });
    expect(byName.Bilal).toMatchObject({ testsFinished: 1, averagePercent: 90, needsReview: 0, provisional: false });
    expect(byName.Chen).toMatchObject({ testsFinished: 0, averagePercent: null, latestPercent: null, lastActivity: null });
    expect(byName.Amira.lastActivity).toBeInstanceOf(Date);
    expect(result.progress.testsFinished).toBe(3);
    expect(result.progress.averagePercent).toBe(77); // (80 + 60 + 90) / 3
    expect(result.progress.provisional).toBe(true);
    expect(result.progress.points.map((p) => [p.at.slice(0, 10), p.percent, p.provisional])).toEqual([
      ["2026-11-02", 80, false],
      ["2026-11-03", 75, true], // (60 + 90) / 2
    ]);
    expect(nobody).toBeGreaterThan(0);
  });

  it("an unknown class is null, an empty class is fine", async () => {
    expect(await getClassResults(999999)).toBeNull();
    const empty = (await getClassResults(await newClass()))!;
    expect(empty.progress).toMatchObject({ students: [], testsFinished: 0, averagePercent: null });
  });

  it("uses the same number of queries however many students the class has (no query per student)", async () => {
    const dbModule = await import("@/lib/db");
    const spy = vi.spyOn(dbModule, "query");
    const countQueries = async (classId: number) => {
      spy.mockClear();
      await getClassResults(classId);
      return spy.mock.calls.length;
    };

    const small = await newClass();
    await newAttempt(await newStudent(small));
    const big = await newClass();
    for (let i = 0; i < 40; i++) await newAttempt(await newStudent(big), { total: i % 11, max: 10 });

    const smallCount = await countQueries(small);
    const bigCount = await countQueries(big);
    spy.mockRestore();
    expect(smallCount).toBe(3);
    expect(bigCount).toBe(3);
  });
});

describe("students list: tests finished and average", () => {
  it("shows the finished-test count and average, matching the student's own chart (including .5 rounding)", async () => {
    const classId = await newClass();
    const half = await newStudent(classId, "Half Marks");
    await newAttempt(half, { total: 1, max: 8, doneAt: "2026-11-02T10:00:00Z" }); // 12.5% -> 13
    await newAttempt(half, { total: 3, max: 8, doneAt: "2026-11-03T10:00:00Z" }); // 37.5% -> 38
    await newAttempt(half, { status: "queued", total: 8, max: 8 }); // not finished: ignored
    const none = await newStudent(classId, "No Tests");
    const perfect = await newStudent(classId, "Perfect");
    await newAttempt(perfect, { total: 7, max: 7 });

    const { rows: list } = await listStudents({ classId, page: 1 });
    const byName = Object.fromEntries(list.map((s) => [s.name, s]));
    expect(byName["Half Marks"]).toMatchObject({ testsFinished: 2, averagePercent: 26 });
    expect(byName["No Tests"]).toMatchObject({ testsFinished: 0, averagePercent: null });
    expect(byName.Perfect).toMatchObject({ testsFinished: 1, averagePercent: 100 });
    expect(none).toBeGreaterThan(0);

    // The SQL average and the JavaScript chart average are the same number.
    const progress = await getMyProgress(half);
    expect(progress.bySubject[0]).toMatchObject({ percent: 26, count: 2 });
  });

  it("pages still work with the new columns", async () => {
    const classId = await newClass();
    for (let i = 0; i < 105; i++) await newStudent(classId, `Pager ${String(i).padStart(3, "0")}`);
    const first = await listStudents({ classId, page: 1 });
    const second = await listStudents({ classId, page: 2 });
    expect([first.rows.length, second.rows.length, first.total]).toEqual([100, 5, 105]);
  });
});

// --- 3. review list and the attempt page -------------------------------------------------------------------------

describe("review list", () => {
  it("lists only flagged answers, filters by class, sorts oldest or newest, and pages", async () => {
    const classA = await newClass();
    const classB = await newClass();
    const a = await newStudent(classA, "Alpha");
    const b = await newStudent(classB, "Beta");
    const attemptA = await newAttempt(a);
    const attemptB = await newAttempt(b);
    const old = await newAnswer(attemptA, qid.velocity, { flagged: true, reason: "old one", mark: 1 });
    await db.run("UPDATE answers SET marked_at = now() - interval '2 days' WHERE id = $1", [old]);
    const recent = await newAnswer(attemptB, qid.newton, { flagged: true, reason: "recent one", mark: 0 });
    await newAnswer(attemptB, qid.si, { flagged: false }); // not flagged: never listed

    const all = await listReviewAnswers({ order: "oldest", page: 1 });
    expect(all.total).toBe(2);
    expect(all.rows.map((r) => r.answerId)).toEqual([old, recent]);
    expect(all.rows[0]).toMatchObject({ studentName: "Alpha", reviewReason: "old one", mark: 1, maxMarks: 3 });
    expect((await listReviewAnswers({ order: "newest", page: 1 })).rows.map((r) => r.answerId)).toEqual([recent, old]);
    expect((await listReviewAnswers({ classId: classB, order: "oldest", page: 1 })).rows.map((r) => r.studentName)).toEqual(["Beta"]);
    expect((await listReviewAnswers({ classId: await newClass(), order: "oldest", page: 1 })).total).toBe(0);
  });

  it("pages 50 at a time with the right total, even past the last page", async () => {
    const s = await newStudent(await newClass());
    for (let i = 0; i < 60; i++) {
      const attemptId = await newAttempt(s);
      await newAnswer(attemptId, qid.velocity, { flagged: true });
    }
    const first = await listReviewAnswers({ order: "oldest", page: 1 });
    const second = await listReviewAnswers({ order: "oldest", page: 2 });
    expect([first.rows.length, second.rows.length, first.total, second.total]).toEqual([REVIEW_PAGE_SIZE, 10, 60, 60]);
    const past = await listReviewAnswers({ order: "oldest", page: 9 });
    expect([past.rows.length, past.total]).toEqual([0, 60]);
  });

  it("shows the teacher the scheme, awarded points, AI feedback and the review reason for an attempt", async () => {
    const s = await newStudent(await newClass(), "Reviewed Student");
    const { attemptId, velocity } = await markedAttempt(s);
    const found = (await getAttemptForReview(attemptId))!;
    expect(found.attempt).toMatchObject({ studentName: "Reviewed Student", subject: "Computer Science", topic: "Mixed", status: "done" });
    const first = found.answers.find((a) => a.answerId === velocity)!;
    expect(first).toMatchObject({ mark: 2, markedBy: "ai", needsReview: true, reviewReason: "Unsure about the vector point", feedback: "AI feedback: good start" });
    expect(first.awardedPoints).toEqual(["Rate of change of displacement"]);
    expect(first.scheme.points).toEqual(["Rate of change of displacement", "It is a vector", "Speed is a scalar"]);
    const mcq = found.answers.find((a) => a.type === "mcq")!;
    expect(mcq.scheme.correctOption).toBe("Speed"); // the option's text, not its letter
    expect(found.answers.find((a) => a.type === "short")!.scheme.acceptedAnswers).toEqual(["newton"]);
    expect(await getAttemptForReview(999999)).toBeNull();
  });
});

// --- 4. override ------------------------------------------------------------------------------------------------

describe("override validation", () => {
  it("refuses a mark that is not a whole number from 0 to the question's maximum, and changes nothing", async () => {
    const { velocity, newton } = await markedAttempt(await newStudent(await newClass()));
    const before = await answerRow(velocity);

    for (const bad of ["2.5", "-1", "abc", "", "1e1", "4", "3.0", "0x2", "99999"]) {
      const result = await overrideAnswer({ answerId: velocity, markText: bad, feedbackText: "x", adminId });
      expect(result.ok, `"${bad}" should be refused`).toBe(false);
    }
    // The maximum is THIS question's (Newton's law is out of 2, velocity out of 3).
    expect((await overrideAnswer({ answerId: newton, markText: "3", feedbackText: "", adminId })).ok).toBe(false);

    const after = await answerRow(velocity);
    expect(after).toMatchObject({ mark: before.mark, feedback: before.feedback, marked_by: "ai", needs_review: true, original_mark: null, overridden_at: null });
  });

  it("accepts 0, the maximum and a mark with spaces around it", async () => {
    const { velocity } = await markedAttempt(await newStudent(await newClass()));
    expect((await overrideAnswer({ answerId: velocity, markText: "0", feedbackText: "", adminId })).ok).toBe(true);
    expect((await answerRow(velocity)).mark).toBe(0);
    expect((await overrideAnswer({ answerId: velocity, markText: "3", feedbackText: "", adminId })).ok).toBe(true);
    expect((await overrideAnswer({ answerId: velocity, markText: " 2 ", feedbackText: "", adminId })).ok).toBe(true);
    expect((await answerRow(velocity)).mark).toBe(2);
  });

  it("refuses feedback that is far too long, an unknown answer, and an unfinished test", async () => {
    const s = await newStudent(await newClass());
    const { velocity } = await markedAttempt(s);
    const tooLong = await overrideAnswer({ answerId: velocity, markText: "1", feedbackText: "x".repeat(2001), adminId });
    expect(tooLong.ok).toBe(false);
    expect((await overrideAnswer({ answerId: 999999, markText: "1", feedbackText: "", adminId })).ok).toBe(false);

    const open = await newAttempt(await newStudent(await newClass()), { status: "in_progress", total: null, max: null });
    const unfinished = await newAnswer(open, qid.velocity, { mark: null, by: undefined, text: "half written" });
    const result = await overrideAnswer({ answerId: unfinished, markText: "1", feedbackText: "", adminId });
    expect(result).toMatchObject({ ok: false });
    expect((await answerRow(unfinished)).mark).toBeNull();
  });
});

describe("override keeps the original, updates the total, and the charts follow", () => {
  it("keeps the original AI mark and feedback, then marks it as the teacher's", async () => {
    const classId = await newClass();
    const s = await newStudent(classId);
    const { attemptId, velocity } = await markedAttempt(s);
    const doneAtBefore = (await attemptRow(attemptId)).done_at as Date;
    expect((await getClassResults(classId))!.progress.averagePercent).toBe(86); // 6 / 7

    const result = await overrideAnswer({ answerId: velocity, markText: "3", feedbackText: "  Full marks: you did mention the vector point.  ", adminId });
    expect(result).toEqual({ ok: true, attemptId });

    const row = await answerRow(velocity);
    expect(row).toMatchObject({
      mark: 3, feedback: "Full marks: you did mention the vector point.", marked_by: "teacher", needs_review: false, overridden_by: adminId,
      // the AI's original is still there
      original_mark: 2, original_feedback: "AI feedback: good start", original_marked_by: "ai",
    });
    expect(row.overridden_at).toBeInstanceOf(Date);
    expect(row.awarded_points).toEqual(["Rate of change of displacement"]); // what the AI awarded is untouched

    // The attempt total follows (6 -> 7 out of 7) and so does the class chart; the test keeps its date.
    const attempt = await attemptRow(attemptId);
    expect([attempt.total_mark, attempt.max_total, attempt.status]).toEqual([7, 7, "done"]);
    expect((attempt.done_at as Date).getTime()).toBe(doneAtBefore.getTime());
    expect((await getClassResults(classId))!.progress).toMatchObject({ averagePercent: 100, provisional: false });
    expect((await getMyProgress(s)).points[0].percent).toBe(100);
  });

  it("a second override changes the mark but the ORIGINAL AI mark is still the first one", async () => {
    const { velocity } = await markedAttempt(await newStudent(await newClass()));
    await overrideAnswer({ answerId: velocity, markText: "3", feedbackText: "first change", adminId });
    await overrideAnswer({ answerId: velocity, markText: "1", feedbackText: "second change", adminId });
    expect(await answerRow(velocity)).toMatchObject({ mark: 1, feedback: "second change", marked_by: "teacher", original_mark: 2, original_feedback: "AI feedback: good start", original_marked_by: "ai" });
  });

  it("can override a code-marked answer too, and clearing the feedback is allowed", async () => {
    const { attemptId, si } = await markedAttempt(await newStudent(await newClass()));
    await overrideAnswer({ answerId: si, markText: "0", feedbackText: "", adminId });
    expect(await answerRow(si)).toMatchObject({ mark: 0, feedback: null, marked_by: "teacher", original_mark: 1, original_marked_by: "code" });
    expect((await attemptRow(attemptId)).total_mark).toBe(5);
  });

  it("'Mark as reviewed, keep AI mark' removes the flag and nothing else", async () => {
    const classId = await newClass();
    const { attemptId, velocity } = await markedAttempt(await newStudent(classId));
    expect((await getClassResults(classId))!.progress.provisional).toBe(true);

    expect(await keepAiMark(velocity, adminId)).toEqual({ ok: true, attemptId });
    const row = await answerRow(velocity);
    expect(row).toMatchObject({ mark: 2, feedback: "AI feedback: good start", marked_by: "ai", needs_review: false, reviewed_by: adminId, original_mark: null, overridden_at: null });
    expect(row.reviewed_at).toBeInstanceOf(Date);
    expect((await attemptRow(attemptId)).total_mark).toBe(6);
    expect((await getClassResults(classId))!.progress.provisional).toBe(false);
    expect((await keepAiMark(velocity, adminId)).ok).toBe(false); // already reviewed
    expect((await keepAiMark(999999, adminId)).ok).toBe(false);
  });
});

describe("the AI worker can never undo an override", () => {
  it("an answer the teacher marked before the worker got to it is left alone, and the attempt still finishes", async () => {
    const classId = await newClass();
    const student = await newStudent(classId);
    const started = await startOrResumeAttempt(student, topicId, "AS");
    if (!started.ok) throw new Error("no attempt");
    await saveAnswer(student, started.attemptId, qid.velocity, "Velocity is speed with direction.");
    await saveAnswer(student, started.attemptId, qid.newton, "Things keep moving unless pushed.");
    await finishAttempt(started.attemptId, student);
    expect((await attemptRow(started.attemptId)).status).toBe("queued");

    const velocity = (await rows("SELECT id FROM answers WHERE attempt_id = $1 AND question_id = $2", [started.attemptId, qid.velocity]))[0].id as number;
    expect(await overrideAnswer({ answerId: velocity, markText: "2", feedbackText: "Teacher's own feedback", adminId })).toMatchObject({ ok: true });

    const marker = aiMarker();
    await createWorker({ marker, workerId: "w1", paceMs: 0, sleep: async () => {} }).tick();

    expect(marker.calls.map((c) => c.questionText)).toEqual(["State Newton's first law."]); // the teacher's answer was never sent to the AI
    expect(await answerRow(velocity)).toMatchObject({ mark: 2, feedback: "Teacher's own feedback", marked_by: "teacher", needs_review: false });
    const attempt = await attemptRow(started.attemptId);
    expect(attempt.status).toBe("done");
    const sum = (await rows("SELECT sum(mark)::int AS s FROM answers WHERE attempt_id = $1", [started.attemptId]))[0].s;
    expect(attempt.total_mark).toBe(sum); // teacher's 2 + the AI's 1 for the other answer + 0s
  });

  it("even if the mark were somehow emptied, saveMark refuses to write to an overridden answer", async () => {
    const { velocity } = await markedAttempt(await newStudent(await newClass()));
    await overrideAnswer({ answerId: velocity, markText: "3", feedbackText: "mine", adminId });
    await db.run("UPDATE answers SET mark = NULL WHERE id = $1", [velocity]); // the situation a re-mark would need
    await saveMark(velocity, { mark: 0, awardedPoints: [], feedback: "the AI again", needsReview: true, reviewReason: "x" });
    expect(await answerRow(velocity)).toMatchObject({ mark: null, feedback: "mine", marked_by: "teacher", needs_review: false });
  });

  it("an AI mark that was already saved is still never overwritten (the old rule still holds)", async () => {
    const { newton } = await markedAttempt(await newStudent(await newClass()));
    await saveMark(newton, { mark: 0, awardedPoints: [], feedback: "again", needsReview: true, reviewReason: "x" });
    expect(await answerRow(newton)).toMatchObject({ mark: 2, feedback: "Well done" });
  });
});

// --- 5. moving a student ---------------------------------------------------------------------------------------------

describe("moving a student to another class", () => {
  it("their history goes with them and both classes' results change", async () => {
    const classX = await newClass();
    const classY = await newClass();
    const mover = await newStudent(classX, "Mover");
    const stayer = await newStudent(classX, "Stayer");
    const other = await newStudent(classY, "Other");
    await newAttempt(mover, { total: 10, max: 10, doneAt: "2026-11-02T10:00:00Z" });
    await newAttempt(mover, { total: 8, max: 10, doneAt: "2026-11-03T10:00:00Z" });
    await newAttempt(stayer, { total: 4, max: 10, doneAt: "2026-11-03T10:00:00Z" });
    await newAttempt(other, { total: 6, max: 10, doneAt: "2026-11-03T10:00:00Z" });

    const x = (await getClassResults(classX))!.progress;
    const y = (await getClassResults(classY))!.progress;
    expect([x.students.length, x.testsFinished, x.averagePercent]).toEqual([2, 3, 73]); // (100 + 80 + 40) / 3
    expect([y.students.length, y.testsFinished, y.averagePercent]).toEqual([1, 1, 60]);

    expect(await moveStudentToClass(mover, classY)).toBeNull();

    const x2 = (await getClassResults(classX))!.progress;
    const y2 = (await getClassResults(classY))!.progress;
    expect(x2.students.map((s) => s.name)).toEqual(["Stayer"]);
    expect([x2.testsFinished, x2.averagePercent]).toEqual([1, 40]);
    expect(y2.students.map((s) => s.name).sort()).toEqual(["Mover", "Other"]);
    expect([y2.testsFinished, y2.averagePercent]).toEqual([3, 80]); // (100 + 80 + 60) / 3

    // Nothing was lost: the mover still has both attempts and the right chart.
    expect((await rows("SELECT count(*)::int AS n FROM attempts WHERE user_id = $1", [mover]))[0].n).toBe(2);
    expect((await getStudentInfo(mover))).toMatchObject({ classId: classY });
    expect((await getMyProgress(mover)).points).toHaveLength(2);
    expect((await listStudentAttempts(mover, 1)).total).toBe(2);
    const counts = Object.fromEntries((await listClassesWithCounts()).map((c) => [c.id, c.students]));
    expect([counts[classX], counts[classY]]).toEqual([1, 2]);
  });

  it("refuses an unknown class, an unknown student, and the teacher's own account", async () => {
    const classId = await newClass();
    const student = await newStudent(classId);
    expect(await moveStudentToClass(student, 999999)).toContain("not found");
    expect(await moveStudentToClass(999999, classId)).toContain("not found");
    expect(await moveStudentToClass(adminId, classId)).toContain("not found");
    expect((await rows("SELECT class_id FROM users WHERE id = $1", [adminId]))[0].class_id).toBeNull();
    expect((await getStudentInfo(student))!.classId).toBe(classId); // unchanged
    expect(await getStudentInfo(adminId)).toBeNull(); // the student page never shows the teacher's account
  });

  it("lists a student's attempts newest first with how many answers need review", async () => {
    const s = await newStudent(await newClass());
    const first = await newAttempt(s, { doneAt: "2026-11-02T10:00:00Z" });
    await newAnswer(first, qid.velocity, { flagged: true });
    await newAnswer(first, qid.newton, { flagged: true });
    const second = await newAttempt(s, { status: "queued", total: null, max: null });
    await db.run("UPDATE attempts SET started_at = now() + interval '1 hour' WHERE id = $1", [second]);

    const list = await listStudentAttempts(s, 1);
    expect(list.rows.map((r) => [r.id, r.status, r.needsReview])).toEqual([[second, "queued", 0], [first, "done", 2]]);
    expect(list.total).toBe(2);
    expect((await listStudentAttempts(s, 9)).rows).toEqual([]);
  });
});

// --- 6. what a student can still see --------------------------------------------------------------------------------------

describe("what students see after a teacher changes a mark", () => {
  it("the student gets the new mark and feedback, never the original, the reason, the awarded points or the audit columns", async () => {
    const s = await newStudent(await newClass());
    const { attemptId, velocity } = await markedAttempt(s);
    await overrideAnswer({ answerId: velocity, markText: "3", feedbackText: "Teacher says well done", adminId });

    const results = (await getResultsForUser(attemptId, s))!;
    const mine = results.rows.find((r) => r.questionId === qid.velocity)!;
    expect(mine).toMatchObject({ mark: 3, markedBy: "teacher", feedback: "Teacher says well done", needsReview: false });
    const everything = JSON.stringify(results) + JSON.stringify(await listMyAttempts(s)) + JSON.stringify(await getMyProgress(s));
    expect(everything).not.toContain("AI feedback: good start"); // the original feedback
    expect(everything).not.toContain("Unsure about the vector point"); // the review reason
    expect(everything).not.toContain("Rate of change of displacement"); // awarded scheme point
    expect(everything).not.toMatch(/original|overridden|reviewed|reviewReason|awarded/i);
    expect(Object.keys(mine).sort()).toEqual(["answer", "blankCount", "feedback", "imageUrl", "items", "mark", "markedBy", "maxMarks", "needsReview", "options", "questionId", "text", "type"]);
  });
});

// --- 7. a student can never reach the teacher tools ----------------------------------------------------------------------------

const ROOT = path.resolve(__dirname, "..");
const files = (dir: string, match: RegExp): string[] =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? files(rel, match) : match.test(e.name) ? [rel] : [];
  });

// Every admin page and route. A new one that is missing here fails the test below, so it cannot be forgotten.
// (the pages and routes all have different parameter shapes, so the test calls them loosely)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PageModule = { default?: (...args: any[]) => Promise<unknown>; GET?: (...args: any[]) => Promise<unknown> };
const ADMIN_ENTRIES: Record<string, () => Promise<PageModule>> = {
  "app/admin/page.tsx": () => import("@/app/admin/page"),
  "app/admin/personalize/page.tsx": () => import("@/app/admin/personalize/page"),
  "app/admin/personalize/upload/route.ts": () => import("@/app/admin/personalize/upload/route"),
  "app/admin/classes/page.tsx": () => import("@/app/admin/classes/page"),
  "app/admin/classes/[id]/page.tsx": () => import("@/app/admin/classes/[id]/page"),
  "app/admin/classes/[id]/export/route.ts": () => import("@/app/admin/classes/[id]/export/route"),
  "app/admin/classes/[id]/print/page.tsx": () => import("@/app/admin/classes/[id]/print/page"),
  "app/admin/students/page.tsx": () => import("@/app/admin/students/page"),
  "app/admin/students/[id]/page.tsx": () => import("@/app/admin/students/[id]/page"),
  "app/admin/students/[id]/export/route.ts": () => import("@/app/admin/students/[id]/export/route"),
  "app/admin/subjects/page.tsx": () => import("@/app/admin/subjects/page"),
  "app/admin/review/page.tsx": () => import("@/app/admin/review/page"),
  "app/admin/attempts/[id]/page.tsx": () => import("@/app/admin/attempts/[id]/page"),
  "app/admin/check/page.tsx": () => import("@/app/admin/check/page"),
  "app/admin/check/[attemptId]/page.tsx": () => import("@/app/admin/check/[attemptId]/page"),
  "app/admin/questions/page.tsx": () => import("@/app/admin/questions/page"),
  "app/admin/questions/new/page.tsx": () => import("@/app/admin/questions/new/page"),
  "app/admin/questions/upload/page.tsx": () => import("@/app/admin/questions/upload/page"),
  "app/admin/questions/import-pack/page.tsx": () => import("@/app/admin/questions/import-pack/page"),
  "app/admin/questions/import-pack/upload/route.ts": () => import("@/app/admin/questions/import-pack/upload/route"),
  "app/admin/live/page.tsx": () => import("@/app/admin/live/page"),
  "app/admin/live/data/route.ts": () => import("@/app/admin/live/data/route"),
  "app/admin/questions/import-picture-mcq/page.tsx": () => import("@/app/admin/questions/import-picture-mcq/page"),
  "app/admin/questions/import-picture-mcq/upload/route.ts": () => import("@/app/admin/questions/import-picture-mcq/upload/route"),
  "app/admin/questions/photos/page.tsx": () => import("@/app/admin/questions/photos/page"),
  "app/admin/questions/photos/check/page.tsx": () => import("@/app/admin/questions/photos/check/page"),
  "app/admin/questions/photos/download/route.ts": () => import("@/app/admin/questions/photos/download/route"),
  "app/admin/questions/photos/read/route.ts": () => import("@/app/admin/questions/photos/read/route"),
  "app/admin/questions/text-versions/page.tsx": () => import("@/app/admin/questions/text-versions/page"),
  "app/admin/questions/text-versions/upload/route.ts": () => import("@/app/admin/questions/text-versions/upload/route"),
  "app/admin/teachers/page.tsx": () => import("@/app/admin/teachers/page"),
  "app/admin/outside/page.tsx": () => import("@/app/admin/outside/page"),
  "app/admin/questions/[id]/edit/page.tsx": () => import("@/app/admin/questions/[id]/edit/page"),
  "app/admin/questions/template/route.ts": () => import("@/app/admin/questions/template/route"),
  "app/admin/questions/[id]/scheme-image/route.ts": () => import("@/app/admin/questions/[id]/scheme-image/route"),
  "app/admin/books/page.tsx": () => import("@/app/admin/books/page"),
  "app/admin/books/new/page.tsx": () => import("@/app/admin/books/new/page"),
  "app/admin/books/[id]/edit/page.tsx": () => import("@/app/admin/books/[id]/edit/page"),
  "app/admin/books/upload/route.ts": () => import("@/app/admin/books/upload/route"),
};
const ADMIN_ACTIONS: Record<string, () => Promise<Record<string, unknown>>> = {
  "app/actions/books.ts": () => import("@/app/actions/books"),
  "app/actions/ai-suggest.ts": () => import("@/app/actions/ai-suggest"),
  "app/actions/checking.ts": () => import("@/app/actions/checking"),
  "app/actions/classes.ts": () => import("@/app/actions/classes"),
  "app/actions/personalize.ts": () => import("@/app/actions/personalize"),
  "app/actions/avatars.ts": () => import("@/app/actions/avatars"),
  "app/actions/questions.ts": () => import("@/app/actions/questions"),
  "app/actions/question-owners.ts": () => import("@/app/actions/question-owners"),
  "app/actions/photo-drafts.ts": () => import("@/app/actions/photo-drafts"),
  "app/actions/question-retire.ts": () => import("@/app/actions/question-retire"),
  "app/actions/review.ts": () => import("@/app/actions/review"),
  "app/actions/students.ts": () => import("@/app/actions/students"),
  "app/actions/subjects.ts": () => import("@/app/actions/subjects"),
  "app/actions/teachers.ts": () => import("@/app/actions/teachers"),
  "app/actions/outside.ts": () => import("@/app/actions/outside"),
  "app/actions/topical.ts": () => import("@/app/actions/topical"),
};
const props = (id = "1") => ({ params: Promise.resolve({ id, attemptId: id }), searchParams: Promise.resolve({}) });
const entryFn = (mod: PageModule) => (mod.default ?? mod.GET) as (a: unknown, b: unknown) => Promise<unknown>;

describe("a student cannot open any admin page or call any admin action", () => {
  it("the lists above cover every admin page, route and admin action file", () => {
    expect(Object.keys(ADMIN_ENTRIES).sort()).toEqual(files("app/admin", /^(page\.tsx|route\.ts)$/).sort());
    const actionFiles = files("app/actions", /\.ts$/).filter((f) => /requireAdmin|requireStaff/.test(fs.readFileSync(path.join(ROOT, f), "utf8")));
    expect(Object.keys(ADMIN_ACTIONS).sort()).toEqual(actionFiles.sort());
  });

  it("every admin page and route turns a student away (requireAdmin runs before anything else)", async () => {
    session.role = "student";
    for (const [file, load] of Object.entries(ADMIN_ENTRIES)) {
      const fn = entryFn(await load());
      const request = file.endsWith("route.ts") ? new Request("http://localhost/x") : props();
      await expect(fn(request, props()), file).rejects.toThrow("REDIRECTED_AWAY");
    }
  });

  it("every admin server action turns a student away and changes nothing", async () => {
    const s = await newStudent(await newClass());
    const other = await newClass();
    const { velocity, attemptId } = await markedAttempt(s);
    const form = new FormData();
    for (const [k, v] of Object.entries({ answer_id: String(velocity), mark: "0", feedback: "hacked", student_id: String(s), class_id: String(other), id: "1", name: "Hacked", subject_id: "1" })) form.set(k, v);

    session.role = "student";
    let called = 0;
    for (const [file, load] of Object.entries(ADMIN_ACTIONS)) {
      for (const [name, fn] of Object.entries(await load())) {
        if (typeof fn !== "function") continue;
        called++;
        await expect((fn as (a: unknown, b: FormData) => Promise<unknown>)({}, form), `${file} ${name}`).rejects.toThrow("REDIRECTED_AWAY");
      }
    }
    expect(called).toBeGreaterThanOrEqual(10);

    // Nothing changed: the mark, the flag, the class and the totals are exactly as before.
    expect(await answerRow(velocity)).toMatchObject({ mark: 2, feedback: "AI feedback: good start", marked_by: "ai", needs_review: true, overridden_at: null });
    expect((await rows("SELECT class_id FROM users WHERE id = $1", [s]))[0].class_id).not.toBe(other);
    expect((await attemptRow(attemptId)).total_mark).toBe(6);
  });

  it("the teacher can use the new pages and actions", async () => {
    const classId = await newClass();
    const s = await newStudent(classId, "Visible Student");
    const { attemptId, velocity } = await markedAttempt(s);
    const { default: ClassPage } = await import("@/app/admin/classes/[id]/page");
    const { default: StudentPage } = await import("@/app/admin/students/[id]/page");
    const { default: AttemptPage } = await import("@/app/admin/attempts/[id]/page");
    const { default: ReviewPage } = await import("@/app/admin/review/page");
    const { default: AdminPage } = await import("@/app/admin/page");
    const render = (page: unknown, id: number) => (page as (p: unknown) => Promise<unknown>)(props(String(id)));
    await expect(render(ClassPage, classId)).resolves.toBeTruthy();
    await expect(render(StudentPage, s)).resolves.toBeTruthy();
    await expect(render(AttemptPage, attemptId)).resolves.toBeTruthy();
    await expect(render(ReviewPage, 0)).resolves.toBeTruthy();
    await expect(render(AdminPage, 0)).resolves.toBeTruthy();
    // Unknown ids are "not found", not a crash.
    for (const [page, id] of [[ClassPage, 999999], [StudentPage, 999999], [StudentPage, adminId], [AttemptPage, 999999]] as const) {
      await expect(render(page, id)).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    }

    const { overrideMarkAction } = await import("@/app/actions/review");
    const { moveStudentAction } = await import("@/app/actions/students");
    const form = new FormData();
    form.set("answer_id", String(velocity));
    form.set("mark", "2.5");
    expect(await overrideMarkAction({}, form)).toMatchObject({ error: expect.stringContaining("whole number") });
    form.set("mark", "3");
    expect(await overrideMarkAction({}, form)).toMatchObject({ done: expect.any(String) });
    expect((await answerRow(velocity)).marked_by).toBe("teacher");

    const target = await newClass();
    const move = new FormData();
    move.set("student_id", String(s));
    move.set("class_id", String(target));
    expect(await moveStudentAction({}, move)).toMatchObject({ done: expect.any(String) });
    expect((await getStudentInfo(s))!.classId).toBe(target);
    move.set("class_id", "0");
    expect(await moveStudentAction({}, move)).toMatchObject({ error: expect.any(String) });
  });
});
