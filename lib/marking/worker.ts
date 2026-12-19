// The background marking worker. It only runs with MARKING_MODE=auto (otherwise teachers check every test).
// It starts with the server (unless RUN_WORKER=0) and, one attempt
// at a time and at a steady pace, sends each written answer to Claude and stores the mark.
//
// Reliability over speed. What happens when things go wrong:
//   rate limit (429) / overloaded (529)  -> wait as long as the API asks (retry-after), then carry on
//   network trouble, timeouts, 5xx       -> back off (5 s, 10 s, 20 s ... up to 5 min) and retry
//   API key invalid / model missing /
//   billing problem                      -> STOP, log loudly (retrying cannot fix it)
//   AI reply not usable                  -> ask once more; still bad -> the answer is flagged for the teacher
//   AI declines (refusal)                -> the answer is flagged for the teacher
//   daily token cap reached              -> pause until the next UTC day
//   server restarts / crashes            -> the attempt's lock expires and it is picked up again; marks
//                                           that were already saved are kept
// In every case an attempt is either finished or put back in the queue: it is never lost.
import crypto from "node:crypto";
import os from "node:os";
import { env } from "../env";
import { getMarkingState, setMarkingState } from "../marking-status";
import { backoffMs, classifyError } from "./ai-errors";
import { markPendingByCode } from "./finish";
import { createOpenRouterMarker, DEFAULT_OPENROUTER_MODEL } from "./openrouter-marker";
import { createAnthropicClient, createAnthropicMarker, type Marker, type MarkingJob } from "./ai-marker";
import { unmarkedByAi, validateAiMark, type ValidatedMark } from "./ai-result";
import {
  addUsage,
  claimAttempt,
  finishMarking,
  keepLock,
  nextAnswerToMark,
  requeueAttempt,
  saveMark,
  tokensUsedToday,
  type AnswerToMark,
} from "./queue";
import { teachersMarkEverything } from "./mode";

const IDLE_MS = 3_000; // how often an idle worker looks for new work (one tiny indexed query)
const DEFAULT_PACE_MS = 1_000; // a calm gap between AI calls, so a class finishing together does not stampede the API

export type TickResult = "idle" | "worked" | "paused" | "stopped";

export type WorkerOptions = {
  marker: Marker;
  workerId?: string;
  paceMs?: number; // tests use 0
  dailyTokenCap?: number | null;
  now?: () => number; // tests can fake the clock
  sleep?: (ms: number) => Promise<void>;
  /** Optional stronger model for the answers the normal marker flagged. Unset = one pass only. */
  escalationMarker?: Marker | null;
};

const toJob = (a: AnswerToMark): MarkingJob => ({
  questionText: a.questionText,
  maxMarks: a.maxMarks,
  questionImage: a.questionImage,
  schemePoints: a.schemePoints,
  schemeImage: a.schemeImage,
  answerText: a.answerText,
});

/**
 * Every AI mark waits for a teacher to confirm it (AI_MARKS_NEED_TEACHER, on unless set to 0): the answer is flagged "provisional"
 * for the student and appears on the teacher's Review page, where "Keep the AI mark" confirms it or the teacher changes it.
 * An answer the AI already flagged keeps its own reason.
 */
export function needsTeacherConfirm(v: ValidatedMark): ValidatedMark {
  if (process.env.AI_MARKS_NEED_TEACHER === "0" || v.needsReview) return v;
  return { ...v, needsReview: true, reviewReason: "Marked by the AI: a teacher should confirm it." };
}

/**
 * Join the two passes for an answer the first (cheap) model flagged.
 *  - the stronger model's mark is valid and NOT flagged -> it wins, as it is.
 *  - it is flagged too (or gave no usable reply)        -> still flagged for the teacher, and the reason names both passes.
 *    The stronger model's mark is kept when it gave a real one; if it failed, the first pass's mark is kept.
 */
export function combinePasses(first: ValidatedMark, second: ValidatedMark, secondFailed: boolean): ValidatedMark {
  if (!second.needsReview) return second;
  const reason = `First pass: ${first.reviewReason ?? "flagged"}. Second pass (stronger model): ${second.reviewReason ?? "flagged"}`;
  return { ...(secondFailed ? first : second), needsReview: true, reviewReason: reason.slice(0, 400) };
}

/** Milliseconds until the next UTC midnight (+1 minute): when the daily token count starts again. */
function msUntilNextUtcDay(nowMs: number): number {
  const d = new Date(nowMs);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 1, 0);
  return next - nowMs;
}

export function createWorker(opts: WorkerOptions) {
  const workerId = opts.workerId ?? `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  const paceMs = opts.paceMs ?? DEFAULT_PACE_MS;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let stopped = false;
  let transientFailures = 0; // temporary failures in a row (drives the back-off)
  let reminder: ReturnType<typeof setInterval> | null = null;
  let escalatedCount = 0; // answers that needed the stronger model (for the log line only)

  const pause = (ms: number, reason: string) => {
    setMarkingState({ mode: "paused", reason, pausedUntil: now() + ms });
    console.warn(`[marking] paused for ${Math.ceil(ms / 1000)} s: ${reason}`);
  };

  /** Stop for good (until the server restarts) and say so LOUDLY, then keep reminding every 10 minutes. */
  const stopForever = (reason: string) => {
    stopped = true;
    setMarkingState({ mode: "stopped", reason, pausedUntil: 0 });
    const shout = () => console.error(`[marking] ***** MARKING IS STOPPED: ${reason}. Finished tests are waiting in the queue. Fix it and restart the server. *****`);
    shout();
    reminder = setInterval(shout, 10 * 60_000);
    reminder.unref?.();
  };

  /** What one pass (one model, with its one retry) came back with. */
  type Pass =
    | { kind: "mark"; value: ValidatedMark; failed: boolean } // failed = no usable reply: `value` is just a teacher flag
    | { kind: "paused" } // the attempt was put back in the queue and the worker is waiting
    | { kind: "stopped" }; // the worker stopped (needs fixing)

  /**
   * Ask ONE marker about ONE answer (with the one "ask once more" retry) and say what came back.
   * Failure handling is exactly the same for the first and the second (stronger-model) pass.
   * Nothing is saved here: markOne decides what is stored.
   */
  async function runPass(marker: Marker, attemptId: number, job: AnswerToMark): Promise<Pass> {
    const flag = (reason: string): Pass => ({ kind: "mark", value: unmarkedByAi(reason), failed: true });
    const giveBack = async (waitMs: number, why: string, kind: "paused" | "stopped"): Promise<Pass> => {
      await requeueAttempt(attemptId, workerId, kind === "stopped" ? 0 : waitMs, why);
      return { kind };
    };

    for (let attempt = 1; attempt <= 2; attempt++) {
      let output;
      try {
        output = await marker.mark(toJob(job));
      } catch (err) {
        const failure = classifyError(err);
        switch (failure.kind) {
          case "invalid_output":
            if (attempt < 2) continue; // ask once more
            return flag("the AI's reply could not be used (twice)");
          case "refused":
            return flag("the AI declined to mark this answer");
          case "rate_limited":
            pause(failure.waitMs, "the AI service is busy or rate limiting (waiting as long as it asks)");
            return giveBack(failure.waitMs, "rate limited", "paused");
          case "transient": {
            transientFailures++;
            const wait = backoffMs(transientFailures);
            pause(wait, `temporary problem talking to the AI service (${failure.reason})`);
            return giveBack(wait, failure.reason, "paused");
          }
          case "fatal":
            stopForever(failure.reason);
            return giveBack(0, failure.reason, "stopped");
          case "bad_request":
            if (attempt < 2) continue; // confirm it was not a one-off
            // Flag only this answer for the teacher rather than letting one student's input halt marking for everyone.
            return flag(`the AI service rejected this answer's request (${failure.reason})`);
        }
      }

      // The AI replied. Count the tokens first (they are spent either way), then check the reply.
      transientFailures = 0;
      await addUsage(output.usage);
      const checked = validateAiMark(output.raw, {
        maxMarks: job.maxMarks,
        schemePoints: job.schemePoints,
        answerText: job.answerText,
      });
      if (checked.ok) return { kind: "mark", value: checked.value, failed: false };
      if (attempt === 2) return flag(`the AI's reply was not valid (${checked.reason})`);
    }
    return flag("the AI could not mark this answer"); // (not reached; keeps the types simple)
  }

  /**
   * Mark one answer, in one or two passes. Returns what the worker should do next:
   *  "saved"   -> a mark (or a teacher flag) was stored, go on
   *  "paused"  -> the attempt was put back in the queue and the worker is waiting
   *  "stopped" -> the worker stopped (needs fixing)
   *
   * Pass 1 uses the normal (cheap) model. If an escalation marker is set and pass 1 FLAGGED the answer
   * (needs_review: unsure, capped, unnamed points, unusable reply ...), the answer is marked once more by the
   * stronger model. Only the FINAL result is saved, in one write: a crash between the passes leaves the answer
   * unmarked, so after a restart it is simply marked again from pass 1 (nothing lost, nothing saved twice).
   */
  async function markOne(attemptId: number, job: AnswerToMark): Promise<"saved" | "paused" | "stopped"> {
    const first = await runPass(opts.marker, attemptId, job);
    if (first.kind !== "mark") return first.kind;

    let final = first.value;
    let escalated = false;
    if (final.needsReview && opts.escalationMarker) {
      // The daily cap also stops the second pass. The attempt waits safely; this answer is redone later.
      if (opts.dailyTokenCap != null && (await tokensUsedToday()) >= opts.dailyTokenCap) {
        const wait = msUntilNextUtcDay(now());
        await requeueAttempt(attemptId, workerId, wait, "daily AI token cap reached");
        pause(wait, `the daily AI token cap (${opts.dailyTokenCap}) is reached; marking resumes tomorrow (UTC)`);
        return "paused";
      }
      const second = await runPass(opts.escalationMarker, attemptId, job);
      if (second.kind !== "mark") return second.kind;
      escalated = true;
      final = combinePasses(first.value, second.value, second.failed);
    }
    await saveMark(job.answerId, needsTeacherConfirm(final));
    if (escalated) escalatedCount++;
    return "saved";
  }

  /** Take the oldest waiting attempt and mark all of its unmarked answers. */
  async function tick(): Promise<TickResult> {
    if (stopped) return "stopped";
    const attemptId = await claimAttempt(workerId);
    if (attemptId === null) {
      setMarkingState({ mode: "idle", reason: null, pausedUntil: 0 });
      return "idle";
    }
    setMarkingState({ mode: "working", reason: null, pausedUntil: 0 });
    await markPendingByCode(attemptId); // multiple choice etc. of tests finished before automatic marking was on

    let marked = 0;
    escalatedCount = 0;
    for (;;) {
      if (!(await keepLock(attemptId, workerId))) return "worked"; // another worker owns it now
      const job = await nextAnswerToMark(attemptId);
      if (!job) {
        if (await finishMarking(attemptId, workerId)) console.log(`[marking] attempt ${attemptId} done (${marked} answer(s) marked by the AI, ${escalatedCount} needed the stronger model)`);
        return "worked";
      }

      // Daily token cap: stop calling the AI for today, but keep the attempt safely in the queue.
      if (opts.dailyTokenCap != null && (await tokensUsedToday()) >= opts.dailyTokenCap) {
        const wait = msUntilNextUtcDay(now());
        await requeueAttempt(attemptId, workerId, wait, "daily AI token cap reached");
        pause(wait, `the daily AI token cap (${opts.dailyTokenCap}) is reached; marking resumes tomorrow (UTC)`);
        return "paused";
      }

      // A question with no mark scheme at all cannot be marked fairly: the teacher must look.
      if (!(job.schemePoints && job.schemePoints.length > 0) && !job.schemeImage) {
        await saveMark(job.answerId, unmarkedByAi("this question has no mark scheme"));
        continue;
      }

      const outcome = await markOne(attemptId, job);
      if (outcome === "stopped") return "stopped";
      if (outcome === "paused") return "paused";
      marked++;
      if (paceMs > 0) await sleep(paceMs); // steady pace between AI calls
    }
  }

  /** The endless loop (the server starts this once). */
  async function run(): Promise<void> {
    while (!stopped) {
      const wait = getMarkingState().pausedUntil - now();
      if (wait > 0) {
        await sleep(Math.min(wait, 5_000));
        continue;
      }
      try {
        const result = await tick();
        if (result === "idle") await sleep(IDLE_MS);
        else if (result === "paused") await sleep(1_000);
      } catch (err) {
        // A database or code problem (not an AI one): say so, back off, try again. Never crash the server.
        transientFailures++;
        console.error("[marking] unexpected error:", err instanceof Error ? err.message : err);
        await sleep(backoffMs(transientFailures));
      }
    }
  }

  return {
    tick,
    start: () => void run(),
    stop: () => {
      stopped = true;
      if (reminder) clearInterval(reminder);
    },
  };
}

/** Called once when the server starts (lib/startup.ts). Does nothing if it was already started. */
export function startMarkingWorker(): void {
  const holder = globalThis as unknown as { __markingWorkerStarted?: boolean };
  if (holder.__markingWorkerStarted) return;

  if (teachersMarkEverything()) {
    setMarkingState({ mode: "off", reason: "Teachers check every test" });
    console.log("[marking] worker is OFF: teachers check every test (MARKING_MODE=auto turns automatic marking on).");
    return;
  }
  if (!env.runWorker) {
    setMarkingState({ mode: "off", reason: "RUN_WORKER=0" });
    console.log("[marking] worker is OFF (RUN_WORKER=0). Finished tests wait in the queue.");
    return;
  }
  const apiKey = env.anthropicApiKey;
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey && !openRouterKey) {
    setMarkingState({ mode: "off", reason: "ANTHROPIC_API_KEY is not set" });
    console.warn("[marking] worker NOT started: ANTHROPIC_API_KEY is not set (and there is no OPENROUTER_API_KEY either). Finished tests wait in the queue until one is.");
    return;
  }

  holder.__markingWorkerStarted = true;
  const cap = env.aiDailyTokenCap;
  let marker: Marker;
  let escalationMarker: Marker | null = null;
  let label: string;
  if (apiKey) {
    // Claude directly (when its key is set, it wins).
    const client = createAnthropicClient(apiKey);
    const escalationModel = env.markingEscalationModel; // null unless set AND different from MARKING_MODEL
    marker = createAnthropicMarker(client, env.markingModel);
    escalationMarker = escalationModel ? createAnthropicMarker(client, escalationModel) : null;
    label = `model ${env.markingModel}${escalationModel ? `, flagged answers re-marked by ${escalationModel}` : ""}`;
  } else {
    // Any model on OpenRouter (for example Gemini).
    const model = process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
    marker = createOpenRouterMarker({ apiKey: openRouterKey as string, model });
    label = `OpenRouter model ${model}`;
  }
  const worker = createWorker({ marker, escalationMarker, dailyTokenCap: cap });
  setMarkingState({ mode: "idle", reason: null });
  console.log(`[marking] worker started (${label}${cap ? `, daily cap ${cap} tokens` : ", no daily cap"})`);
  worker.start();
}
