"use server";
// Student actions: start a test, autosave an answer, finish a test.
// Every one of them works on the LOGGED-IN student's own attempts only (the student id comes
// from the session cookie, never from the browser), and none of them ever returns a marking scheme.
import { redirect } from "next/navigation";
import { getActiveUser, requireStudent } from "@/lib/auth";
import { LIMITS, consumeRateLimit } from "@/lib/rate-limit";
import { saveAnswer, startOrResumeAttempt, type Level } from "@/lib/student/attempts";
import { finishAttempt } from "@/lib/marking/finish";

/** Start a test (or resume the unfinished one). Used as a plain form action: works without JavaScript. */
export async function startTestAction(formData: FormData): Promise<void> {
  const user = await requireStudent();
  const topicId = Number(formData.get("topic_id"));
  const subjectId = Number(formData.get("subject_id"));
  const levelText = String(formData.get("level") ?? "both");
  const level: Level | null = levelText === "AS" || levelText === "A2" ? levelText : null; // null = both levels

  if (!Number.isInteger(topicId) || topicId < 1) redirect("/dashboard");
  const back = Number.isInteger(subjectId) && subjectId > 0 ? `/subjects/${subjectId}` : "/dashboard";

  const result = await startOrResumeAttempt(user.id, topicId, level);
  if (!result.ok) redirect(`${back}?notice=${result.reason ?? "empty"}`);
  redirect(`/test/${result.attemptId}${result.resumed ? "?resumed=1" : ""}`);
}

export type SaveActionResult =
  | { ok: true }
  | { ok: false; reason: "login" | "finished" | "invalid" | "not_found" | "rate_limited" };

/**
 * Autosave one answer. Returns a result instead of throwing, so the page can show
 * "Saved" or a helpful message. (mcq answers are the chosen option's number.)
 */
export async function saveAnswerAction(
  attemptId: number,
  questionId: number,
  text: string,
  seq: number,
): Promise<SaveActionResult> {
  const user = await getActiveUser();
  if (!user) return { ok: false, reason: "login" }; // session expired: the page asks the student to log in again
  if (!Number.isInteger(attemptId) || !Number.isInteger(questionId) || typeof text !== "string" || !Number.isSafeInteger(seq) || seq < 1) {
    return { ok: false, reason: "invalid" };
  }
  if (!(await consumeRateLimit(`save:user:${user.id}`, LIMITS.savePerMinute, 60))) {
    return { ok: false, reason: "rate_limited" };
  }
  const result = await saveAnswer(user.id, attemptId, questionId, text, seq);
  // "stale" = a newer version of this answer is already stored: nothing to do, nothing lost.
  return result === "saved" || result === "stale" ? { ok: true } : { ok: false, reason: result };
}

export type FinishActionResult = { ok: true; path: string } | { ok: false; error: string };

/** Finish a test: marks MCQ and short answers instantly, then queues or completes it. */
export async function finishAttemptAction(attemptId: number): Promise<FinishActionResult> {
  const user = await requireStudent();
  if (!Number.isInteger(attemptId)) return { ok: false, error: "Unknown test." };
  if (!(await consumeRateLimit(`finish:user:${user.id}`, LIMITS.finishPerMinute, 60))) {
    return { ok: false, error: "Too many requests. Please wait a moment and try again." };
  }

  const outcome = await finishAttempt(attemptId, user.id);
  if (outcome.result === "not_found") return { ok: false, error: "Unknown test." };
  // "finished" and "already_finished" both end up on the results page (a double click is harmless).
  return { ok: true, path: `/test/${attemptId}/results` };
}
