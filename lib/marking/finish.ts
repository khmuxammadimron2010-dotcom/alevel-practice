// Finishing a test: lock it, then hand it over for marking.
//   Teacher checking (the default): NOTHING is marked here, not even MCQ or blank answers. Every finished test joins the
//   queue ('queued') and waits for a teacher.
//   MARKING_MODE=auto: mark everything code can mark, then queue (written answers, for the AI) or complete it.
//
// This is the ONLY place in phase 3 that reads the marking scheme. It runs on the server,
// and what it returns to the caller is just a status word: never scheme text or correct answers.
import type { PoolClient } from "pg";
import { query, withTransaction } from "../db";
import { markByCode } from "./mark-by-code";
import { teachersMarkEverything } from "./mode";
import { completeAttempt } from "./totals";

export type FinishResult =
  | { result: "not_found" } // no such attempt for this student
  | { result: "finished"; status: "queued" | "done" } // we just finished it
  | { result: "already_finished" }; // it was finished before (double click, second tab): nothing changed

/**
 * THE ONE EXCEPTION to "a teacher checks everything": picture multiple choice (1 mark, one correct letter) is marked at once by code,
 * even while teachers check the other answers. Returns how many answers of this attempt are NOT picture multiple choice (those
 * still wait for a teacher). Call it INSIDE the transaction that locked the attempt row. The scheme is read here and goes no further.
 */
async function markPictureChoices(client: PoolClient, attemptId: number): Promise<number> {
  const rows = await client.query<{ id: number; answer_text: string; max_marks: number; type: string; correct_option: number | null }>(
    `SELECT ans.id, ans.answer_text, q.max_marks, q.type, m.correct_option
       FROM answers ans
       JOIN questions q ON q.id = ans.question_id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
      WHERE ans.attempt_id = $1`,
    [attemptId],
  );
  const ids: number[] = [];
  const marks: number[] = [];
  let others = 0;
  for (const a of rows.rows) {
    if (a.type !== "pic_mcq") {
      others++;
      continue;
    }
    ids.push(a.id);
    marks.push(
      markByCode({ type: "pic_mcq", maxMarks: a.max_marks, answerText: a.answer_text, correctOption: a.correct_option, acceptedAnswers: null }) ?? 0,
    );
  }
  if (ids.length > 0) {
    await client.query(
      `UPDATE answers
          SET mark = v.mark, marked_by = 'code', marked_at = now()
         FROM unnest($1::int[], $2::int[]) AS v(id, mark)
        WHERE answers.id = v.id`,
      [ids, marks],
    );
  }
  return others;
}

/** Finished and waiting to be marked. Call it INSIDE the transaction that locked the attempt row. */
async function queueAttempt(client: PoolClient, attemptId: number): Promise<void> {
  await client.query(
    `UPDATE attempts
        SET status = 'queued', finished_at = now(), queued_at = now(),
            max_total = (SELECT sum(q.max_marks)::int FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1)
      WHERE id = $1`,
    [attemptId],
  );
}

export async function finishAttempt(attemptId: number, userId: number): Promise<FinishResult> {
  return withTransaction(async (client) => {
    // Lock the attempt row. It must be this student's, and still in progress. Any autosave
    // in flight finishes first (it holds a share lock) and no later one is accepted.
    const attempt = await client.query<{ status: string }>(
      "SELECT status FROM attempts WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [attemptId, userId],
    );
    if (!attempt.rows[0]) return { result: "not_found" };
    if (attempt.rows[0].status !== "in_progress") return { result: "already_finished" };

    // Teachers check every test (picture multiple choice excepted: it is marked at once, see markPictureChoices).
    if (teachersMarkEverything()) {
      const waitingForTeacher = await markPictureChoices(client, attemptId);
      if (waitingForTeacher > 0) {
        await queueAttempt(client, attemptId);
        return { result: "finished", status: "queued" };
      }
      // A test made only of picture multiple choice: nothing is left for a teacher, so it is done (and the student sees the score) now.
      await client.query("UPDATE attempts SET finished_at = now() WHERE id = $1", [attemptId]);
      await completeAttempt(client, attemptId);
      return { result: "finished", status: "done" };
    }

    // Every answer with its question type, max marks and scheme (scheme values stay in this function).
    const answers = await client.query<{
      id: number;
      answer_text: string;
      type: "long" | "short" | "mcq" | "fill_blank" | "match" | "pic_mcq";
      max_marks: number;
      correct_option: number | null;
      accepted_answers: string[] | null;
      blanks: { accepted: string[]; marks: number }[] | null;
      pairs: { option: number; marks: number }[] | null;
    }>(
      `SELECT ans.id, ans.answer_text, q.type, q.max_marks, m.correct_option, m.accepted_answers, m.blanks, m.pairs
         FROM answers ans
         JOIN questions q ON q.id = ans.question_id
         LEFT JOIN mark_schemes m ON m.question_id = q.id
        WHERE ans.attempt_id = $1`,
      [attemptId],
    );

    // Mark what code can mark. `null` = a written long answer that must wait for the AI.
    const ids: number[] = [];
    const marks: number[] = [];
    let waitingForAi = 0;
    for (const a of answers.rows) {
      if (a.type !== "long" && a.correct_option === null && a.accepted_answers === null && a.blanks === null && a.pairs === null) {
        // Should never happen (the admin upload requires a scheme). Mark 0 rather than get stuck, and say so.
        console.warn(`[finish] question for answer ${a.id} has no marking scheme; marked 0`);
      }
      const mark = markByCode({
        type: a.type,
        maxMarks: a.max_marks,
        answerText: a.answer_text,
        correctOption: a.correct_option,
        acceptedAnswers: a.accepted_answers,
        blanks: a.blanks,
        pairs: a.pairs,
      });
      if (mark === null) waitingForAi++;
      else {
        ids.push(a.id);
        marks.push(mark);
      }
    }

    // One statement stores all the instant marks.
    if (ids.length > 0) {
      await client.query(
        `UPDATE answers
            SET mark = v.mark, marked_by = 'code', marked_at = now()
           FROM unnest($1::int[], $2::int[]) AS v(id, mark)
          WHERE answers.id = v.id`,
        [ids, marks],
      );
    }

    if (waitingForAi > 0) {
      // Long answers to mark: join the queue (phase 4's worker picks it up, oldest first).
      await queueAttempt(client, attemptId);
      return { result: "finished", status: "queued" };
    }

    // Nothing left to mark: add it up and finish.
    await client.query("UPDATE attempts SET finished_at = now() WHERE id = $1", [attemptId]);
    await completeAttempt(client, attemptId);
    return { result: "finished", status: "done" };
  });
}

/**
 * Mark by code every answer of an attempt that is still unmarked and is NOT a written (long) answer. Used by the AI worker for tests that
 * were finished while teachers checked everything (their multiple-choice / short / gap / match answers got no mark then), so the
 * worker never sends those to the AI as if they were written answers. Safe to repeat: only unmarked answers are touched.
 */
export async function markPendingByCode(attemptId: number): Promise<number> {
  const rows = await query<{
    id: number; answer_text: string; type: "long" | "short" | "mcq" | "fill_blank" | "match" | "pic_mcq"; max_marks: number;
    correct_option: number | null; accepted_answers: string[] | null; blanks: { accepted: string[]; marks: number }[] | null; pairs: { option: number; marks: number }[] | null;
  }>(
    `SELECT ans.id, ans.answer_text, q.type, q.max_marks, m.correct_option, m.accepted_answers, m.blanks, m.pairs
       FROM answers ans JOIN questions q ON q.id = ans.question_id LEFT JOIN mark_schemes m ON m.question_id = q.id
      WHERE ans.attempt_id = $1 AND ans.mark IS NULL AND q.type <> 'long'`,
    [attemptId],
  );
  const ids: number[] = [];
  const marks: number[] = [];
  for (const a of rows) {
    const mark = markByCode({ type: a.type, maxMarks: a.max_marks, answerText: a.answer_text, correctOption: a.correct_option, acceptedAnswers: a.accepted_answers, blanks: a.blanks, pairs: a.pairs });
    if (mark !== null) {
      ids.push(a.id);
      marks.push(mark);
    }
  }
  if (ids.length > 0) {
    await query(
      `UPDATE answers SET mark = v.mark, marked_by = 'code', marked_at = now()
         FROM unnest($1::int[], $2::int[]) AS v(id, mark) WHERE answers.id = v.id AND answers.mark IS NULL`,
      [ids, marks],
    );
  }
  return ids.length;
}
