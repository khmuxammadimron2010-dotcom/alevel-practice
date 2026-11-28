// Two-step AI marking (cheap model first, stronger model only for flagged answers), tested on the in-memory
// Postgres with FAKE markers. The real Anthropic API and the real database are never touched.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());

import { memoryDb } from "./helpers/pglite";
import { env } from "@/lib/env";
import { createSubject } from "@/lib/admin/subjects";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { finishAttempt } from "@/lib/marking/finish";
import { InvalidAiOutputError } from "@/lib/marking/ai-errors";
import type { Marker, MarkingJob } from "@/lib/marking/ai-marker";
import { combinePasses, createWorker } from "@/lib/marking/worker";
import { setMarkingState } from "@/lib/marking-status";
import { saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";

const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer",
  'Two,AS,long,Define velocity.,3,"Rate of change of displacement\nIt is a vector\nSpeed is a scalar",,',
  "Two,AS,long,State Newton's first law.,2,\"An object stays at rest\nOr moves at constant velocity\",,",
].join("\n");
const ANSWERS = { "Define velocity.": "Velocity is speed with direction.", "State Newton's": "Things keep moving unless pushed." };

let db: Awaited<ReturnType<typeof memoryDb>>;
let classId: number;
let counter = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;

type Handler = (job: MarkingJob, callNumber: number) => unknown;
const CHEAP_TOKENS = { inputTokens: 100, outputTokens: 20 }; // 120 per call
const STRONG_TOKENS = { inputTokens: 1000, outputTokens: 200 }; // 1200 per call

/** A fake AI model. Default reply: 1 mark for the first scheme point, not flagged. */
function fakeMarker(usage = CHEAP_TOKENS, handler?: Handler): Marker & { calls: MarkingJob[] } {
  const calls: MarkingJob[] = [];
  return {
    calls,
    async mark(job) {
      calls.push(job);
      const out = handler ? await handler(job, calls.length) : undefined;
      if (out !== undefined) return out as Awaited<ReturnType<Marker["mark"]>>;
      return { raw: reply(job), usage };
    },
  };
}
const reply = (job: MarkingJob, over: Record<string, unknown> = {}) => ({
  awarded_points: [job.schemePoints![0]], mark: 1, feedback: "Fine.", needs_review: false, review_reason: "", ...over,
});
const flagged = (job: MarkingJob, usage = CHEAP_TOKENS, reason = "not sure") => ({ raw: reply(job, { needs_review: true, review_reason: reason }), usage });
const isNewton = (job: MarkingJob) => job.questionText.includes("Newton");

const makeWorker = (marker: Marker, escalationMarker: Marker | null, extra: Record<string, unknown> = {}) =>
  createWorker({ marker, escalationMarker, workerId: "w1", paceMs: 0, sleep: async () => {}, ...extra });

async function queuedAttempt() {
  counter++;
  const student = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, 'x', 'student', $3) RETURNING id", [`s${counter}@example.com`, `S${counter}`, classId]))[0].id as number;
  const topic = (await rows("SELECT id FROM topics WHERE name = 'Two'"))[0].id as number;
  const started = await startOrResumeAttempt(student, topic, "AS");
  if (!started.ok) throw new Error("no attempt");
  for (const [prefix, text] of Object.entries(ANSWERS)) {
    const q = (await rows("SELECT id FROM questions WHERE text LIKE $1", [`${prefix}%`]))[0].id as number;
    expect(await saveAnswer(student, started.attemptId, q, text)).toBe("saved");
  }
  await finishAttempt(started.attemptId, student);
  return started.attemptId;
}
const answerRows = async (attemptId: number) =>
  rows(`SELECT ans.id, q.text, ans.mark, ans.marked_by, ans.feedback, ans.needs_review, ans.review_reason
          FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY ans.id`, [attemptId]);
const status = async (id: number) => (await rows("SELECT status FROM attempts WHERE id = $1", [id]))[0].status as string;
const usage = async () => (await rows("SELECT input_tokens::int AS i, output_tokens::int AS o, requests::int AS r FROM ai_usage"))[0];

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  await createSubject("Physics");
  const subjectId = (await rows("SELECT id FROM subjects"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Physics");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, await testAdmin());
});

beforeEach(async () => {
  await db.run("UPDATE attempts SET status = 'done' WHERE status IN ('queued', 'marking')");
  await db.run("DELETE FROM ai_usage");
  setMarkingState({ mode: "off", reason: null, pausedUntil: 0 });
});

describe("two-step marking", () => {
  it("first pass fine: one call per answer, the stronger model is never asked", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker();
    const strong = fakeMarker(STRONG_TOKENS);
    expect(await makeWorker(cheap, strong).tick()).toBe("worked");
    expect(cheap.calls).toHaveLength(2);
    expect(strong.calls).toHaveLength(0);
    expect(await status(id)).toBe("done");
  });

  it("a flagged answer is marked again by the stronger model, and its result wins", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => (isNewton(job) ? flagged(job) : undefined));
    const strong = fakeMarker(STRONG_TOKENS, (job) => ({ raw: reply(job, { mark: 2, feedback: "Strong feedback." }), usage: STRONG_TOKENS }));
    await makeWorker(cheap, strong).tick();

    expect(strong.calls).toHaveLength(1); // ONLY the flagged answer
    expect(strong.calls[0].questionText).toContain("Newton");
    const [velocity, newton] = await answerRows(id);
    expect(velocity).toMatchObject({ mark: 1, needs_review: false, marked_by: "ai" });
    expect(newton).toMatchObject({ mark: 2, feedback: "Strong feedback.", needs_review: false, review_reason: null, marked_by: "ai" });
    expect(await status(id)).toBe("done");
  });

  it("a capped mark, unnamed points and an unusable first reply all count as flagged", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job, n) => {
      if (n === 1) return { raw: reply(job, { mark: 50 }), usage: CHEAP_TOKENS }; // above the maximum: capped + flagged
      if (n === 2 || n === 3) throw new InvalidAiOutputError("no tool call"); // twice -> flagged
      return undefined;
    });
    const strong = fakeMarker(STRONG_TOKENS);
    await makeWorker(cheap, strong).tick();
    expect(strong.calls).toHaveLength(2);
    expect((await answerRows(id)).every((a) => a.needs_review === false && a.mark === 1)).toBe(true);
  });

  it("both passes flag it: stays flagged for the teacher, the reason names both passes", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => (isNewton(job) ? flagged(job, CHEAP_TOKENS, "cheap unsure") : undefined));
    const strong = fakeMarker(STRONG_TOKENS, (job) => flagged(job, STRONG_TOKENS, "strong unsure"));
    await makeWorker(cheap, strong).tick();
    const [, newton] = await answerRows(id);
    expect(newton.needs_review).toBe(true);
    expect(newton.review_reason).toContain("cheap unsure");
    expect(newton.review_reason).toContain("strong unsure");
    expect(await status(id)).toBe("done"); // the attempt still finishes
  });

  it("if the stronger model gives no usable reply, the first pass's mark is kept, flagged, with both reasons", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => (isNewton(job) ? flagged(job, CHEAP_TOKENS, "cheap unsure") : undefined));
    const strong = fakeMarker(STRONG_TOKENS, () => {
      throw new InvalidAiOutputError("no tool call");
    });
    await makeWorker(cheap, strong).tick();
    const [, newton] = await answerRows(id);
    expect(newton).toMatchObject({ mark: 1, needs_review: true });
    expect(newton.review_reason).toContain("cheap unsure");
    expect(String(newton.review_reason)).toContain("Second pass");
  });

  it("combinePasses keeps the reason within 400 characters", () => {
    const long = "x".repeat(500);
    const base = { mark: 1, awardedPoints: [], feedback: "f", needsReview: true, reviewReason: long };
    expect(combinePasses(base, base, false).reviewReason!.length).toBeLessThanOrEqual(400);
  });

  it("no escalation marker (or the same model configured): flagged answers get no second pass", async () => {
    const id = await queuedAttempt();
    const only = fakeMarker(CHEAP_TOKENS, (job) => flagged(job));
    await makeWorker(only, null).tick();
    expect(only.calls).toHaveLength(2);
    expect((await answerRows(id)).every((a) => a.needs_review === true)).toBe(true);

    // The env switch: equal to MARKING_MODEL (or unset) means "no escalation".
    const saved = { m: process.env.MARKING_MODEL, e: process.env.MARKING_ESCALATION_MODEL };
    try {
      process.env.MARKING_MODEL = "claude-haiku-5-5";
      delete process.env.MARKING_ESCALATION_MODEL;
      expect(env.markingEscalationModel).toBeNull();
      process.env.MARKING_ESCALATION_MODEL = "claude-haiku-5-5";
      expect(env.markingEscalationModel).toBeNull();
      process.env.MARKING_ESCALATION_MODEL = "  claude-sonnet-5-5 ";
      expect(env.markingEscalationModel).toBe("claude-sonnet-5-5");
      delete process.env.MARKING_MODEL; // default model is sonnet: same as the escalation model
      expect(env.markingEscalationModel).toBeNull();
    } finally {
      for (const [k, v] of [["MARKING_MODEL", saved.m], ["MARKING_ESCALATION_MODEL", saved.e]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("tokens and requests of BOTH passes are counted", async () => {
    await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => (isNewton(job) ? flagged(job) : undefined));
    const strong = fakeMarker(STRONG_TOKENS);
    await makeWorker(cheap, strong).tick();
    // 2 cheap calls + 1 strong call
    expect(await usage()).toEqual({ i: 2 * 100 + 1000, o: 2 * 20 + 200, r: 3 });
  });
});

describe("failures and restarts in the second pass", () => {
  it("a failure between the passes loses nothing: the answer stays unmarked, and is saved once after the retry", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => (isNewton(job) ? flagged(job) : undefined));
    const down = fakeMarker(STRONG_TOKENS, () => {
      throw new Error("network down"); // no HTTP status: a temporary problem
    });
    expect(await makeWorker(cheap, down).tick()).toBe("paused");
    let [velocity, newton] = await answerRows(id);
    expect(velocity.mark).toBe(1); // already saved, kept
    expect(newton.mark).toBeNull(); // nothing half-saved for the flagged answer
    expect(await status(id)).toBe("queued");

    // Restart: a new worker with a working stronger model. Only the unmarked answer is processed.
    await db.run("UPDATE attempts SET retry_after = NULL WHERE id = $1", [id]);
    const cheap2 = fakeMarker(CHEAP_TOKENS, (job) => flagged(job));
    const strong2 = fakeMarker(STRONG_TOKENS);
    expect(await makeWorker(cheap2, strong2).tick()).toBe("worked");
    expect(cheap2.calls).toHaveLength(1);
    expect(strong2.calls).toHaveLength(1);
    [velocity, newton] = await answerRows(id);
    expect(velocity).toMatchObject({ mark: 1, marked_by: "ai" });
    expect(newton).toMatchObject({ mark: 1, needs_review: false });
    expect(await status(id)).toBe("done");
    expect(await rows("SELECT 1 FROM answers WHERE attempt_id = $1 AND mark IS NULL", [id])).toHaveLength(0);
  });

  it("a worker that died holding the attempt: only unmarked answers go through both passes", async () => {
    const id = await queuedAttempt();
    const [first] = await answerRows(id);
    await db.run("UPDATE answers SET mark = 2, marked_by = 'ai', feedback = 'saved before the crash' WHERE id = $1", [first.id]);
    await db.run("UPDATE attempts SET status = 'marking', locked_by = 'dead', locked_until = now() - interval '1 minute' WHERE id = $1", [id]);
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => flagged(job));
    const strong = fakeMarker(STRONG_TOKENS);
    await makeWorker(cheap, strong).tick();
    expect(cheap.calls).toHaveLength(1);
    expect(strong.calls).toHaveLength(1);
    expect((await answerRows(id))[0]).toMatchObject({ mark: 2, feedback: "saved before the crash" });
  });

  it("a bad API key in the second pass still stops the worker", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => flagged(job));
    const bad = fakeMarker(STRONG_TOKENS, () => {
      throw Object.assign(new Error("model not found"), { status: 404 });
    });
    const worker = makeWorker(cheap, bad);
    expect(await worker.tick()).toBe("stopped");
    expect(await worker.tick()).toBe("stopped");
    expect(await status(id)).toBe("queued");
    worker.stop();
  });

  it("a teacher's override made while the AI is working is never undone", async () => {
    const id = await queuedAttempt();
    const [velocity] = await answerRows(id);
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => (isNewton(job) ? undefined : flagged(job)));
    // While the stronger model is thinking about the velocity answer, the teacher overrides it.
    const strong = fakeMarker(STRONG_TOKENS, async (job) => {
      await db.run(
        "UPDATE answers SET mark = 3, marked_by = 'teacher', overridden_at = now() WHERE id = $1",
        [velocity.id],
      );
      return { raw: reply(job), usage: STRONG_TOKENS };
    });
    await makeWorker(cheap, strong).tick();
    expect((await answerRows(id))[0]).toMatchObject({ mark: 3, marked_by: "teacher" });
  });

  it("the daily cap is checked between the passes: the second pass is not called, the attempt waits", async () => {
    const id = await queuedAttempt();
    const cheap = fakeMarker(CHEAP_TOKENS, (job) => flagged(job)); // 120 tokens: reaches the cap of 100
    const strong = fakeMarker(STRONG_TOKENS);
    expect(await makeWorker(cheap, strong, { dailyTokenCap: 100 }).tick()).toBe("paused");
    expect(strong.calls).toHaveLength(0);
    expect(cheap.calls).toHaveLength(1);
    expect(await status(id)).toBe("queued");
    expect((await answerRows(id)).every((a) => a.mark === null)).toBe(true);
    expect((await usage()).r).toBe(1);
    expect((await rows("SELECT retry_after FROM attempts WHERE id = $1", [id]))[0].retry_after).not.toBeNull();
  });
});
