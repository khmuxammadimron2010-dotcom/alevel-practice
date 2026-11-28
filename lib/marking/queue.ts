// The marking queue, in the database. An attempt that has been finished (status 'queued') waits here
// until the worker takes it. Nothing about the queue lives only in memory, so a restart or a crash
// never loses an attempt: the lock on a taken attempt EXPIRES, and every mark is saved the moment
// it is made, so an attempt that is picked up again simply carries on with the answers still unmarked.
//
// Marking code: this file reads the marking scheme (text and picture). It is only used by the worker.
import { query, withTransaction } from "../db";
import { completeAttempt } from "./totals";
import type { AiUsage } from "./ai-marker";
import type { ValidatedMark } from "./ai-result";

/** A worker holds an attempt for this long; it renews the lock before every answer. */
export const LOCK_SECONDS = 300;

/**
 * Take the oldest waiting attempt, or return null. An attempt is takeable when it is 'queued',
 * or 'marking' with an EXPIRED lock (its worker died), and its retry time has passed.
 * FOR UPDATE SKIP LOCKED: two servers can never take the same attempt.
 */
export async function claimAttempt(workerId: string): Promise<number | null> {
  const rows = await query<{ id: number }>(
    `UPDATE attempts
        SET status = 'marking', locked_by = $1, locked_until = now() + make_interval(secs => $2)
      WHERE id = (
        SELECT id FROM attempts
         WHERE (status = 'queued' OR (status = 'marking' AND locked_until < now()))
           AND (retry_after IS NULL OR retry_after <= now())
         ORDER BY (
           SELECT count(*) FROM answers ans2
             JOIN attempts a2 ON a2.id = ans2.attempt_id
            WHERE a2.user_id = attempts.user_id
              AND ans2.marked_by = 'ai'
              AND ans2.marked_at >= (now() AT TIME ZONE 'UTC')::date
         ), queued_at NULLS LAST, id
         LIMIT 1
         FOR UPDATE SKIP LOCKED)
      RETURNING id`,
    [workerId, LOCK_SECONDS],
  );
  return rows[0]?.id ?? null;
}

/** Renew the lock. False means we no longer own the attempt (another worker took it): stop working on it. */
export async function keepLock(attemptId: number, workerId: string): Promise<boolean> {
  const rows = await query(
    `UPDATE attempts SET locked_until = now() + make_interval(secs => $3)
      WHERE id = $1 AND locked_by = $2 AND status = 'marking' RETURNING id`,
    [attemptId, workerId, LOCK_SECONDS],
  );
  return rows.length > 0;
}

export type AnswerToMark = {
  answerId: number;
  answerText: string;
  questionText: string;
  maxMarks: number;
  schemePoints: string[] | null;
  schemeImage: Buffer | null;
  questionImage: Buffer | null;
};

/** The next answer of this attempt that still has no mark (marks already saved are never redone). */
export async function nextAnswerToMark(attemptId: number): Promise<AnswerToMark | null> {
  const rows = await query<{
    answer_id: number;
    answer_text: string;
    text: string;
    max_marks: number;
    points: string[] | null;
    scheme_image: Uint8Array | null;
    question_image: Uint8Array | null;
  }>(
    `SELECT ans.id AS answer_id, ans.answer_text, q.text, q.max_marks, m.points,
            m.image AS scheme_image, qi.data AS question_image
       FROM answers ans
       JOIN questions q ON q.id = ans.question_id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
       LEFT JOIN question_images qi ON qi.question_id = q.id
      WHERE ans.attempt_id = $1 AND ans.mark IS NULL
      ORDER BY ans.id
      LIMIT 1`,
    [attemptId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    answerId: r.answer_id,
    answerText: r.answer_text,
    questionText: r.text,
    maxMarks: r.max_marks,
    schemePoints: r.points,
    schemeImage: r.scheme_image ? Buffer.from(r.scheme_image) : null,
    questionImage: r.question_image ? Buffer.from(r.question_image) : null,
  };
}

/**
 * Store the AI's (validated) mark. `mark IS NULL` makes this safe to repeat: a saved mark is never
 * overwritten. `overridden_at IS NULL` is a second lock: once a teacher has changed an answer
 * (phase 5) the AI can never write to it again, whatever happens to the mark column.
 */
export async function saveMark(answerId: number, v: ValidatedMark): Promise<void> {
  await query(
    `UPDATE answers
        SET mark = $2, awarded_points = $3::jsonb, feedback = $4, needs_review = $5, review_reason = $6,
            marked_by = 'ai', marked_at = now()
      WHERE id = $1 AND mark IS NULL AND overridden_at IS NULL`,
    [answerId, v.mark, JSON.stringify(v.awardedPoints), v.feedback, v.needsReview, v.reviewReason],
  );
}

/** Count the tokens and the request in today's (UTC) row, for AI_DAILY_TOKEN_CAP. */
export async function addUsage(usage: AiUsage): Promise<void> {
  await query(
    `INSERT INTO ai_usage (day, input_tokens, output_tokens, requests)
     VALUES ((now() AT TIME ZONE 'UTC')::date, $1, $2, 1)
     ON CONFLICT (day) DO UPDATE SET
       input_tokens = ai_usage.input_tokens + EXCLUDED.input_tokens,
       output_tokens = ai_usage.output_tokens + EXCLUDED.output_tokens,
       requests = ai_usage.requests + 1`,
    [usage.inputTokens, usage.outputTokens],
  );
}

export async function tokensUsedToday(): Promise<number> {
  const rows = await query<{ total: string }>(
    "SELECT (input_tokens + output_tokens)::text AS total FROM ai_usage WHERE day = (now() AT TIME ZONE 'UTC')::date",
  );
  return rows[0] ? Number(rows[0].total) : 0;
}

/**
 * Give the attempt back to the queue to be tried again after `waitMs` (0 = straight away). Nothing
 * is lost: the marks already saved stay, and the next worker carries on with the unmarked answers.
 */
export async function requeueAttempt(attemptId: number, workerId: string, waitMs: number, error: string | null): Promise<void> {
  await query(
    `UPDATE attempts
        SET status = 'queued', locked_by = NULL, locked_until = NULL, last_error = $4,
            retry_after = CASE WHEN $3::int > 0 THEN now() + make_interval(secs => $3::int / 1000.0) ELSE NULL END
      WHERE id = $1 AND locked_by = $2`,
    [attemptId, workerId, Math.round(waitMs), error],
  );
}

/**
 * If every answer now has a mark, add the attempt up and mark it done (status 'done', totals).
 * Returns false if we no longer own the attempt or some answer is still unmarked.
 */
export async function finishMarking(attemptId: number, workerId: string): Promise<boolean> {
  return withTransaction(async (client) => {
    const owned = await client.query("SELECT 1 FROM attempts WHERE id = $1 AND locked_by = $2 AND status = 'marking' FOR UPDATE", [
      attemptId,
      workerId,
    ]);
    if (owned.rows.length === 0) return false;
    const left = await client.query("SELECT 1 FROM answers WHERE attempt_id = $1 AND mark IS NULL LIMIT 1", [attemptId]);
    if (left.rows.length > 0) return false;
    await client.query(
      "UPDATE attempts SET locked_by = NULL, locked_until = NULL, retry_after = NULL, last_error = NULL WHERE id = $1",
      [attemptId],
    );
    await completeAttempt(client, attemptId); // total_mark, max_total, done_at, status 'done'
    return true;
  });
}
