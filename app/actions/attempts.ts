"use server";
// Student actions: start a test, autosave an answer, finish a test.
// Every one of them works on the LOGGED-IN student's own attempts only (the student id comes
// from the session cookie, never from the browser), and none of them ever returns a marking scheme.
import { redirect } from "next/navigation";
import { getActiveUser, requireStudent } from "@/lib/auth";
import { LIMITS, consumeRateLimit } from "@/lib/rate-limit";
import { getTopicIntro } from "@/lib/student/topic-intro";
import { addMoreQuestions, restartAttemptWithNewQuestions, saveAnswer, sendAnswer, startOrResumeAttempt, type Level } from "@/lib/student/attempts";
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

  // A topic with an explanation shows it first (not when the student carries on with an unfinished test).
  if (String(formData.get("seen") ?? "") !== "1") {
    const info = await getTopicIntro(topicId, user.id);
    if (info?.intro && !info.hasOpenTest) redirect(`/subjects/${info.subjectId}/intro/${topicId}?level=${level ?? "both"}`);
  }

  const result = await startOrResumeAttempt(user.id, topicId, level);
  if (!result.ok) redirect(`${back}?notice=${result.reason ?? "empty"}`);
  redirect(`/test/${result.attemptId}${result.resumed ? "?resumed=1" : ""}`);
}

/** "Add the next questions" (medium, then harder) to the student's OWN unfinished test. */
export async function addMoreQuestionsAction(formData: FormData): Promise<void> {
  const user = await requireStudent();
  const attemptId = Number(formData.get("attempt_id"));
  if (!Number.isInteger(attemptId) || attemptId < 1 || attemptId > 2_147_483_647) redirect("/dashboard");
  await addMoreQuestions(user.id, attemptId);
  redirect(`/test/${attemptId}?more=1`);
}

/**
 * "Start again with the new questions": throws away the student's OWN unfinished test when some of its questions were
 * replaced (retired) since it started, and starts a fresh one of the same topic + level. Plain form action (no JavaScript
 * needed). The student id comes from the session; the attempt id from the form is only ever looked up for this student.
 */
export async function restartTestAction(formData: FormData): Promise<void> {
  const user = await requireStudent();
  const attemptId = Number(formData.get("attempt_id"));
  if (!Number.isInteger(attemptId) || attemptId < 1 || attemptId > 2_147_483_647) redirect("/dashboard");
  if (!(await consumeRateLimit(`restart:user:${user.id}`, LIMITS.finishPerMinute, 60))) redirect(`/test/${attemptId}?restart=busy`);
  const result = await restartAttemptWithNewQuestions(user.id, attemptId);
  if (result.ok) redirect(`/test/${result.attemptId}?restarted=1`);
  if (result.reason === "not_found") redirect("/dashboard");
  if (result.reason === "nothing_replaced") redirect(`/test/${attemptId}`);
  redirect(result.subjectId ? `/subjects/${result.subjectId}?notice=${result.reason}` : "/dashboard");
}

export type SaveActionResult =
  | { ok: true }
  | { ok: false; reason: "login" | "finished" | "invalid" | "not_found" | "rate_limited" | "locked" };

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

export type SendActionResult =
  | { ok: true }
  | { ok: false; reason: "login" | "finished" | "empty" | "not_found" | "rate_limited" | "invalid" };

/**
 * "Send to teacher" for one answer of the student's own unfinished test. The test page saves the answer first, then calls this.
 * The student id comes from the session. A sent answer is locked; marks stay hidden until the whole test is checked.
 */
export async function sendAnswerAction(attemptId: number, questionId: number): Promise<SendActionResult> {
  const user = await getActiveUser();
  if (!user) return { ok: false, reason: "login" };
  if (!Number.isInteger(attemptId) || !Number.isInteger(questionId)) return { ok: false, reason: "invalid" };
  if (!(await consumeRateLimit(`send:user:${user.id}`, LIMITS.savePerMinute, 60))) return { ok: false, reason: "rate_limited" };
  const result = await sendAnswer(user.id, attemptId, questionId);
  return result === "sent" || result === "already" ? { ok: true } : { ok: false, reason: result };
}

export type FinishActionResult = { ok: true; path: string } | { ok: false; error: string };

/** Finish a test: hand it in for the teacher to check (with MARKING_MODE=auto: mark what code can, then queue or complete). */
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
