// A student's own test attempts: start/resume, open, autosave, results, history.
//
// STUDENT CODE, so two hard rules:
//   1. It never reads the marking scheme table, and never selects the "awarded points" column
//      (that is scheme wording). A test scans this folder and fails if that changes.
//   2. EVERY query is tied to the logged-in student's id (`user_id = $…`). A student can
//      only ever open, save or look at their own attempts; for anyone else's we behave as
//      if the attempt does not exist.
import { query, withTransaction } from "../db";
import { isUniqueViolation } from "../pg-errors";
import { answerShape, isAnswered } from "../question-answer";
import { MAX_ANSWER_CHARS } from "../question-parts";
import { teachersMarkEverything } from "../teacher-checking";
import { STUDENT_UI_TYPES } from "./question-types";

export type Level = "AS" | "A2";
export type AttemptStatus = "in_progress" | "queued" | "marking" | "done";

// --- start or resume ---------------------------------------------------------------

export type StartResult =
  | { ok: true; attemptId: number; resumed: boolean }
  | { ok: false; error: string; reason?: "empty" | "cooldown" };

const MAX_RECENT_TOPIC_FINISHES = 2; // 1 initial attempt + 1 retake per 15 min (blocks MCQ/short brute-forcing)
const MAX_RECENT_STARTS = 10; // across all topics per 15 min (blocks AI-queue flooding)

/**
 * Start a test for one topic (level = null means AS and A2 together).
 * If the student already has an UNFINISHED attempt of the same test, that one is
 * resumed instead of creating a duplicate. The question list is fixed at the moment
 * the attempt is created (one empty `answers` row per question).
 * RETIRED questions are left out of a NEW attempt only: an unfinished one keeps its
 * questions and is resumed even if all of them have been retired since.
 */
export async function startOrResumeAttempt(userId: number, topicId: number, level: Level | null): Promise<StartResult> {
  const findOpen = async (): Promise<number | undefined> => {
    const rows = await query<{ id: number }>(
      `SELECT id FROM attempts
        WHERE user_id = $1 AND status = 'in_progress' AND topic_id = $2 AND level IS NOT DISTINCT FROM $3::text`,
      [userId, topicId, level],
    );
    return rows[0]?.id;
  };

  // The three reads do not depend on each other, so they run at the same time (one wait, not three).
  // They are looked at in this order: unknown topic, resume, no questions, then the cooldowns.
  const [[topic], open, [limits]] = await Promise.all([
    query<{ subject_id: number; n: number }>(
      `SELECT t.subject_id, count(q.id)::int AS n
         FROM topics t
         LEFT JOIN questions q ON q.topic_id = t.id AND ($2::text IS NULL OR q.level = $2::text) AND q.type = ANY($3::text[])
                              AND q.retired_at IS NULL
        WHERE t.id = $1
        GROUP BY t.id`,
      [topicId, level, STUDENT_UI_TYPES],
    ),
    findOpen(),
    // Cooldown counts: prevent MCQ/short-answer brute-forcing and AI queue flooding.
    query<{ topic_recent: number; total_recent: number }>(
      `SELECT count(*) FILTER (
                WHERE topic_id = $2 AND level IS NOT DISTINCT FROM $3::text
                  AND finished_at IS NOT NULL AND finished_at >= now() - interval '15 minutes'
              )::int AS topic_recent,
              count(*) FILTER (
                WHERE started_at >= now() - interval '15 minutes'
              )::int AS total_recent
         FROM attempts
        WHERE user_id = $1`,
      [userId, topicId, level],
    ),
  ]);
  if (!topic) return { ok: false, error: "That topic does not exist.", reason: "empty" };
  if (open) return { ok: true, attemptId: open, resumed: true };

  if (topic.n === 0) return { ok: false, error: "There are no questions for that choice yet.", reason: "empty" };

  if (limits && limits.topic_recent >= MAX_RECENT_TOPIC_FINISHES) {
    return { ok: false, error: "Please wait a few minutes before retaking this test.", reason: "cooldown" };
  }
  if (limits && limits.total_recent >= MAX_RECENT_STARTS) {
    return { ok: false, error: "You have started too many tests recently. Please wait a few minutes.", reason: "cooldown" };
  }

  try {
    // ONE statement creates the attempt and its empty answers. A single statement is all-or-nothing by itself,
    // so no BEGIN / COMMIT round trips are needed (that was 4 waits instead of 1).
    const created = await query<{ id: number }>(
      `WITH new_attempt AS (
         INSERT INTO attempts (user_id, subject_id, topic_id, level) VALUES ($1, $2, $3, $4::text) RETURNING id
       ), pool AS (
         SELECT q.id, COALESCE(q.difficulty, CASE WHEN q.type <> 'long' THEN 1 WHEN q.max_marks <= 2 THEN 1 WHEN q.max_marks <= 4 THEN 2 ELSE 3 END) AS tier
           FROM questions q
          WHERE q.topic_id = $3 AND ($4::text IS NULL OR q.level = $4::text) AND q.type = ANY($5::text[]) AND q.retired_at IS NULL
       ), new_answers AS (
         INSERT INTO answers (attempt_id, question_id)
         SELECT na.id, p.id FROM new_attempt na, pool p
          WHERE p.tier = (SELECT min(tier) FROM pool)
       )
       SELECT id FROM new_attempt`,
      [userId, topic.subject_id, topicId, level, STUDENT_UI_TYPES],
    );
    return { ok: true, attemptId: created[0].id, resumed: false };
  } catch (err) {
    // Double click / second tab: the database refused a duplicate open attempt. Use the first one.
    if (isUniqueViolation(err)) {
      const existing = await findOpen();
      if (existing) return { ok: true, attemptId: existing, resumed: true };
    }
    throw err;
  }
}

/**
 * "Add the next questions": adds the next difficulty step (medium, then harder) of the SAME topic and level to the
 * student's OWN unfinished test. Nothing else changes; answers already typed stay. Returns how many were added.
 */
export async function addMoreQuestions(userId: number, attemptId: number): Promise<number> {
  const rows = await query<{ n: number }>(
    `WITH att AS (
       SELECT id, topic_id, level FROM attempts WHERE id = $1 AND user_id = $2 AND status = 'in_progress' FOR UPDATE
     ), pool AS (
       SELECT q.id, COALESCE(q.difficulty, CASE WHEN q.type <> 'long' THEN 1 WHEN q.max_marks <= 2 THEN 1 WHEN q.max_marks <= 4 THEN 2 ELSE 3 END) AS tier
         FROM att, questions q
        WHERE q.topic_id = att.topic_id AND (att.level IS NULL OR q.level = att.level) AND q.type = ANY($3::text[]) AND q.retired_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM answers an WHERE an.attempt_id = att.id AND an.question_id = q.id)
     ), ins AS (
       INSERT INTO answers (attempt_id, question_id)
       SELECT att.id, p.id FROM att, pool p WHERE p.tier = (SELECT min(tier) FROM pool)
       ON CONFLICT DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS n FROM ins`,
    [attemptId, userId, STUDENT_UI_TYPES],
  );
  return rows[0]?.n ?? 0;
}

// --- start again with the new questions ----------------------------------------------

export type RestartResult =
  | { ok: true; attemptId: number }
  | { ok: false; reason: "not_found" | "nothing_replaced" | "empty" | "cooldown"; subjectId?: number };

/**
 * "Start again": an UNFINISHED test that contains RETIRED questions (e.g. picture questions replaced by text versions)
 * is thrown away (the attempt and its unsubmitted answers; answers go with it, ON DELETE CASCADE) and a fresh test
 * of the same topic + level is started with the questions in use now. Only this student's own attempt, only while it
 * is still in progress (never a finished / marked one), and only when it really has a retired question.
 * Before anything is removed it checks that the topic still has questions, so the student is never left with nothing.
 */
export async function restartAttemptWithNewQuestions(userId: number, attemptId: number): Promise<RestartResult> {
  const removed = await withTransaction(async (client) => {
    const rows = await client.query<{ subject_id: number; topic_id: number | null; level: Level | null; retired: number; in_use: number }>(
      `SELECT a.subject_id, a.topic_id, a.level,
              -- a test with an answer already sent to the teacher is never thrown away
              (CASE WHEN EXISTS (SELECT 1 FROM answers s WHERE s.attempt_id = a.id AND s.sent_at IS NOT NULL) THEN 0 ELSE
              (SELECT count(*) FROM answers an JOIN questions q ON q.id = an.question_id
                WHERE an.attempt_id = a.id AND q.retired_at IS NOT NULL) END)::int AS retired,
              (SELECT count(*) FROM questions q
                WHERE q.topic_id = a.topic_id AND (a.level IS NULL OR q.level = a.level)
                  AND q.type = ANY($3::text[]) AND q.retired_at IS NULL)::int AS in_use
         FROM attempts a
        WHERE a.id = $1 AND a.user_id = $2 AND a.status = 'in_progress'
        FOR UPDATE OF a`,
      [attemptId, userId, STUDENT_UI_TYPES],
    );
    const a = rows.rows[0];
    if (!a || a.topic_id === null) return { ok: false as const, reason: "not_found" as const };
    if (a.retired === 0) return { ok: false as const, reason: "nothing_replaced" as const };
    if (a.in_use === 0) return { ok: false as const, reason: "empty" as const, subjectId: a.subject_id };
    await client.query("DELETE FROM attempts WHERE id = $1 AND user_id = $2 AND status = 'in_progress'", [attemptId, userId]);
    return { ok: true as const, topicId: a.topic_id, level: a.level, subjectId: a.subject_id };
  });
  if (!removed.ok) return removed;
  const started = await startOrResumeAttempt(userId, removed.topicId, removed.level);
  if (!started.ok) return { ok: false, reason: started.reason === "cooldown" ? "cooldown" : "empty", subjectId: removed.subjectId };
  return { ok: true, attemptId: started.attemptId };
}

// --- the test page -------------------------------------------------------------------

/** Every question type a student can answer (the list the catalogue and "start a test" allow is STUDENT_UI_TYPES). */
export type QuestionType = "long" | "short" | "mcq" | "fill_blank" | "match" | "pic_mcq";

export type TestQuestion = {
  id: number;
  type: QuestionType;
  text: string; // fill_blank: the text with {{1}}, {{2}} ... markers where the blanks go
  options: string[] | null; // mcq, pic_mcq (always A-D) and match: the choices (which one is right is NOT sent)
  items: string[] | null; // match: the numbered items on the left (the choices are `options`)
  blankCount: number | null; // fill_blank: how many blanks the text has
  maxMarks: number;
  imageUrl: string | null;
  answer: string; // what the student has saved so far (mcq: the chosen option's index; fill_blank / match: JSON text, see lib/question-answer.ts)
  sent: boolean; // the student pressed "Send to teacher" for this answer: it is locked and the teacher can check it now
};

export type AttemptInfo = {
  id: number;
  status: AttemptStatus;
  subject: string;
  topic: string | null;
  level: string | null;
  nextTier: number | null; // 2 or 3 when there are more (harder) questions the student can still add, else null
  replacedCount: number; // how many of this test's questions have been retired (replaced) since it was started
};

/**
 * The attempt and its questions, or null if it is missing OR belongs to someone else.
 * The two queries do not depend on each other, so they run at the same time (one wait, not two). The
 * questions query is tied to the student too (it joins the attempt row on `user_id`), so someone else's
 * attempt returns no rows even though nothing waits for the first query.
 */
export async function getTestForUser(
  attemptId: number,
  userId: number,
): Promise<{ attempt: AttemptInfo; questions: TestQuestion[] } | null> {
  const [attempts, questions] = await Promise.all([
    query<AttemptInfo>(
      `SELECT a.id, a.status, s.name AS subject, t.name AS topic, a.level,
              (SELECT min(COALESCE(q.difficulty, CASE WHEN q.type <> 'long' THEN 1 WHEN q.max_marks <= 2 THEN 1 WHEN q.max_marks <= 4 THEN 2 ELSE 3 END))
                 FROM questions q
                WHERE q.topic_id = a.topic_id AND (a.level IS NULL OR q.level = a.level) AND q.type = ANY($3::text[]) AND q.retired_at IS NULL
                  AND NOT EXISTS (SELECT 1 FROM answers an2 WHERE an2.attempt_id = a.id AND an2.question_id = q.id))::int AS "nextTier",
              (SELECT count(*) FROM answers an JOIN questions q ON q.id = an.question_id
                WHERE an.attempt_id = a.id AND q.retired_at IS NOT NULL)::int AS "replacedCount"
         FROM attempts a
         JOIN subjects s ON s.id = a.subject_id
         LEFT JOIN topics t ON t.id = a.topic_id
        WHERE a.id = $1 AND a.user_id = $2`,
      [attemptId, userId, STUDENT_UI_TYPES],
    ),
    query<TestQuestion>(
      `SELECT q.id, q.type, q.text, q.options, q.items, q.blank_count AS "blankCount", q.max_marks AS "maxMarks",
              q.image_url AS "imageUrl", ans.answer_text AS answer, (ans.sent_at IS NOT NULL) AS sent
         FROM attempts a
         JOIN answers ans ON ans.attempt_id = a.id
         JOIN questions q ON q.id = ans.question_id
        WHERE a.id = $1 AND a.user_id = $2
        ORDER BY q.id`,
      [attemptId, userId],
    ),
  ]);
  if (!attempts[0]) return null;
  return { attempt: attempts[0], questions };
}

// --- autosave ------------------------------------------------------------------------

/**
 *  saved      the answer is stored
 *  not_found  no such attempt for this student (or the question is not in it)
 *  finished   the attempt is already finished: it can no longer be changed
 *  invalid    the answer itself is not acceptable (too long, or not one of the mcq options)
 *  stale      a NEWER save of this answer was already stored, so this late one was ignored
 *             (nothing is lost: the newer text is the one that counts)
 */
export type SaveResult = "saved" | "not_found" | "finished" | "invalid" | "stale" | "locked";

// The longest answer text (20,000 characters). Shared with the test page (lib/question-parts.ts): a multi-part long answer is
// still ONE text ("▶ (a)" header lines + the answer per part), and each part's box is limited so the whole text fits.

/**
 * Save one answer (autosave calls this while the student types). ONE statement:
 *  - the attempt must be this student's AND still in progress,
 *  - FOR SHARE makes "Finish" wait for a save that is in flight (and vice versa), so a
 *    late autosave can never slip in after the answers were marked,
 *  - `seq` is a number that grows with every save the test page sends. A save older than the
 *    one already stored is ignored, so a slow request that arrives late can never overwrite
 *    a newer answer (last write wins, even if requests arrive out of order),
 *  - the answer is checked against the question type (mcq must be a real option number; fill_blank must be a JSON list with
 *    exactly one short text per blank; match must be a JSON list with one choice number (or null) per item, each choice a real one).
 *    The shape of the JSON is looked at in code first (lib/question-answer.ts) and handed to the statement as `$6`, so the
 *    question's own counts are compared INSIDE the same statement: still one round trip, and bad JSON can never reach a ::jsonb cast
 *    (`$4::text::jsonb`: the extra ::text keeps Postgres from reading the parameter itself as JSON).
 */
export async function saveAnswer(
  userId: number,
  attemptId: number,
  questionId: number,
  text: string,
  seq: number = Date.now(),
): Promise<SaveResult> {
  if (text.length > MAX_ANSWER_CHARS) return "invalid";
  const shape = answerShape(text); // only fill_blank / match care about it

  const saved = await query<{ id: number }>(
    `WITH mine AS (
       SELECT id FROM attempts WHERE id = $2 AND user_id = $1 AND status = 'in_progress' FOR SHARE
     )
     UPDATE answers ans
        SET answer_text = $4, save_seq = $5, updated_at = now()
       FROM mine, questions q
      WHERE ans.attempt_id = mine.id AND ans.question_id = $3 AND q.id = ans.question_id
        AND ans.sent_at IS NULL
        AND ans.save_seq <= $5
        AND CASE q.type
              WHEN 'mcq' THEN
                CASE WHEN $4 = '' THEN true
                     WHEN $4 ~ '^[0-9]$' THEN $4::int < jsonb_array_length(q.options)
                     ELSE false END
              WHEN 'pic_mcq' THEN
                CASE WHEN $4 = '' THEN true
                     WHEN $4 ~ '^[0-9]$' THEN $4::int < jsonb_array_length(q.options)
                     ELSE false END
              WHEN 'short' THEN length($4) <= 500
              WHEN 'fill_blank' THEN
                CASE $6::text WHEN 'empty' THEN true
                              WHEN 'strings' THEN jsonb_array_length($4::text::jsonb) = q.blank_count
                              ELSE false END
              WHEN 'match' THEN
                CASE $6::text WHEN 'empty' THEN true
                              WHEN 'numbers' THEN jsonb_array_length($4::text::jsonb) = jsonb_array_length(q.items)
                                AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements($4::text::jsonb) e
                                                 WHERE jsonb_typeof(e) = 'number' AND (e #>> '{}')::int >= jsonb_array_length(q.options))
                              ELSE false END
              ELSE true
            END
      RETURNING ans.id`,
    [userId, attemptId, questionId, text, seq, shape],
  );
  if (saved.length > 0) return "saved";

  // Nothing was saved: find out why, so the page can say the right thing.
  const [attempt] = await query<{ status: AttemptStatus; newer: boolean; sent: boolean }>(
    `SELECT a.status,
            EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.question_id = $3 AND ans.save_seq > $4) AS newer,
            EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.question_id = $3 AND ans.sent_at IS NOT NULL) AS sent
       FROM attempts a WHERE a.id = $1 AND a.user_id = $2`,
    [attemptId, userId, questionId, seq],
  );
  if (!attempt) return "not_found";
  if (attempt.status !== "in_progress") return "finished";
  if (attempt.sent) return "locked"; // already sent to the teacher: it can no longer be changed
  if (attempt.newer) return "stale";
  return "invalid";
}

// --- send one answer to the teacher while the test is still going ---------------------------

/**
 *  sent       the answer is now with the teacher (locked for the student)
 *  already    it was sent before (nothing changes)
 *  empty      there is nothing written / chosen yet, so there is nothing to send
 *  finished   the test is already finished
 *  not_found  no such test / question for this student
 */
export type SendResult = "sent" | "already" | "empty" | "finished" | "not_found";

/**
 * "Send to teacher" for ONE answer of the student's OWN unfinished test. The student's latest text must already be saved
 * (the test page saves first). Only a real answer can be sent; once sent it is locked (saveAnswer refuses it) and the
 * teacher can check it. Marks stay hidden from the student until the whole test is checked.
 */
export async function sendAnswer(userId: number, attemptId: number, questionId: number): Promise<SendResult> {
  if (!teachersMarkEverything()) return "not_found"; // sending only exists while teachers check the tests
  const [row] = await query<{ status: AttemptStatus; type: QuestionType; answer: string; sent: boolean }>(
    `SELECT a.status, q.type, ans.answer_text AS answer, (ans.sent_at IS NOT NULL) AS sent
       FROM attempts a
       JOIN answers ans ON ans.attempt_id = a.id AND ans.question_id = $3
       JOIN questions q ON q.id = ans.question_id
      WHERE a.id = $1 AND a.user_id = $2`,
    [attemptId, userId, questionId],
  );
  if (!row) return "not_found";
  if (row.type === "pic_mcq") return "not_found"; // picture multiple choice is marked at once at Finish: there is nothing to send
  if (row.status !== "in_progress") return "finished";
  if (row.sent) return "already";
  if (!isAnswered(row.type, row.answer)) return "empty";
  const done = await query(
    `WITH mine AS (SELECT id FROM attempts WHERE id = $2 AND user_id = $1 AND status = 'in_progress' FOR SHARE)
     UPDATE answers ans SET sent_at = now()
       FROM mine
      WHERE ans.attempt_id = mine.id AND ans.question_id = $3 AND ans.sent_at IS NULL
      RETURNING ans.id`,
    [userId, attemptId, questionId],
  );
  return done.length > 0 ? "sent" : "already";
}

// --- results, history, status ----------------------------------------------------------

export type ResultRow = {
  questionId: number;
  type: QuestionType;
  text: string;
  options: string[] | null;
  items: string[] | null; // match: the numbered items
  blankCount: number | null; // fill_blank: number of blanks
  maxMarks: number;
  imageUrl: string | null;
  answer: string;
  mark: number | null; // null = not marked yet
  markedBy: "code" | "ai" | "teacher" | null;
  feedback: string | null; // written for the student by the marker (never the scheme itself)
  needsReview: boolean; // the mark is provisional: a teacher will look at it
};

export type AttemptListRow = {
  id: number;
  status: AttemptStatus;
  startedAt: Date;
  subject: string;
  topic: string | null;
  level: string | null;
  totalMark: number | null;
  maxTotal: number | null;
};

/**
 * The marks of one attempt. Null if it is missing OR belongs to someone else. NEVER includes the scheme.
 * Both queries run at the same time and both are tied to `user_id` (see getTestForUser).
 *
 * When teachers check the tests, a test that is not 'done' gives NO marks, feedback, marker or total: teachers save
 * draft marks before they finish, and the student must not see them. This is decided inside the SQL, so the drafts
 * never even leave the database. (With automatic marking the marks known so far are shown, as before.)
 */
export async function getResultsForUser(
  attemptId: number,
  userId: number,
): Promise<{ attempt: AttemptListRow; rows: ResultRow[] } | null> {
  const partMarksVisible = !teachersMarkEverything();
  const [attempts, rows] = await Promise.all([
    query<AttemptListRow>(
      `SELECT a.id, a.status, a.started_at AS "startedAt", s.name AS subject, t.name AS topic, a.level,
              CASE WHEN a.status = 'done' THEN a.total_mark END AS "totalMark", a.max_total AS "maxTotal"
         FROM attempts a
         JOIN subjects s ON s.id = a.subject_id
         LEFT JOIN topics t ON t.id = a.topic_id
        WHERE a.id = $1 AND a.user_id = $2`,
      [attemptId, userId],
    ),
    query<ResultRow>(
      `SELECT q.id AS "questionId", q.type, q.text, q.options, q.items, q.blank_count AS "blankCount", q.max_marks AS "maxMarks",
              q.image_url AS "imageUrl", ans.answer_text AS answer,
              CASE WHEN a.status = 'done' OR $3::boolean THEN ans.mark END AS mark,
              CASE WHEN a.status = 'done' OR $3::boolean THEN ans.marked_by END AS "markedBy",
              CASE WHEN a.status = 'done' OR $3::boolean THEN ans.feedback END AS feedback,
              (ans.needs_review AND (a.status = 'done' OR $3::boolean)) AS "needsReview"
         FROM attempts a
         JOIN answers ans ON ans.attempt_id = a.id
         JOIN questions q ON q.id = ans.question_id
        WHERE a.id = $1 AND a.user_id = $2
        ORDER BY q.id`,
      [attemptId, userId, partMarksVisible],
    ),
  ]);
  if (!attempts[0]) return null;
  return { attempt: attempts[0], rows };
}

/** My attempts, newest first (optionally only the unfinished ones). One query, newest 100. */
export async function listMyAttempts(userId: number, onlyUnfinished = false): Promise<AttemptListRow[]> {
  return query<AttemptListRow>(
    `SELECT a.id, a.status, a.started_at AS "startedAt", s.name AS subject, t.name AS topic, a.level,
            CASE WHEN a.status = 'done' THEN a.total_mark END AS "totalMark", a.max_total AS "maxTotal"
       FROM attempts a
       JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN topics t ON t.id = a.topic_id
      WHERE a.user_id = $1 ${onlyUnfinished ? "AND a.status = 'in_progress'" : ""}
      ORDER BY a.started_at DESC
      LIMIT 100`,
    [userId],
  );
}

/** Just the status of one of MY attempts (the results page polls this). Null if not mine. */
export async function getAttemptStatus(attemptId: number, userId: number): Promise<AttemptStatus | null> {
  const rows = await query<{ status: AttemptStatus }>("SELECT status FROM attempts WHERE id = $1 AND user_id = $2", [
    attemptId,
    userId,
  ]);
  return rows[0]?.status ?? null;
}
