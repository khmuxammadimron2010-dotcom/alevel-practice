// The numbers on the teacher dashboard (/admin). Admin pages only.
// ONE query (a handful of tiny indexed sub-selects), so the page is fast however many students exist.
import { query } from "../db";

export type DashboardStats = {
  queue: {
    queued: number; // finished tests waiting for the AI
    marking: number; // being marked right now
    oldestWaiting: Date | null; // when the longest-waiting test joined the queue
  };
  needsReview: number; // answers flagged for the teacher
  ai: {
    inputTokens: number; // today, UTC day
    outputTokens: number;
    totalTokens: number;
    requests: number;
    cap: number | null; // AI_DAILY_TOKEN_CAP (null = no limit)
    capReached: boolean;
    capNearlyReached: boolean; // 80% or more of the cap used, but not yet 100% (amber notice)
    capPercent: number | null; // whole percent of the cap used so far (null = no limit)
  };
  counts: { students: number; classes: number; subjects: number; questions: number };
  pendingTeachers: number; // teachers who registered and wait for the Main Admin's approval
};

/** At this share of the daily cap the dashboard shows the amber "nearly reached" notice. */
export const CAP_WARNING_PERCENT = 80;

/**
 * Where today's tokens stand against the cap. Pure (no database), so it can be tested on its own.
 * Whole-number maths only: 79.99 % is NOT "nearly", exactly 80 % is, and 100 % is "reached" (not "nearly").
 */
export function capStatus(totalTokens: number, cap: number | null) {
  if (cap === null) return { capReached: false, capNearlyReached: false, capPercent: null as number | null };
  const capReached = totalTokens >= cap;
  const capNearlyReached = !capReached && totalTokens * 100 >= cap * CAP_WARNING_PERCENT;
  return { capReached, capNearlyReached, capPercent: Math.floor((totalTokens * 100) / cap) as number | null };
}

/** Plain-words meaning of each marking-worker state, and what the Main Admin should check next (null = nothing to do). */
export function workerAdvice(mode: "off" | "idle" | "working" | "paused" | "stopped"): { text: string; nextStep: string | null } {
  switch (mode) {
    case "off":
      return {
        text: "Off. Finished tests wait in the queue until the worker runs.",
        nextStep: "To turn marking on: check that ANTHROPIC_API_KEY is set, that RUN_WORKER is not 0, then restart the server.",
      };
    case "idle":
      return { text: "Running. Nothing to mark right now.", nextStep: null };
    case "working":
      return { text: "Marking a test right now.", nextStep: null };
    case "paused":
      return {
        text: "Paused for a moment. It starts again by itself.",
        nextStep: "Usually the AI is busy or the network blinked: wait a few minutes. If it stays paused, check the daily token cap below (AI_DAILY_TOKEN_CAP; marking resumes at the next UTC midnight) and the server log.",
      };
    case "stopped":
      return {
        text: "Stopped. Marking will NOT restart by itself. Finished tests are safe in the queue.",
        nextStep: "Check, in this order: 1) ANTHROPIC_API_KEY is correct and not expired, 2) the Anthropic account has billing / credit, 3) the server log (look for \"MARKING IS STOPPED\"). Fix it, then restart the server.",
      };
  }
}

/** The clock shown as "Last updated": hh:mm:ss in UTC (the server renders it, so it moves with every refresh). */
export function formatClock(d: Date): string {
  return `${d.toISOString().slice(11, 19)} UTC`;
}

/** `dailyTokenCap` comes from AI_DAILY_TOKEN_CAP (env.aiDailyTokenCap); it is a parameter so tests can set it. */
export async function getDashboardStats(dailyTokenCap: number | null): Promise<DashboardStats> {
  const [r] = await query<{
    queued: number;
    marking: number;
    oldestWaiting: Date | null;
    needsReview: number;
    inputTokens: string;
    outputTokens: string;
    requests: number;
    students: number;
    classes: number;
    subjects: number;
    questions: number;
    pendingTeachers: number;
  }>(
    `SELECT
       (SELECT count(*) FROM attempts WHERE status = 'queued')::int  AS queued,
       (SELECT count(*) FROM attempts WHERE status = 'marking')::int AS marking,
       (SELECT min(queued_at) FROM attempts WHERE status IN ('queued', 'marking')) AS "oldestWaiting",
       (SELECT count(*) FROM answers WHERE needs_review)::int AS "needsReview",
       coalesce((SELECT input_tokens  FROM ai_usage WHERE day = (now() AT TIME ZONE 'UTC')::date), 0)::text AS "inputTokens",
       coalesce((SELECT output_tokens FROM ai_usage WHERE day = (now() AT TIME ZONE 'UTC')::date), 0)::text AS "outputTokens",
       coalesce((SELECT requests      FROM ai_usage WHERE day = (now() AT TIME ZONE 'UTC')::date), 0)::int  AS requests,
       (SELECT count(*) FROM users WHERE role = 'student')::int AS students,
       (SELECT count(*) FROM classes)::int   AS classes,
       (SELECT count(*) FROM subjects)::int  AS subjects,
       (SELECT count(*) FROM questions)::int AS questions,
       (SELECT count(*) FROM users WHERE role = 'teacher' AND teacher_status = 'pending')::int AS "pendingTeachers"`,
  );

  // Token counts are bigint (sent as text so they can never overflow); they are far below 2^53.
  const inputTokens = Number(r.inputTokens);
  const outputTokens = Number(r.outputTokens);
  const totalTokens = inputTokens + outputTokens;
  return {
    queue: { queued: r.queued, marking: r.marking, oldestWaiting: r.oldestWaiting },
    needsReview: r.needsReview,
    ai: {
      inputTokens,
      outputTokens,
      totalTokens,
      requests: r.requests,
      cap: dailyTokenCap,
      ...capStatus(totalTokens, dailyTokenCap),
    },
    counts: { students: r.students, classes: r.classes, subjects: r.subjects, questions: r.questions },
    pendingTeachers: r.pendingTeachers,
  };
}
