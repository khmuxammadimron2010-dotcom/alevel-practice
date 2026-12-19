// The teacher's review tools: the list of answers that need a look, one attempt with its official
// marking scheme, and the two ways to settle an answer (override the mark, or keep the AI's mark).
//
// ADMIN CODE: this file reads the marking scheme and the AI's awarded points / review reasons. Those
// are teacher-only; nothing here may ever be imported by a student page (a test scans for that).
import { query, withTransaction } from "../db";
import { normalise } from "../marking/mark-by-code";
import { teachersMarkEverything } from "../marking/mode";

// --- the list of answers that need review ---------------------------------------------------------

export const REVIEW_PAGE_SIZE = 50;
export type ReviewOrder = "oldest" | "newest";

export type ReviewListRow = {
  answerId: number;
  attemptId: number;
  studentId: number;
  studentName: string;
  studentAvatarVersion: number | string | null; // picture version number only
  className: string | null;
  questionText: string;
  mark: number | null; // the AI's mark
  maxMarks: number;
  reviewReason: string | null;
  markedAt: Date | null;
};

/** One page of the answers with needs_review = true, optionally for one class. One query + the total. */
export async function listReviewAnswers(filters: { classId?: number; order: ReviewOrder; page: number }): Promise<{ rows: ReviewListRow[]; total: number }> {
  const params: unknown[] = [];
  let classSql = "";
  if (filters.classId) {
    params.push(filters.classId);
    classSql = `AND u.class_id = $${params.length}`;
  }
  const dir = filters.order === "newest" ? "DESC" : "ASC";
  const page = Number.isSafeInteger(filters.page) && filters.page >= 1 ? Math.min(filters.page, 100_000) : 1;

  // answers_needs_review_idx (a small partial index) finds the flagged answers; everything else joins on primary keys.
  const found = await query<ReviewListRow & { total: number }>(
    `SELECT ans.id AS "answerId", a.id AS "attemptId", u.id AS "studentId", u.name AS "studentName", u.avatar_version AS "studentAvatarVersion", c.name AS "className",
            q.text AS "questionText", ans.mark, q.max_marks AS "maxMarks", ans.review_reason AS "reviewReason",
            ans.marked_at AS "markedAt", (count(*) OVER ())::int AS total
       FROM answers ans
       JOIN attempts a ON a.id = ans.attempt_id
       JOIN users u ON u.id = a.user_id
       LEFT JOIN classes c ON c.id = u.class_id
       JOIN questions q ON q.id = ans.question_id
      WHERE ans.needs_review ${classSql}
      ORDER BY ans.marked_at ${dir} NULLS LAST, ans.id ${dir}
      LIMIT ${REVIEW_PAGE_SIZE} OFFSET ${(page - 1) * REVIEW_PAGE_SIZE}`,
    params,
  );
  if (found.length > 0) return { rows: found.map(({ total: _total, ...row }) => row), total: found[0].total };
  if (page === 1) return { rows: [], total: 0 }; // an empty first page: nothing needs review (the usual, good case)

  const [{ count }] = await query<{ count: number }>(
    `SELECT count(*)::int AS count FROM answers ans JOIN attempts a ON a.id = ans.attempt_id JOIN users u ON u.id = a.user_id
      WHERE ans.needs_review ${classSql}`,
    params,
  );
  return { rows: [], total: count };
}

// --- one attempt, as the teacher sees it -----------------------------------------------------------

export type ReviewAttempt = {
  id: number;
  status: "in_progress" | "queued" | "marking" | "done";
  studentId: number;
  studentName: string;
  studentAvatarVersion: number | string | null; // picture version number only
  classId: number | null;
  className: string | null;
  subject: string;
  topic: string | null;
  level: string | null;
  totalMark: number | null;
  maxTotal: number | null;
  startedAt: Date;
  doneAt: Date | null;
};

export type ReviewAnswer = {
  answerId: number;
  questionId: number;
  type: "long" | "short" | "mcq" | "fill_blank" | "match" | "pic_mcq";
  text: string;
  options: string[] | null;
  items: string[] | null; // match: the numbered items
  blankCount: number | null; // fill_blank: number of blanks
  maxMarks: number;
  imageUrl: string | null;
  answer: string; // what the student wrote (mcq: the chosen option's number; fill_blank / match: JSON text)
  mark: number | null;
  awardedPoints: string[] | null; // scheme points the AI says it awarded
  feedback: string | null; // what the student sees
  markedBy: "code" | "ai" | "teacher" | null;
  needsReview: boolean;
  reviewReason: string | null; // why the AI flagged it (teacher only)
  originalMark: number | null; // the mark before the teacher changed it
  originalFeedback: string | null;
  originalMarkedBy: "code" | "ai" | null;
  overriddenAt: Date | null;
  overriddenByName: string | null; // which teacher (or the Hakimov) changed the mark
  overriddenBy: { id: number; role: "student" | "teacher" | "admin"; avatarVersion: number | string | null } | null; // for the avatar
  reviewedAt: Date | null; // "reviewed, AI mark kept"
  reviewedByName: string | null;
  sent?: boolean; // the student sent this answer to the teacher while still working
  // The OFFICIAL marking scheme: teacher only.
  scheme: {
    points: string[] | null;
    correctOption: string | null;
    acceptedAnswers: string[] | null;
    hasImage: boolean;
    blanks: { accepted: string[]; marks: number }[] | null; // fill_blank: per blank, in order
    pairs: { option: number; marks: number }[] | null; // match: per item, in order (option = 0-based choice number)
  };
};

/** The attempt and every answer with its scheme. Null if there is no such attempt. Two queries, asked at the same time. */
export async function getAttemptForReview(attemptId: number): Promise<{ attempt: ReviewAttempt; answers: ReviewAnswer[] } | null> {
  const attemptsPromise = query<ReviewAttempt>(
    `SELECT a.id, a.status, u.id AS "studentId", u.name AS "studentName", u.avatar_version AS "studentAvatarVersion", u.class_id AS "classId", c.name AS "className",
            s.name AS subject, t.name AS topic, a.level, a.total_mark AS "totalMark", a.max_total AS "maxTotal",
            a.started_at AS "startedAt", a.done_at AS "doneAt"
       FROM attempts a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN classes c ON c.id = u.class_id
       JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN topics t ON t.id = a.topic_id
      WHERE a.id = $1`,
    [attemptId],
  );

  const rowsPromise = query<{
    answerId: number; questionId: number; type: ReviewAnswer["type"]; text: string; options: string[] | null;
    items: string[] | null; blankCount: number | null; blanks: ReviewAnswer["scheme"]["blanks"]; pairs: ReviewAnswer["scheme"]["pairs"];
    maxMarks: number; imageUrl: string | null; answer: string; mark: number | null; awardedPoints: string[] | null;
    feedback: string | null; markedBy: ReviewAnswer["markedBy"]; needsReview: boolean; reviewReason: string | null;
    originalMark: number | null; originalFeedback: string | null; originalMarkedBy: ReviewAnswer["originalMarkedBy"];
    overriddenAt: Date | null; overriddenByName: string | null; overriddenById: number | null; overriddenByRole: "student" | "teacher" | "admin" | null; overriddenByAvatar: number | string | null;
    reviewedAt: Date | null; reviewedByName: string | null; sent: boolean;
    points: string[] | null; correctOption: number | null; acceptedAnswers: string[] | null; hasSchemeImage: boolean | null;
  }>(
    `SELECT ans.id AS "answerId", q.id AS "questionId", q.type, q.text, q.options, q.items, q.blank_count AS "blankCount", q.max_marks AS "maxMarks",
            q.image_url AS "imageUrl", ans.answer_text AS answer, ans.mark, ans.awarded_points AS "awardedPoints",
            ans.feedback, ans.marked_by AS "markedBy", ans.needs_review AS "needsReview", ans.review_reason AS "reviewReason",
            ans.original_mark AS "originalMark", ans.original_feedback AS "originalFeedback",
            ans.original_marked_by AS "originalMarkedBy", ans.overridden_at AS "overriddenAt", CASE WHEN ob.role = 'admin' THEN 'School' ELSE ob.name END AS "overriddenByName", ob.id AS "overriddenById", ob.role AS "overriddenByRole", ob.avatar_version AS "overriddenByAvatar", ans.reviewed_at AS "reviewedAt", CASE WHEN rb.role = 'admin' THEN 'School' ELSE rb.name END AS "reviewedByName",
            m.points, m.correct_option AS "correctOption", m.accepted_answers AS "acceptedAnswers", m.blanks, m.pairs,
            (m.image IS NOT NULL) AS "hasSchemeImage", (ans.sent_at IS NOT NULL) AS sent
       FROM answers ans
       JOIN questions q ON q.id = ans.question_id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
       LEFT JOIN users ob ON ob.id = ans.overridden_by
       LEFT JOIN users rb ON rb.id = ans.reviewed_by
      WHERE ans.attempt_id = $1
      ORDER BY q.id`,
    [attemptId],
  );
  const [attempts, rows] = await Promise.all([attemptsPromise, rowsPromise]);
  if (!attempts[0]) return null;

  const answers: ReviewAnswer[] = rows.map((r) => ({
    answerId: r.answerId,
    questionId: r.questionId,
    type: r.type,
    text: r.text,
    options: r.options,
    items: r.items,
    blankCount: r.blankCount,
    maxMarks: r.maxMarks,
    imageUrl: r.imageUrl,
    answer: r.answer,
    mark: r.mark,
    awardedPoints: r.awardedPoints,
    feedback: r.feedback,
    markedBy: r.markedBy,
    needsReview: r.needsReview,
    reviewReason: r.reviewReason,
    originalMark: r.originalMark,
    originalFeedback: r.originalFeedback,
    originalMarkedBy: r.originalMarkedBy,
    overriddenAt: r.overriddenAt,
    overriddenByName: r.overriddenByName,
    overriddenBy: r.overriddenById !== null && r.overriddenByRole !== null ? { id: r.overriddenById, role: r.overriddenByRole, avatarVersion: r.overriddenByAvatar } : null,
    reviewedAt: r.reviewedAt,
    reviewedByName: r.reviewedByName,
    sent: r.sent,
    scheme: {
      points: r.points,
      // For a multiple-choice question show the correct option's TEXT.
      correctOption: (r.type === "mcq" || r.type === "pic_mcq") && r.correctOption !== null ? (r.options?.[r.correctOption] ?? null) : null,
      acceptedAnswers: r.acceptedAnswers,
      hasImage: r.hasSchemeImage === true,
      blanks: r.blanks,
      pairs: r.pairs,
    },
  }));
  return { attempt: attempts[0], answers };
}

// --- fill_blank / match: is one entry right? (teacher's page only; same comparison the code marker uses) -------------

/** A fill_blank entry is right when it equals ANY accepted alternative (trimmed, spaces collapsed, ignoring case). */
export function blankEntryIsRight(entry: string, accepted: string[]): boolean {
  return entry.trim() !== "" && accepted.some((x) => normalise(x) === normalise(entry));
}

// --- settling an answer ------------------------------------------------------------------------------

export const MAX_FEEDBACK_CHARS = 2000;

/**
 * What the teacher typed as a mark: only a WHOLE number from 0 up to the question's maximum.
 * "2.5", "-1", "1e1", "abc" and "" are all refused. (Pure: no database.)
 */
export function checkMarkText(markText: string, maxMarks: number): { ok: true; mark: number } | { ok: false; error: string } {
  const text = markText.trim();
  if (!/^\d{1,4}$/.test(text)) return { ok: false, error: "The mark must be a whole number like 0, 1 or 2 (no decimals, no minus sign)." };
  const mark = Number(text);
  if (mark > maxMarks) return { ok: false, error: `The mark must be between 0 and ${maxMarks} for this question.` };
  return { ok: true, mark };
}

export type SettleResult = { ok: true; attemptId: number } | { ok: false; error: string };

/**
 * The teacher overrides the mark and the feedback of one answer.
 *  - the mark is checked against THIS question's maximum (read from the database, never from the browser)
 *  - the old mark, feedback and marker are copied to original_* the FIRST time only, so the AI's
 *    original is never lost, even after several overrides
 *  - marked_by becomes 'teacher', needs_review is cleared, overridden_at is set (this also locks the
 *    answer against the AI worker, see saveMark)
 *  - if the attempt is already done, its total is added up again (done_at does not move, so the chart
 *    dot stays where it was and only its height changes)
 * The attempt row is locked while we work, so this cannot interleave with the worker finishing it.
 * When teachers check the tests, a test that is not done yet is refused here: it is marked as a whole on the check page,
 * which lets in only the teachers of its subject and the Hakimov (lib/admin/checking.ts).
 */
export async function overrideAnswer(input: { answerId: number; markText: string; feedbackText: string; adminId: number }): Promise<SettleResult> {
  const feedback = input.feedbackText.trim();
  if (feedback.length > MAX_FEEDBACK_CHARS) return { ok: false, error: `The feedback is too long (most ${MAX_FEEDBACK_CHARS} characters).` };

  return withTransaction(async (client): Promise<SettleResult> => {
    const found = await client.query<{ attempt_id: number; max_marks: number; status: string }>(
      `SELECT ans.attempt_id, q.max_marks, a.status
         FROM answers ans
         JOIN attempts a ON a.id = ans.attempt_id
         JOIN questions q ON q.id = ans.question_id
        WHERE ans.id = $1
          FOR UPDATE OF a`,
      [input.answerId],
    );
    const row = found.rows[0];
    if (!row) return { ok: false, error: "That answer was not found." };
    if (row.status === "in_progress") return { ok: false, error: "This test has not been finished yet, so it cannot be marked." };
    if (row.status !== "done" && teachersMarkEverything()) {
      return { ok: false, error: "This test is still waiting to be checked. Mark it on the \"Tests to check\" page." };
    }

    const checked = checkMarkText(input.markText, row.max_marks);
    if (!checked.ok) return checked;

    await client.query(
      `UPDATE answers
          SET original_mark      = CASE WHEN overridden_at IS NULL THEN mark ELSE original_mark END,
              original_feedback  = CASE WHEN overridden_at IS NULL THEN feedback ELSE original_feedback END,
              original_marked_by = CASE WHEN overridden_at IS NULL THEN marked_by ELSE original_marked_by END,
              mark = $2, feedback = $3, marked_by = 'teacher', needs_review = false,
              overridden_by = $4, overridden_at = now(), marked_at = now()
        WHERE id = $1`,
      [input.answerId, checked.mark, feedback === "" ? null : feedback, input.adminId],
    );

    if (row.status === "done") {
      await client.query(
        `UPDATE attempts
            SET total_mark = (SELECT coalesce(sum(mark), 0)::int FROM answers WHERE attempt_id = $1)
          WHERE id = $1`,
        [row.attempt_id],
      );
    }
    return { ok: true, attemptId: row.attempt_id };
  });
}

// The one piece of SQL behind "keep the AI mark", shared by the single button and the bulk action.
// It only touches an answer that is flagged AND has never been overridden by a teacher.
// $3 = teachers check the tests: then only answers of DONE tests (a waiting test is settled on the check page).
const KEEP_AI_MARK_SQL = `UPDATE answers SET needs_review = false, reviewed_by = $2, reviewed_at = now()
      WHERE id = $1 AND needs_review AND overridden_at IS NULL
        AND (NOT $3::boolean OR EXISTS (SELECT 1 FROM attempts a WHERE a.id = answers.attempt_id AND a.status = 'done'))
      RETURNING attempt_id`;

/** "Mark as reviewed, keep AI mark": the mark stays exactly as the AI gave it, the flag goes away. */
export async function keepAiMark(answerId: number, adminId: number): Promise<SettleResult> {
  const done = await query<{ attempt_id: number }>(KEEP_AI_MARK_SQL, [answerId, adminId, teachersMarkEverything()]);
  return done[0] ? { ok: true, attemptId: done[0].attempt_id } : { ok: false, error: "That answer is not waiting for review (maybe it was already reviewed)." };
}

export const MAX_BULK_KEEP = 100;
const MAX_ANSWER_ID = 2_147_483_647; // the largest id the database column can hold

export type BulkKeepResult = { ok: true; kept: number } | { ok: false; error: string };

/** Thrown inside the transaction to undo everything (a private signal, never shown to anybody). */
class BulkKeepRefused extends Error {}

/**
 * "Keep AI mark" for several answers at once (at most MAX_BULK_KEEP per call).
 * ALL-OR-NOTHING inside one transaction: the same update as the single button runs for each answer, and if ANY of them
 * is not waiting for review any more (already reviewed by someone else, overridden by a teacher, or not an answer at
 * all) the whole batch is rolled back and nothing changes, so the teacher can reload the list and try again.
 * The ids are only pointers: the real checks happen in the database, so a made-up id changes nothing.
 */
export async function keepAiMarkBulk(answerIds: number[], staffId: number): Promise<BulkKeepResult> {
  if (answerIds.length === 0) return { ok: false, error: "Tick at least one answer first." };
  if (answerIds.length > MAX_BULK_KEEP) return { ok: false, error: `You can keep at most ${MAX_BULK_KEEP} answers at a time.` };
  if (!answerIds.every((id) => Number.isSafeInteger(id) && id > 0 && id <= MAX_ANSWER_ID)) return { ok: false, error: "Unknown answer." };

  const ids = [...new Set(answerIds)]; // the same answer ticked twice counts once
  try {
    await withTransaction(async (client) => {
      for (const id of ids) {
        const done = await client.query(KEEP_AI_MARK_SQL, [id, staffId, teachersMarkEverything()]);
        if (done.rowCount !== 1) throw new BulkKeepRefused();
      }
    });
  } catch (err) {
    if (err instanceof BulkKeepRefused) {
      return { ok: false, error: "Some of the ticked answers are no longer waiting for review (maybe someone else just dealt with them). Nothing was changed: reload the list and try again." };
    }
    throw err;
  }
  return { ok: true, kept: ids.length };
}
