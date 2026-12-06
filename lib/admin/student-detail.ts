// One student, for the teacher: who they are, their attempts, and moving them to another class.
// Admin pages only. Never selects a password hash.
import { query } from "../db";

export type StudentInfo = {
  id: number;
  name: string;
  avatarVersion: number | string | null; // picture version number only
  email: string;
  classId: number | null;
  className: string | null;
  createdAt: Date;
};

/** A STUDENT by id (a teacher's or the admin's own account is never returned here); null if there is no such student. */
export async function getStudentInfo(id: number): Promise<StudentInfo | null> {
  const rows = await query<StudentInfo>(
    `SELECT u.id, u.name, u.avatar_version AS "avatarVersion", u.email, u.class_id AS "classId", c.name AS "className", u.created_at AS "createdAt"
       FROM users u LEFT JOIN classes c ON c.id = u.class_id
      WHERE u.id = $1 AND u.role = 'student'`,
    [id],
  );
  return rows[0] ?? null;
}

export const STUDENT_ATTEMPTS_PAGE_SIZE = 50;

export type StudentAttemptRow = {
  id: number;
  status: "in_progress" | "queued" | "marking" | "done";
  startedAt: Date;
  subject: string;
  topic: string | null;
  level: string | null;
  totalMark: number | null;
  maxTotal: number | null;
  needsReview: number; // answers of this attempt flagged for the teacher
};

/** One page (newest first) of a student's attempts, with the total. Two sub-queries, no loop. */
export async function listStudentAttempts(studentId: number, page: number): Promise<{ rows: StudentAttemptRow[]; total: number }> {
  const pageNo = Number.isSafeInteger(page) && page >= 1 ? Math.min(page, 100_000) : 1;
  const found = await query<StudentAttemptRow & { total: number }>(
    `WITH page AS (
       SELECT a.id, a.status, a.started_at, a.subject_id, a.topic_id, a.level, a.total_mark, a.max_total,
              (count(*) OVER ())::int AS total
         FROM attempts a
        WHERE a.user_id = $1
        ORDER BY a.started_at DESC, a.id DESC
        LIMIT ${STUDENT_ATTEMPTS_PAGE_SIZE} OFFSET ${(pageNo - 1) * STUDENT_ATTEMPTS_PAGE_SIZE}
     )
     SELECT p.id, p.status, p.started_at AS "startedAt", s.name AS subject, t.name AS topic, p.level,
            p.total_mark AS "totalMark", p.max_total AS "maxTotal", coalesce(r.n, 0)::int AS "needsReview", p.total
       FROM page p
       JOIN subjects s ON s.id = p.subject_id
       LEFT JOIN topics t ON t.id = p.topic_id
       LEFT JOIN (SELECT attempt_id, count(*) AS n FROM answers
                   WHERE needs_review AND attempt_id IN (SELECT id FROM page)
                   GROUP BY attempt_id) r ON r.attempt_id = p.id
      ORDER BY p.started_at DESC, p.id DESC`,
    [studentId],
  );
  if (found.length > 0) return { rows: found.map(({ total: _total, ...row }) => row), total: found[0].total };
  if (pageNo === 1) return { rows: [], total: 0 }; // an empty first page: there are no attempts to count

  const [{ count }] = await query<{ count: number }>("SELECT count(*)::int AS count FROM attempts WHERE user_id = $1", [studentId]);
  return { rows: [], total: count };
}

export const STUDENT_EXPORT_MAX_ROWS = 5000;

/** Every attempt of a student (newest first, at most STUDENT_EXPORT_MAX_ROWS) for the CSV download. ONE query, no loop. */
export async function listAllStudentAttempts(studentId: number): Promise<StudentAttemptRow[]> {
  return query<StudentAttemptRow>(
    `SELECT a.id, a.status, a.started_at AS "startedAt", s.name AS subject, t.name AS topic, a.level,
            a.total_mark AS "totalMark", a.max_total AS "maxTotal",
            (SELECT count(*) FROM answers ans WHERE ans.attempt_id = a.id AND ans.needs_review)::int AS "needsReview"
       FROM attempts a
       JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN topics t ON t.id = a.topic_id
      WHERE a.user_id = $1
      ORDER BY a.started_at DESC, a.id DESC
      LIMIT $2`,
    [studentId, STUDENT_EXPORT_MAX_ROWS],
  );
}

/**
 * Move a student to another class. Their attempts stay with them (they hang off the student, not the
 * class), so every class page and chart simply follows the student. Returns an error message, or null.
 */
export async function moveStudentToClass(studentId: number, classId: number): Promise<string | null> {
  const moved = await query(
    `UPDATE users SET class_id = $2
      WHERE id = $1 AND role = 'student' AND EXISTS (SELECT 1 FROM classes WHERE id = $2)
      RETURNING id`,
    [studentId, classId],
  );
  return moved.length > 0 ? null : "That student or class was not found.";
}
