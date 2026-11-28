// The WHOLE pipeline end to end, on an in-memory database with a fake AI (nothing real is touched):
// teacher imports questions -> student starts, autosaves, finishes -> the AI worker marks -> the AI flags one answer ->
// the teacher overrides it -> the student sees the result. And: restarts and crashes lose nothing.
//
// Everything a student's browser could receive along the way is collected and searched for scheme wording,
// awarded points, review reasons and the teacher's audit trail. None may appear.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { memoryDb } from "./helpers/pglite";
import { finishAttemptAction, saveAnswerAction, startTestAction } from "@/app/actions/attempts";
import { GET as statusRoute } from "@/app/api/attempts/[id]/status/route";
import { createSubject } from "@/lib/admin/subjects";
import { importQuestions } from "@/lib/admin/questions";
import { overrideAnswer } from "@/lib/admin/review";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import type { Marker, MarkingJob } from "@/lib/marking/ai-marker";
import { createWorker } from "@/lib/marking/worker";
import { getSubjectWithTopics, listSubjectCards } from "@/lib/student/catalog";
import { getMyProgress } from "@/lib/student/progress";
import { getResultsForUser, getTestForUser, listMyAttempts } from "@/lib/student/attempts";

// Teacher-only wording. If any of it shows up in what a student receives, the test fails.
const POINT_A = "SCHEMEPOINT-alpha-91c2";
const POINT_B = "SCHEMEPOINT-beta-91c2";
const ACCEPTED = "ACCEPTEDANSWER-91c2";
const AI_REASON = "REVIEWREASON-91c2";
const TEACHER_ORIGINAL = "ORIGINALFEEDBACK-91c2";

const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer",
  `Binary,AS,long,Explain why computers use binary.,3,"${POINT_A}\n${POINT_B}",,`,
  `Binary,AS,long,Describe how text is stored.,2,"${POINT_A} again\n${POINT_B} again",,`,
  `Binary,AS,short,How many bits are in a byte?,1,,,"8\n${ACCEPTED}"`,
  'Binary,AS,mcq,Which is base 16?,1,,"Binary\nDenary\nHexadecimal\nOctal",C',
].join("\n");

let db: Awaited<ReturnType<typeof memoryDb>>;
let classId: number;
let subjectId: number;
let topicId: number;
let adminId: number;
let counter = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const asStudent = (id: number) => void (auth.user = { id, role: "student" });
const qid = async (prefix: string) => (await rows("SELECT id FROM questions WHERE text LIKE $1", [`${prefix}%`]))[0].id as number;

async function newStudent(): Promise<number> {
  counter++;
  return (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, 'x', 'student', $3) RETURNING id", [`p${counter}@example.com`, `Pipeline ${counter}`, classId]))[0].id as number;
}

/** A fake AI. `handler` may override a reply. By default every written answer gets 1 mark and names the first scheme point. */
function fakeAi(handler?: (job: MarkingJob, n: number) => unknown): Marker & { calls: MarkingJob[] } {
  const calls: MarkingJob[] = [];
  return {
    calls,
    async mark(job) {
      calls.push(job);
      const custom = handler?.(job, calls.length);
      if (custom !== undefined) return custom as Awaited<ReturnType<Marker["mark"]>>;
      return { raw: { awarded_points: [job.schemePoints?.[0] ?? "x"], mark: 1, feedback: "Reasonable answer.", needs_review: false, review_reason: "" }, usage: { inputTokens: 50, outputTokens: 10 } } as Awaited<ReturnType<Marker["mark"]>>;
    },
  };
}
const worker = (marker: Marker, id = "w1") => createWorker({ marker, workerId: id, paceMs: 0, sleep: async () => {} });

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  adminId = (await rows("INSERT INTO users (email, name, password_hash, role) VALUES ('teacher@example.com', 'Teacher', 'x', 'admin') RETURNING id"))[0].id as number;
  await createSubject("Computer Science");
  subjectId = (await rows("SELECT id FROM subjects"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Computer Science");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, await testAdmin()); // the teacher's CSV upload
  topicId = (await rows("SELECT id FROM topics WHERE name = 'Binary'"))[0].id as number;
});

beforeEach(async () => {
  await db.run("DELETE FROM attempts");
  await db.run("DELETE FROM ai_usage");
  auth.user = null;
});

/** Start a test as the student through the real Start action, answer everything, press Finish (real actions). */
async function takeTest(student: number, answers: Record<string, string> = {}) {
  asStudent(student);
  const form = new FormData();
  form.set("topic_id", String(topicId));
  form.set("subject_id", String(subjectId));
  form.set("level", "AS");
  const redirected = await startTestAction(form).then(() => "", (e: Error) => e.message);
  const attemptId = Number(/REDIRECT:\/test\/(\d+)/.exec(redirected)?.[1]);
  expect(attemptId).toBeGreaterThan(0);
  const all: Record<string, string> = { "Explain why": "Because transistors have two states.", "Describe how": "Each letter has a number code.", "How many bits": "8", "Which is base": "2", ...answers };
  let seq = 1;
  for (const [prefix, text] of Object.entries(all)) {
    expect(await saveAnswerAction(attemptId, await qid(prefix), text, seq++)).toEqual({ ok: true });
  }
  const finished = await finishAttemptAction(attemptId);
  expect(finished).toEqual({ ok: true, path: `/test/${attemptId}/results` });
  return attemptId;
}
const statusOf = async (attemptId: number) => (await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(attemptId) }) })).json();
const attemptRow = async (id: number) => (await rows("SELECT status, total_mark, max_total, locked_by FROM attempts WHERE id = $1", [id]))[0];

describe("the whole journey", () => {
  it("teacher's questions -> student test -> AI marking -> flagged answer -> teacher override -> student result; no secret ever reaches the student", async () => {
    const student = await newStudent();
    const seenByStudent: unknown[] = [];
    asStudent(student);
    seenByStudent.push(await listSubjectCards(), await getSubjectWithTopics(subjectId));

    const attemptId = await takeTest(student);
    seenByStudent.push(await getTestForUser(attemptId, student));

    // Instantly after Finish: the short and multiple choice answers are marked by code, the written ones wait.
    let results = (await getResultsForUser(attemptId, student))!;
    seenByStudent.push(results, await statusOf(attemptId));
    expect(results.attempt.status).toBe("queued");
    expect(results.rows.filter((r) => r.mark !== null).map((r) => [r.type, r.mark, r.markedBy]).sort()).toEqual([["mcq", 1, "code"], ["short", 1, "code"]]);
    expect(await statusOf(attemptId)).toEqual({ status: "queued" });

    // The AI marks the two written answers. For the first it gives too many marks and is unsure: capped at 3 and flagged.
    const ai = fakeAi((job) =>
      job.questionText.startsWith("Explain")
        ? { raw: { awarded_points: [POINT_A], mark: 9, feedback: "Nice use of the first point.", needs_review: true, review_reason: AI_REASON }, usage: { inputTokens: 80, outputTokens: 20 } }
        : undefined,
    );
    expect(await worker(ai).tick()).toBe("worked");
    expect(ai.calls).toHaveLength(2); // only the written answers went to the AI
    expect(ai.calls[0].schemePoints).toEqual([POINT_A, POINT_B]); // the AI sees the scheme; the student never does

    results = (await getResultsForUser(attemptId, student))!;
    seenByStudent.push(results, await statusOf(attemptId), await listMyAttempts(student), await getMyProgress(student));
    expect(results.attempt).toMatchObject({ status: "done", totalMark: 3 + 1 + 1 + 1, maxTotal: 7 });
    const flagged = results.rows.find((r) => r.text.startsWith("Explain"))!;
    expect(flagged).toMatchObject({ mark: 3, markedBy: "ai", needsReview: true }); // capped to the maximum, shown as provisional
    expect((await getMyProgress(student)).points[0].provisional).toBe(true);

    // The teacher looks at it and changes the mark (keeping the AI's original on record).
    const answerId = (await rows("SELECT id FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, await qid("Explain why")]))[0].id as number;
    await db.run("UPDATE answers SET feedback = $2 WHERE id = $1", [answerId, TEACHER_ORIGINAL]);
    expect(await overrideAnswer({ answerId, markText: "2", feedbackText: "Only one point was clearly made.", adminId })).toEqual({ ok: true, attemptId });

    asStudent(student);
    results = (await getResultsForUser(attemptId, student))!;
    seenByStudent.push(results, await statusOf(attemptId), await listMyAttempts(student), await getMyProgress(student));
    expect(results.attempt).toMatchObject({ status: "done", totalMark: 5 }); // 6 before, minus the one mark the teacher took off
    expect(results.rows.find((r) => r.text.startsWith("Explain"))).toMatchObject({ mark: 2, markedBy: "teacher", needsReview: false, feedback: "Only one point was clearly made." });
    expect((await getMyProgress(student)).points[0]).toMatchObject({ percent: 71, provisional: false });

    // The worker running again changes nothing (the override is final).
    await worker(fakeAi()).tick();
    expect((await getResultsForUser(attemptId, student))!.rows.find((r) => r.text.startsWith("Explain"))).toMatchObject({ mark: 2, markedBy: "teacher" });

    // Everything the student received, all stages together: no scheme, no awarded points, no reasons, no audit trail.
    const everything = JSON.stringify(seenByStudent);
    for (const secret of [POINT_A, POINT_B, ACCEPTED, AI_REASON, TEACHER_ORIGINAL]) expect(everything, secret).not.toContain(secret);
    expect(everything).not.toMatch(/awarded|reviewReason|review_reason|original|overridden|accepted_answers|correct_option|mark_scheme/i);
    expect(everything.length).toBeGreaterThan(1000); // (it really did collect a lot)
  });

  it("a student cannot reach another student's test through the actions or the status route", async () => {
    const owner = await newStudent();
    const other = await newStudent();
    const attemptId = await takeTest(owner);
    asStudent(other);
    expect(await saveAnswerAction(attemptId, await qid("Explain why"), "hacked", 99)).toEqual({ ok: false, reason: "not_found" });
    expect(await finishAttemptAction(attemptId)).toEqual({ ok: false, error: "Unknown test." });
    expect((await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(attemptId) }) })).status).toBe(404);
    expect(await getResultsForUser(attemptId, other)).toBeNull();
  });
});

describe("restarts and crashes lose nothing", () => {
  it("three tests wait; the server restarts after the first; the fresh worker marks the other two, oldest first", async () => {
    const attempts: number[] = [];
    for (let i = 0; i < 3; i++) attempts.push(await takeTest(await newStudent()));
    expect((await rows("SELECT count(*)::int AS n FROM attempts WHERE status = 'queued'"))[0].n).toBe(3);

    const first = fakeAi();
    await worker(first, "before-restart").tick(); // marks ONE attempt, then the server goes down
    expect((await attemptRow(attempts[0])).status).toBe("done");
    expect([(await attemptRow(attempts[1])).status, (await attemptRow(attempts[2])).status]).toEqual(["queued", "queued"]);

    const second = fakeAi(); // a brand new worker with a new id (the server started again)
    const restarted = worker(second, "after-restart");
    expect(await restarted.tick()).toBe("worked");
    expect((await attemptRow(attempts[1])).status).toBe("done");
    expect((await attemptRow(attempts[2])).status).toBe("queued"); // one at a time, in order
    expect(await restarted.tick()).toBe("worked");
    expect(await restarted.tick()).toBe("idle");
    for (const id of attempts) expect(await attemptRow(id), `attempt ${id}`).toMatchObject({ status: "done", total_mark: 4, max_total: 7, locked_by: null });
    expect(first.calls.length + second.calls.length).toBe(6); // 2 written answers x 3 tests: no answer was marked twice
  });

  it("the server died AFTER saving the last mark but BEFORE adding up: the next worker finishes it without calling the AI", async () => {
    const student = await newStudent();
    const attemptId = await takeTest(student);
    // mark both written answers as the dead worker did, then leave the attempt locked by it, lock expired
    await rows("UPDATE answers SET mark = 2, marked_by = 'ai', feedback = 'marked before the crash' WHERE attempt_id = $1 AND mark IS NULL RETURNING id", [attemptId]);
    await db.run("UPDATE attempts SET status = 'marking', locked_by = 'dead-worker', locked_until = now() - interval '1 minute' WHERE id = $1", [attemptId]);

    const ai = fakeAi();
    expect(await worker(ai, "new-worker").tick()).toBe("worked");
    expect(ai.calls).toHaveLength(0); // nothing was left to mark
    expect(await attemptRow(attemptId)).toMatchObject({ status: "done", total_mark: 2 + 2 + 1 + 1, max_total: 7, locked_by: null });
    expect((await rows("SELECT feedback FROM answers WHERE attempt_id = $1 AND feedback IS NOT NULL", [attemptId])).every((r) => r.feedback === "marked before the crash")).toBe(true);
  });

  it("while the dead worker's lock has not expired nobody else touches the test; once it expires the test is picked up", async () => {
    const attemptId = await takeTest(await newStudent());
    await db.run("UPDATE attempts SET status = 'marking', locked_by = 'maybe-alive', locked_until = now() + interval '4 minutes' WHERE id = $1", [attemptId]);
    const ai = fakeAi();
    expect(await worker(ai, "other").tick()).toBe("idle");
    expect(ai.calls).toHaveLength(0);

    await db.run("UPDATE attempts SET locked_until = now() - interval '1 second' WHERE id = $1", [attemptId]);
    expect(await worker(ai, "other").tick()).toBe("worked");
    expect((await attemptRow(attemptId)).status).toBe("done");
    expect(ai.calls).toHaveLength(2);
  });

  it("a student's autosaved answers survive too: they are in the database the moment they are saved", async () => {
    const student = await newStudent();
    asStudent(student);
    const form = new FormData();
    form.set("topic_id", String(topicId));
    form.set("subject_id", String(subjectId));
    form.set("level", "AS");
    const attemptId = Number(/\/test\/(\d+)/.exec(await startTestAction(form).then(() => "", (e: Error) => e.message))?.[1]);
    await saveAnswerAction(attemptId, await qid("Explain why"), "half-written answer", 1);
    // "the server restarts": nothing is held in memory, the test page just reads the database again
    const page = (await getTestForUser(attemptId, student))!;
    expect(page.questions.find((q) => q.text.startsWith("Explain"))!.answer).toBe("half-written answer");
    expect(page.attempt.status).toBe("in_progress");
  });
});
