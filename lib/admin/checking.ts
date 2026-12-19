// Teachers check the tests (see lib/marking/mode.ts): the "Tests to check" list, who may check what, and saving the marks.
//
// WHO MAY CHECK A TEST (one SQL rule, mayCheckSql, used by the list, the page and both actions, decided on every request):
//   - the Main Admin: every test;
//   - an APPROVED teacher: only tests of the subjects ticked for them on /admin/teachers (table teacher_subjects);
//   - anybody else: nothing.
// A test you may not check behaves exactly like one that does not exist. A subject with no approved teacher goes to the
// Main Admin (it is what their list shows by default).
//
// ADMIN CODE: this handles marks the student must not see yet. Never import it from student-side code.
import type { PoolClient } from "pg";
import { query, withTransaction } from "../db";
import { markByCode } from "../marking/mark-by-code";
import { teachersMarkEverything } from "../marking/mode";
import { completeAttempt } from "../marking/totals";
import { checkMarkText, MAX_FEEDBACK_CHARS, type ReviewAnswer } from "./review";

export const CHECK_PAGE_SIZE = 50;
const MAX_ID = 2_147_483_647; // the largest id the database column can hold

/** An id typed into the address bar or sent by a browser: digits only and within range, else null. */
export function parseCheckId(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,10}$/.test(value)) return null;
  const id = Number(value);
  return id >= 1 && id <= MAX_ID ? id : null;
}

// A test waiting for a teacher: a FINISHED one ('marking' = one the AI worker had taken before it was switched off), or a
// test the student is still working on that has answers they sent ("Send to teacher") which nobody has marked yet.
const WAITING_SQL = `(a.status IN ('queued', 'marking')
  OR (a.status = 'in_progress' AND EXISTS (SELECT 1 FROM answers sa WHERE sa.attempt_id = a.id AND sa.sent_at IS NOT NULL AND sa.mark IS NULL)))`;

// When it started waiting: finished time, or (unfinished test) the oldest sent answer still unmarked.
const WAITING_SINCE_SQL = `coalesce(a.finished_at, a.queued_at,
  (SELECT min(sa.sent_at) FROM answers sa WHERE sa.attempt_id = a.id AND sa.sent_at IS NOT NULL AND sa.mark IS NULL))`;

// "The subject of attempt a has at least one approved teacher."
const HAS_TEACHER_SQL = `EXISTS (SELECT 1 FROM teacher_subjects ts JOIN users t ON t.id = ts.teacher_id
                                 WHERE ts.subject_id = a.subject_id AND t.role = 'teacher' AND t.teacher_status = 'approved')`;

/** "The user in this parameter may check attempt a." The role and status are read from the database, not from a cookie. */
function mayCheckSql(userParam: string): string {
  return `EXISTS (SELECT 1 FROM users v WHERE v.id = ${userParam}
             AND (v.role = 'admin'
                  OR (v.role = 'teacher' AND v.teacher_status = 'approved'
                      AND EXISTS (SELECT 1 FROM teacher_subjects mine WHERE mine.teacher_id = v.id AND mine.subject_id = a.subject_id))))`;
}

export type CheckViewer = { id: number; role: "student" | "teacher" | "admin" };

/** The subjects ticked for one teacher (A-Z). */
export async function listMySubjects(teacherId: number): Promise<{ id: number; name: string }[]> {
  return query<{ id: number; name: string }>(
    "SELECT s.id, s.name FROM teacher_subjects ts JOIN subjects s ON s.id = ts.subject_id WHERE ts.teacher_id = $1 ORDER BY lower(s.name)",
    [teacherId],
  );
}

export type CheckingSummary = {
  waiting: number; // every waiting test this person may check
  noTeacher: number; // of those, the ones whose subject has no approved teacher (the Main Admin's own share)
  oldest: Date | null;
  uncovered: { subject: string; waiting: number }[]; // subjects with waiting tests and no approved teacher
};

/** The numbers for the dashboards. One query. */
export async function getCheckingSummary(viewerId: number): Promise<CheckingSummary> {
  const rows = await query<{ subject: string; waiting: number; oldest: Date | null; hasTeacher: boolean }>(
    `SELECT s.name AS subject, count(*)::int AS waiting, min(${WAITING_SINCE_SQL}) AS oldest,
            ${HAS_TEACHER_SQL} AS "hasTeacher"
       FROM attempts a
       JOIN subjects s ON s.id = a.subject_id
      WHERE ${WAITING_SQL} AND ${mayCheckSql("$1")}
      GROUP BY a.subject_id, s.name
      ORDER BY lower(s.name)`,
    [viewerId],
  );
  const uncovered = rows.filter((r) => !r.hasTeacher).map((r) => ({ subject: r.subject, waiting: r.waiting }));
  const times = rows.flatMap((r) => (r.oldest ? [r.oldest.getTime()] : []));
  return {
    waiting: rows.reduce((sum, r) => sum + r.waiting, 0),
    noTeacher: uncovered.reduce((sum, r) => sum + r.waiting, 0),
    oldest: times.length > 0 ? new Date(Math.min(...times)) : null,
    uncovered,
  };
}

export type CheckListRow = {
  attemptId: number;
  studentId: number;
  studentName: string;
  studentAvatarVersion: number | string | null; // picture version number only
  className: string | null;
  subject: string;
  topic: string | null;
  level: string | null;
  finishedAt: Date | null; // for a test still in progress: when its oldest unmarked sent answer was sent
  inProgress: boolean; // the student has not finished yet; only the answers they sent can be checked now
};

/**
 * One page of the waiting tests this person may check, OLDEST FIRST.
 * `all` only matters for the Main Admin: false = only subjects with no approved teacher, true = every waiting test.
 * A teacher always gets exactly their own subjects, whatever `all` says.
 */
export async function listTestsToCheck(viewer: CheckViewer, options: { all: boolean; page: number }): Promise<{ rows: CheckListRow[]; total: number }> {
  if (!teachersMarkEverything()) return { rows: [], total: 0 };
  const page = Number.isSafeInteger(options.page) && options.page >= 1 ? Math.min(options.page, 100_000) : 1;
  const onlyUncovered = viewer.role === "admin" && !options.all ? `AND NOT ${HAS_TEACHER_SQL}` : "";
  const where = `${WAITING_SQL} AND ${mayCheckSql("$1")} ${onlyUncovered}`;

  const found = await query<CheckListRow & { total: number }>(
    `SELECT a.id AS "attemptId", u.id AS "studentId", u.name AS "studentName", u.avatar_version AS "studentAvatarVersion",
            c.name AS "className", s.name AS subject, t.name AS topic, a.level,
            ${WAITING_SINCE_SQL} AS "finishedAt", (a.status = 'in_progress') AS "inProgress", (count(*) OVER ())::int AS total
       FROM attempts a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN classes c ON c.id = u.class_id
       JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN topics t ON t.id = a.topic_id
      WHERE ${where}
      ORDER BY ${WAITING_SINCE_SQL} ASC NULLS LAST, a.id ASC
      LIMIT ${CHECK_PAGE_SIZE} OFFSET ${(page - 1) * CHECK_PAGE_SIZE}`,
    [viewer.id],
  );
  if (found.length > 0) return { rows: found.map(({ total: _total, ...row }) => row), total: found[0].total };
  if (page === 1) return { rows: [], total: 0 };
  const [{ count }] = await query<{ count: number }>(`SELECT count(*)::int AS count FROM attempts a WHERE ${where}`, [viewer.id]);
  return { rows: [], total: count };
}

export type CheckAccess = {
  state: "waiting" | "done";
  finishedAt: Date | null;
  checkedByName: string | null;
  checkedAt: Date | null;
  inProgress: boolean; // the student is still working: only the sent answers can be marked, and the test cannot be finished yet
  awayCount: number; // how many times the student left the test page
  awaySeconds: number; // ... and for how long in all
  pasteBlocks: number; // blocked paste / drop attempts
  copyBlocks: number; // blocked copy / cut attempts
};

/**
 * May this person open this test on the check page? Null when it does not exist, is not finished by the student, or
 * belongs to a subject they do not check (all three look the same). A test that is already done says so.
 */
export async function getCheckAccess(viewerId: number, attemptId: number): Promise<CheckAccess | null> {
  if (!teachersMarkEverything()) return null;
  const rows = await query<{ status: string; finishedAt: Date | null; checkedByName: string | null; checkedAt: Date | null; awayCount: number; awaySeconds: number; pasteBlocks: number; copyBlocks: number }>(
    `SELECT a.status, a.finished_at AS "finishedAt", CASE WHEN cb.role = 'admin' THEN 'School' ELSE cb.name END AS "checkedByName", a.checked_at AS "checkedAt",
            a.away_count AS "awayCount", a.away_seconds AS "awaySeconds", a.paste_blocks AS "pasteBlocks", a.copy_blocks AS "copyBlocks"
       FROM attempts a
       LEFT JOIN users cb ON cb.id = a.checked_by
      WHERE a.id = $1
        AND (a.status <> 'in_progress' OR EXISTS (SELECT 1 FROM answers sa WHERE sa.attempt_id = a.id AND sa.sent_at IS NOT NULL))
        AND ${mayCheckSql("$2")}`,
    [attemptId, viewerId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    state: row.status === "done" ? "done" : "waiting",
    finishedAt: row.finishedAt,
    checkedByName: row.checkedByName,
    checkedAt: row.checkedAt,
    inProgress: row.status === "in_progress",
    awayCount: row.awayCount,
    awaySeconds: row.awaySeconds,
    pasteBlocks: row.pasteBlocks,
    copyBlocks: row.copyBlocks,
  };
}

/**
 * What the answer key suggests for this answer, as a HINT next to the mark box (the teacher still types the mark).
 * Null for written (long) answers and for questions without a key. (Pure.)
 */
export function suggestMark(a: ReviewAnswer): number | null {
  if (a.type === "long") return null;
  const s = a.scheme;
  if (a.type === "mcq" || a.type === "pic_mcq") {
    if (s.correctOption === null) return null;
    const chosen = /^\d+$/.test(a.answer.trim()) ? a.options?.[Number(a.answer)] : undefined;
    return chosen === s.correctOption ? a.maxMarks : 0;
  }
  const hasKey =
    (a.type === "short" && (s.acceptedAnswers?.length ?? 0) > 0) ||
    (a.type === "fill_blank" && (s.blanks?.length ?? 0) > 0) ||
    (a.type === "match" && (s.pairs?.length ?? 0) > 0);
  if (!hasKey) return null;
  return markByCode({
    type: a.type,
    maxMarks: a.maxMarks,
    answerText: a.answer,
    correctOption: null,
    acceptedAnswers: s.acceptedAnswers,
    blanks: s.blanks,
    pairs: s.pairs,
  });
}

// --- saving -------------------------------------------------------------------------------------------

/** What the form sent for one answer. null = that field was not sent at all (then nothing is changed). */
export type CheckEntry = { markText: string | null; feedbackText: string | null };

export type CheckResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "already_checked" | "invalid"; error: string; problems?: string[] };

export const CHECK_NOT_FOUND = "That test was not found.";

type AnswerRow = { id: number; mark: number | null; feedback: string | null; marked_by: string | null; overridden_at: Date | null; max_marks: number };
type Change = { id: number; mark: number | null; feedback: string | null; changed: boolean; keepOriginal: boolean };

/**
 * "Save for later" (finish = false) or "Finish checking and send to student" (finish = true), in ONE transaction.
 *  - the attempt row is locked first; permission and "still waiting" are checked again inside the transaction, so a second
 *    teacher who finishes later changes nothing
 *  - every mark is a whole number from 0 to THAT question's maximum (read from the database)
 *  - all-or-nothing: one bad mark and nothing is saved
 *  - an automatic (code / AI) mark that the teacher changes is kept in original_* (like overrideAnswer does)
 *  - save for later never changes the status; finishing needs a mark for every answer, then adds up and sets 'done'
 */
export async function saveCheck(input: { viewerId: number; attemptId: number; finish: boolean; entry: (answerId: number) => CheckEntry }): Promise<CheckResult> {
  const notFound: CheckResult = { ok: false, reason: "not_found", error: CHECK_NOT_FOUND };
  if (!teachersMarkEverything()) return notFound;

  return withTransaction(async (client: PoolClient): Promise<CheckResult> => {
    const locked = await client.query<{ status: string; checked_by: number | null }>(
      "SELECT status, checked_by FROM attempts WHERE id = $1 FOR UPDATE",
      [input.attemptId],
    );
    const attempt = locked.rows[0];
    if (!attempt) return notFound;
    // A separate statement AFTER the lock, so it sees the newest assignments and approval.
    const allowed = await client.query(`SELECT 1 FROM attempts a WHERE a.id = $1 AND ${mayCheckSql("$2")}`, [input.attemptId, input.viewerId]);
    const inProgress = attempt.status === "in_progress";
    if (allowed.rows.length === 0) return notFound;
    if (inProgress) {
      // The student is still working: only answers they SENT can be marked, and the test cannot be finished yet.
      const anySent = await client.query("SELECT 1 FROM answers WHERE attempt_id = $1 AND sent_at IS NOT NULL LIMIT 1", [input.attemptId]);
      if (anySent.rows.length === 0) return notFound;
      if (input.finish) {
        return { ok: false, reason: "invalid", error: "The student has not finished the test yet. You can save the marks for the answers they sent; finish checking after they hand in the test. Nothing was saved." };
      }
    }
    if (attempt.status === "done") {
      const who = attempt.checked_by === input.viewerId ? "you" : "someone else";
      return { ok: false, reason: "already_checked", error: `This test has already been checked by ${who}. Nothing was changed.` };
    }

    const answers = await client.query<AnswerRow & { sent: boolean }>(
      `SELECT ans.id, ans.mark, ans.feedback, ans.marked_by, ans.overridden_at, q.max_marks, (ans.sent_at IS NOT NULL) AS sent
         FROM answers ans JOIN questions q ON q.id = ans.question_id
        WHERE ans.attempt_id = $1
        ORDER BY q.id`, // the same order as the page, so "Question 3" means the same on both
      [input.attemptId],
    );

    const problems: string[] = [];
    const missing: number[] = [];
    const changes: Change[] = [];
    answers.rows.forEach((row, index) => {
      const number = index + 1;
      if (inProgress && !row.sent) return; // not sent yet: the teacher cannot see or change it
      const sent = input.entry(row.id);

      let mark = row.mark;
      const markText = sent.markText === null ? null : sent.markText.trim();
      if (markText === null || markText === "") {
        if (input.finish) missing.push(number);
        if (markText === "") mark = null;
      } else {
        const checked = checkMarkText(markText, row.max_marks);
        if (checked.ok) mark = checked.mark;
        else problems.push(`Question ${number}: ${checked.error}`);
      }

      let feedback = row.feedback;
      if (sent.feedbackText !== null) {
        const text = sent.feedbackText.replace(/\u0000/g, "").replace(/\r\n/g, "\n").trim(); // the database cannot store NUL
        if (text.length > MAX_FEEDBACK_CHARS) problems.push(`Question ${number}: the feedback is too long (most ${MAX_FEEDBACK_CHARS} characters).`);
        feedback = text === "" ? null : text;
      }

      const changed = mark !== row.mark || feedback !== row.feedback;
      const automatic = row.mark !== null && (row.marked_by === "code" || row.marked_by === "ai");
      changes.push({ id: row.id, mark, feedback, changed, keepOriginal: changed && automatic && row.overridden_at === null });
    });

    if (missing.length > 0) {
      problems.unshift(`Give a mark to ${missing.length === 1 ? "question" : "questions"} ${missing.join(", ")}.`);
    }
    if (problems.length > 0) {
      return { ok: false, reason: "invalid", error: input.finish ? "Not sent to the student yet. Nothing was saved." : "Nothing was saved.", problems };
    }

    for (const c of changes) {
      if (!input.finish && !c.changed) continue;
      await client.query(
        `UPDATE answers
            SET original_mark      = CASE WHEN $4::boolean THEN mark ELSE original_mark END,
                original_feedback  = CASE WHEN $4::boolean THEN feedback ELSE original_feedback END,
                original_marked_by = CASE WHEN $4::boolean THEN marked_by ELSE original_marked_by END,
                overridden_by      = CASE WHEN $4::boolean THEN $5::int ELSE overridden_by END,
                overridden_at      = CASE WHEN $4::boolean THEN now() ELSE overridden_at END,
                mark = $2::int, feedback = $3::text,
                marked_by = CASE WHEN $2::int IS NULL THEN NULL ELSE 'teacher' END,
                marked_at = CASE WHEN $2::int IS NULL THEN NULL ELSE now() END
          WHERE id = $1`,
        [c.id, c.mark, c.feedback, c.keepOriginal, input.viewerId],
      );
    }

    if (input.finish) {
      await client.query("UPDATE answers SET needs_review = false, reviewed_by = $2, reviewed_at = now() WHERE attempt_id = $1", [input.attemptId, input.viewerId]);
      await client.query("UPDATE attempts SET checked_by = $2, checked_at = now() WHERE id = $1", [input.attemptId, input.viewerId]);
      await completeAttempt(client, input.attemptId);
    }
    return { ok: true };
  });
}
