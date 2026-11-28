// The marking queue and worker, tested against an in-memory Postgres (tests/helpers/pglite.ts) with a
// FAKE AI. The real Neon database and the real Anthropic API are never touched.
//
// Attempts are queued through the real Phase 3 flow (start, save answers, finish), then the real
// worker code runs with a fake marker that can succeed, fail, rate limit, return junk, and so on.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());

import { memoryDb } from "./helpers/pglite";
import { GET as healthRoute } from "@/app/api/health/route";
import { createSubject } from "@/lib/admin/subjects";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { importTopicalPack } from "@/lib/admin/topical-import";
import { parseTopicalPack } from "@/lib/admin/topical-pack";
import { finishAttempt } from "@/lib/marking/finish";
import { AiRefusalError, InvalidAiOutputError } from "@/lib/marking/ai-errors";
import type { Marker, MarkingJob } from "@/lib/marking/ai-marker";
import { saveMark } from "@/lib/marking/queue";
import { createWorker, startMarkingWorker } from "@/lib/marking/worker";
import { getMarkingState, setMarkingState } from "@/lib/marking-status";
import { getResultsForUser, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";

// --- test data ----------------------------------------------------------------------------------------
const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer",
  'Mixed,AS,long,Define velocity.,3,"Rate of change of displacement\nIt is a vector\nSpeed is a scalar",,',
  "Mixed,AS,long,State Newton's first law.,2,\"An object stays at rest\nOr moves at constant velocity\",,",
  "Mixed,AS,short,SI unit of force?,1,,,newton",
  'Mixed,AS,mcq,Which quantity is a scalar?,1,,"Velocity\nDisplacement\nSpeed\nAcceleration",C',
].join("\n");

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const fakePng = (filler: number) => Buffer.concat([SIG, Buffer.alloc(300, filler)]);
const pngQuestion = (id: string, src: string, qf: number, sf: number) => ({
  id, n: 1, src, code: "x", oq: 1, parts: [{ l: "(a)", m: 2 }], q: [fakePng(qf).toString("base64"), 1, 1], ms: [fakePng(sf).toString("base64"), 1, 1],
});
const PACK = `<html><script id="data" type="application/json">${JSON.stringify({
  chapters: [{ n: "1", name: "C", subs: [{ code: "1.1", name: "Pictures", qs: [pngQuestion("a", "May/June 2021 · Paper 11 · Question 1", 11, 91), pngQuestion("b", "Oct/Nov 2021 · Paper 12 · Question 2", 12, 92)] }] }],
})}</script></html>`;

let db: Awaited<ReturnType<typeof memoryDb>>;
let classId: number;
let counter = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;

const apiError = (status: number, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`api error ${status}`), { status, headers: new Headers(headers) });

type Handler = (job: MarkingJob, callNumber: number) => unknown;
/** A fake AI. By default it awards 1 mark for the first scheme point. Pass a handler to misbehave. */
function fakeMarker(handler?: Handler): Marker & { calls: MarkingJob[] } {
  const calls: MarkingJob[] = [];
  return {
    calls,
    async mark(job) {
      calls.push(job);
      const out = handler ? await handler(job, calls.length) : undefined;
      if (out !== undefined) return out as Awaited<ReturnType<Marker["mark"]>>;
      return {
        raw: { awarded_points: [job.schemePoints?.[0] ?? "row 1"], mark: 1, feedback: "Good effort.", needs_review: false, review_reason: "" },
        usage: { inputTokens: 100, outputTokens: 20 },
      };
    },
  };
}
const valid = (over: Record<string, unknown> = {}) => ({
  raw: { awarded_points: ["Rate of change of displacement"], mark: 1, feedback: "ok", needs_review: false, review_reason: "", ...over },
  usage: { inputTokens: 100, outputTokens: 20 },
});

const makeWorker = (marker: Marker, extra: Record<string, unknown> = {}) =>
  createWorker({ marker, workerId: "w1", paceMs: 0, sleep: async () => {}, ...extra });

async function newStudent(): Promise<number> {
  counter++;
  return (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, 'x', 'student', $3) RETURNING id", [`s${counter}@example.com`, `S${counter}`, classId]))[0].id as number;
}
const topicId = async (name: string) => (await rows("SELECT id FROM topics WHERE name = $1", [name]))[0].id as number;
const questionId = async (prefix: string) => (await rows("SELECT id FROM questions WHERE text LIKE $1", [`${prefix}%`]))[0].id as number;

/** Start a test, answer some questions by their text, press Finish: the attempt is now in the queue. */
async function queuedAttempt(topic: string, answers: Record<string, string>) {
  const student = await newStudent();
  const started = await startOrResumeAttempt(student, await topicId(topic), "AS");
  if (!started.ok) throw new Error("no attempt");
  for (const [prefix, text] of Object.entries(answers)) {
    expect(await saveAnswer(student, started.attemptId, await questionId(prefix), text)).toBe("saved");
  }
  await finishAttempt(started.attemptId, student);
  return { attemptId: started.attemptId, student };
}
const MIXED_ANSWERS = { "Define velocity.": "Velocity is speed with direction.", "State Newton's": "Things keep moving unless pushed.", "SI unit": "newton", "Which quantity": "2" };

const attemptRow = async (id: number) => (await rows("SELECT status, total_mark, max_total, locked_by, retry_after, last_error, (retry_after - now()) AS wait FROM attempts WHERE id = $1", [id]))[0];
const secondsUntilRetry = async (id: number) => ((await rows("SELECT EXTRACT(EPOCH FROM (retry_after - now()))::int AS s FROM attempts WHERE id = $1", [id]))[0].s as number);
const answerRows = async (attemptId: number) =>
  rows(`SELECT q.text, ans.mark, ans.marked_by, ans.awarded_points, ans.feedback, ans.needs_review, ans.review_reason
          FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY q.id`, [attemptId]);

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  await createSubject("Computer Science");
  const subjectId = (await rows("SELECT id FROM subjects"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Computer Science");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, await testAdmin());
  await importTopicalPack(subjectId, "AS", parseTopicalPack(PACK).questions, (await testAdmin()).id);
  // A written question with NO mark scheme at all (cannot be created through the upload; made directly here).
  const t = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'NoScheme') RETURNING id", [subjectId]))[0].id;
  const q = (await rows("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1, 'AS', 'long', 'A question nobody wrote a scheme for.', 2) RETURNING id", [t]))[0].id;
  await db.run("INSERT INTO mark_schemes (question_id) VALUES ($1)", [q]);
});

beforeEach(async () => {
  // Every test starts with an empty queue, an empty usage table and an "off" worker state.
  await db.run("UPDATE attempts SET status = 'done' WHERE status IN ('queued', 'marking')");
  await db.run("DELETE FROM ai_usage");
  setMarkingState({ mode: "off", reason: null, pausedUntil: 0 });
});

describe("marking a finished test", () => {
  it("marks the written answers with the AI, adds everything up and finishes the attempt", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    expect((await attemptRow(attemptId)).status).toBe("queued"); // waiting, as Phase 3 left it
    const marker = fakeMarker();

    expect(await makeWorker(marker).tick()).toBe("worked");

    const attempt = await attemptRow(attemptId);
    expect(attempt).toMatchObject({ status: "done", total_mark: 4, max_total: 7, locked_by: null }); // 1 short + 1 mcq (code) + 1 + 1 (AI)
    const answers = await answerRows(attemptId);
    expect(answers.map((a) => [String(a.text).slice(0, 12), a.mark, a.marked_by])).toEqual([
      ["Define veloc", 1, "ai"],
      ["State Newton", 1, "ai"],
      ["SI unit of f", 1, "code"],
      ["Which quanti", 1, "code"],
    ]);
    expect(answers[0]).toMatchObject({ awarded_points: ["Rate of change of displacement"], feedback: "Good effort.", needs_review: false });

    // Only the two WRITTEN answers went to the AI, each with its question, scheme and the student's words.
    expect(marker.calls).toHaveLength(2);
    expect(marker.calls[0]).toMatchObject({
      questionText: "Define velocity.",
      maxMarks: 3,
      schemePoints: ["Rate of change of displacement", "It is a vector", "Speed is a scalar"],
      answerText: "Velocity is speed with direction.",
      questionImage: null,
      schemeImage: null,
    });
    expect(await makeWorker(marker).tick()).toBe("idle"); // nothing left
  });

  it("counts the tokens and requests in today's usage row", async () => {
    await queuedAttempt("Mixed", MIXED_ANSWERS);
    await makeWorker(fakeMarker()).tick();
    expect(await rows("SELECT input_tokens::int AS i, output_tokens::int AS o, requests FROM ai_usage")).toEqual([{ i: 200, o: 40, requests: 2 }]);
  });

  it("a picture question: the question picture and the scheme picture go to the AI; there are no text points", async () => {
    const { attemptId } = await queuedAttempt("1.1 Pictures", { "May/June 2021": "(a) my answer" });
    const marker = fakeMarker();
    await makeWorker(marker).tick();
    expect(marker.calls).toHaveLength(1);
    expect(marker.calls[0].schemePoints).toBeNull();
    expect(marker.calls[0].questionImage?.equals(fakePng(11))).toBe(true);
    expect(marker.calls[0].schemeImage?.equals(fakePng(91))).toBe(true); // the scheme, not the question
    expect((await attemptRow(attemptId)).status).toBe("done");
  });

  it("takes ONE attempt at a time, the oldest first", async () => {
    const first = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const second = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const worker = makeWorker(fakeMarker());
    await worker.tick();
    expect((await attemptRow(first.attemptId)).status).toBe("done");
    expect((await attemptRow(second.attemptId)).status).toBe("queued");
    await worker.tick();
    expect((await attemptRow(second.attemptId)).status).toBe("done");
  });

  it("two workers at once never mark the same attempt twice", async () => {
    await queuedAttempt("Mixed", MIXED_ANSWERS);
    const marker = fakeMarker();
    const results = await Promise.all([createWorker({ marker, workerId: "wA", paceMs: 0, sleep: async () => {} }).tick(), createWorker({ marker, workerId: "wB", paceMs: 0, sleep: async () => {} }).tick()]);
    expect(results.sort()).toEqual(["idle", "worked"]);
    expect(marker.calls).toHaveLength(2); // one call per written answer, not four
  });

  it("an attempt with only blank written answers needs no AI at all (it was finished by code)", async () => {
    const { attemptId } = await queuedAttempt("Mixed", { "SI unit": "newton" });
    expect((await attemptRow(attemptId)).status).toBe("done");
    const marker = fakeMarker();
    expect(await makeWorker(marker).tick()).toBe("idle");
    expect(marker.calls).toHaveLength(0);
  });
});

describe("the mark is only ever trusted after checking", () => {
  it("caps a mark above the maximum and flags it for the teacher", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    await makeWorker(fakeMarker(() => valid({ mark: 99, awarded_points: ["It is a vector"] }))).tick();
    const [first] = await answerRows(attemptId);
    expect(first.mark).toBe(3); // the maximum of that question, not 99
    expect(first.needs_review).toBe(true);
    expect(first.review_reason).toContain("capped");
    expect((await attemptRow(attemptId)).status).toBe("done");
  });

  it("a reply that is not usable is asked for ONE more time", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const marker = fakeMarker((_job, n) => (n === 1 ? { raw: { mark: "lots" }, usage: { inputTokens: 5, outputTokens: 5 } } : undefined));
    await makeWorker(marker).tick();
    expect(marker.calls).toHaveLength(3); // answer 1 twice, answer 2 once
    expect((await answerRows(attemptId))[0]).toMatchObject({ mark: 1, needs_review: false });
  });

  it("a reply that stays unusable (or has no tool call) sends the answer to the teacher with 0, and the attempt still finishes", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const marker = fakeMarker((job) => {
      if (job.questionText.startsWith("Define")) throw new InvalidAiOutputError("no tool call");
      return { raw: { nonsense: true }, usage: { inputTokens: 1, outputTokens: 1 } };
    });
    await makeWorker(marker).tick();
    const [a, b] = await answerRows(attemptId);
    expect(a).toMatchObject({ mark: 0, needs_review: true, marked_by: "ai" });
    expect(b).toMatchObject({ mark: 0, needs_review: true });
    expect(a.feedback).toContain("could not be marked automatically");
    expect((await attemptRow(attemptId)).status).toBe("done");
  });

  it("a refusal flags that answer and the worker carries on with the next", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const marker = fakeMarker((_job, n) => {
      if (n === 1) throw new AiRefusalError("no");
      return undefined;
    });
    await makeWorker(marker).tick();
    const [a, b] = await answerRows(attemptId);
    expect(a).toMatchObject({ mark: 0, needs_review: true });
    expect(a.review_reason).toContain("declined");
    expect(b).toMatchObject({ mark: 1, needs_review: false });
  });

  it("a question with no mark scheme at all is flagged for the teacher without asking the AI", async () => {
    const student = await newStudent();
    const started = await startOrResumeAttempt(student, await topicId("NoScheme"), "AS");
    if (!started.ok) throw new Error("no attempt");
    await saveAnswer(student, started.attemptId, await questionId("A question nobody"), "My answer");
    await finishAttempt(started.attemptId, student);
    const marker = fakeMarker();
    await makeWorker(marker).tick();
    expect(marker.calls).toHaveLength(0);
    expect((await answerRows(started.attemptId))[0]).toMatchObject({ mark: 0, needs_review: true, review_reason: "this question has no mark scheme" });
    expect((await attemptRow(started.attemptId)).status).toBe("done");
  });

  it("a saved mark is never overwritten", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    await makeWorker(fakeMarker()).tick();
    const [first] = await answerRows(attemptId);
    const answerId = (await rows("SELECT ans.id FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 AND q.text LIKE 'Define%'", [attemptId]))[0].id as number;
    await saveMark(answerId, { mark: 0, awardedPoints: [], feedback: "changed", needsReview: false, reviewReason: null });
    expect((await answerRows(attemptId))[0]).toMatchObject({ mark: first.mark, feedback: first.feedback });
  });
});

describe("when the AI service has trouble, nothing is lost", () => {
  it("rate limit: waits as long as retry-after says, keeps the attempt in the queue, then finishes it", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    let limited = true;
    const marker = fakeMarker((_job, n) => {
      if (n === 2 && limited) throw apiError(429, { "retry-after": "7" }); // the 2nd written answer is rate limited
      return undefined;
    });
    const worker = makeWorker(marker);

    expect(await worker.tick()).toBe("paused");
    expect(getMarkingState().mode).toBe("paused");
    const waiting = await attemptRow(attemptId);
    expect(waiting).toMatchObject({ status: "queued", locked_by: null, last_error: "rate limited" });
    expect(await secondsUntilRetry(attemptId)).toBeGreaterThanOrEqual(5);
    expect(await secondsUntilRetry(attemptId)).toBeLessThanOrEqual(8);
    expect((await answerRows(attemptId))[0]).toMatchObject({ mark: 1, marked_by: "ai" }); // the first answer's mark was SAVED

    expect(await worker.tick()).toBe("idle"); // not before the wait is over
    limited = false;
    await db.run("UPDATE attempts SET retry_after = now() - interval '1 second' WHERE id = $1", [attemptId]);
    expect(await worker.tick()).toBe("worked");
    expect((await attemptRow(attemptId)).status).toBe("done");
    expect(marker.calls).toHaveLength(3); // answer 1 once, answer 2 twice: the first answer was NOT marked again
  });

  it("network trouble: backs off 5 s, then 10 s, and succeeds when the network is back", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    let down = 2;
    const marker = fakeMarker(() => {
      if (down-- > 0) throw new TypeError("fetch failed"); // no HTTP status: the request never got an answer
      return undefined;
    });
    const worker = makeWorker(marker);
    const clear = () => db.run("UPDATE attempts SET retry_after = NULL WHERE id = $1", [attemptId]);

    expect(await worker.tick()).toBe("paused");
    expect(await secondsUntilRetry(attemptId)).toBeGreaterThanOrEqual(3);
    expect(await secondsUntilRetry(attemptId)).toBeLessThanOrEqual(5);
    expect((await attemptRow(attemptId)).last_error).toContain("fetch failed");
    await clear();
    expect(await worker.tick()).toBe("paused");
    expect(await secondsUntilRetry(attemptId)).toBeGreaterThanOrEqual(8); // doubled
    expect(await secondsUntilRetry(attemptId)).toBeLessThanOrEqual(10);
    await clear();
    expect(await worker.tick()).toBe("worked");
    expect((await attemptRow(attemptId)).status).toBe("done");
  });

  it("an invalid API key STOPS the worker, says so loudly, and leaves the attempt safely queued", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const shout = vi.spyOn(console, "error").mockImplementation(() => {});
    const marker = fakeMarker(() => {
      throw apiError(401);
    });
    const worker = makeWorker(marker);

    expect(await worker.tick()).toBe("stopped");
    expect(getMarkingState()).toMatchObject({ mode: "stopped" });
    expect(shout.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/MARKING IS STOPPED.*API key was rejected/);
    expect(await attemptRow(attemptId)).toMatchObject({ status: "queued", locked_by: null, retry_after: null });
    expect((await answerRows(attemptId))[0].mark).toBeNull(); // nobody was marked 0 because of a bad key

    const callsBefore = marker.calls.length;
    expect(await worker.tick()).toBe("stopped"); // stays stopped: no more calls to the AI
    expect(marker.calls).toHaveLength(callsBefore);
    worker.stop();
    shout.mockRestore();
  });

  it("an API 400 on an answer flags it for the teacher without stopping marking for everyone else", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const worker = makeWorker(
      fakeMarker(() => {
        throw apiError(400);
      }),
    );
    expect(await worker.tick()).toBe("worked");
    const [a, b] = await answerRows(attemptId);
    expect(a).toMatchObject({ mark: 0, needs_review: true });
    expect(b).toMatchObject({ mark: 0, needs_review: true });
    expect((await attemptRow(attemptId)).status).toBe("done");
    worker.stop();
  });

  it("a request rejected only once is retried and marked normally", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    const marker = fakeMarker((_job, n) => {
      if (n === 1) throw apiError(400);
      return undefined;
    });
    await makeWorker(marker).tick();
    expect((await answerRows(attemptId))[0]).toMatchObject({ mark: 1, needs_review: false });
  });
});

describe("the daily token cap", () => {
  it("stops calling the AI once today's tokens reach the cap, and keeps the attempt queued until tomorrow", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    await db.run("INSERT INTO ai_usage (day, input_tokens, output_tokens, requests) VALUES ((now() AT TIME ZONE 'UTC')::date, 900, 100, 5)");
    const marker = fakeMarker();
    const worker = makeWorker(marker, { dailyTokenCap: 1000 });

    expect(await worker.tick()).toBe("paused");
    expect(marker.calls).toHaveLength(0);
    expect(getMarkingState().reason).toContain("daily AI token cap");
    expect(await attemptRow(attemptId)).toMatchObject({ status: "queued", locked_by: null });
    expect(await secondsUntilRetry(attemptId)).toBeGreaterThan(0); // until the next UTC day

    // A higher cap (or a new day): the same attempt is marked.
    await db.run("UPDATE attempts SET retry_after = NULL WHERE id = $1", [attemptId]);
    expect(await makeWorker(marker, { dailyTokenCap: 100_000 }).tick()).toBe("worked");
    expect((await attemptRow(attemptId)).status).toBe("done");
  });
});

describe("restarts and crashes", () => {
  it("a worker that died mid-attempt: its lock expires, and the next worker only marks what is still unmarked", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    // The dead worker had saved the first answer's mark, then crashed while holding the attempt.
    const first = (await rows("SELECT ans.id FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 AND q.text LIKE 'Define%'", [attemptId]))[0].id as number;
    await db.run("UPDATE answers SET mark = 2, marked_by = 'ai', feedback = 'saved before the crash' WHERE id = $1", [first]);
    await db.run("UPDATE attempts SET status = 'marking', locked_by = 'dead-worker', locked_until = now() - interval '1 minute' WHERE id = $1", [attemptId]);

    const marker = fakeMarker();
    expect(await makeWorker(marker).tick()).toBe("worked");
    expect(marker.calls).toHaveLength(1); // only the second written answer
    expect(marker.calls[0].questionText).toContain("Newton");
    const [a] = await answerRows(attemptId);
    expect(a).toMatchObject({ mark: 2, feedback: "saved before the crash" }); // kept, not redone
    expect((await attemptRow(attemptId)).status).toBe("done");
  });

  it("an attempt that another live worker is holding is left alone", async () => {
    const { attemptId } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    await db.run("UPDATE attempts SET status = 'marking', locked_by = 'live-worker', locked_until = now() + interval '3 minutes' WHERE id = $1", [attemptId]);
    const marker = fakeMarker();
    expect(await makeWorker(marker).tick()).toBe("idle");
    expect(marker.calls).toHaveLength(0);
    expect(await attemptRow(attemptId)).toMatchObject({ status: "marking", locked_by: "live-worker" });
  });
});

describe("what the student sees, and the server's own state", () => {
  it("the student gets the mark and the feedback, never the scheme points, the review reason or the awarded points", async () => {
    const { attemptId, student } = await queuedAttempt("Mixed", MIXED_ANSWERS);
    await makeWorker(fakeMarker((_job, n) => (n === 1 ? valid({ mark: 99, awarded_points: ["It is a vector"] }) : undefined))).tick();

    const results = await getResultsForUser(attemptId, student);
    expect(results?.attempt.status).toBe("done");
    const first = results!.rows[0];
    expect(first).toMatchObject({ mark: 3, markedBy: "ai", feedback: "ok", needsReview: true }); // shown as provisional
    const text = JSON.stringify(results);
    expect(text).not.toContain("Rate of change of displacement"); // scheme wording
    expect(text).not.toContain("It is a vector");
    expect(text).not.toMatch(/awarded|review_reason|reviewReason|capped/i);
  });

  it("the health check reports the worker as one word", async () => {
    setMarkingState({ mode: "paused", reason: "secret details stay in the log" });
    const body = await (await healthRoute()).json();
    expect(body).toEqual({ ok: true, marking: "paused" });
  });

  it("without an API key (or with RUN_WORKER=0) the worker does not start, and says why", () => {
    const holder = globalThis as unknown as { __markingWorkerStarted?: boolean };
    const saved = { key: process.env.ANTHROPIC_API_KEY, run: process.env.RUN_WORKER };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      holder.__markingWorkerStarted = false;
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.RUN_WORKER;
      startMarkingWorker();
      expect(getMarkingState()).toMatchObject({ mode: "off", reason: "ANTHROPIC_API_KEY is not set" });
      expect(warn.mock.calls.join(" ")).toContain("ANTHROPIC_API_KEY is not set");
      expect(holder.__markingWorkerStarted).toBeFalsy();

      process.env.RUN_WORKER = "0";
      process.env.ANTHROPIC_API_KEY = "not-a-real-key";
      startMarkingWorker();
      expect(getMarkingState()).toMatchObject({ mode: "off", reason: "RUN_WORKER=0" });
      expect(holder.__markingWorkerStarted).toBeFalsy();
    } finally {
      if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved.key;
      if (saved.run === undefined) delete process.env.RUN_WORKER;
      else process.env.RUN_WORKER = saved.run;
      warn.mockRestore();
      log.mockRestore();
    }
  });
});
