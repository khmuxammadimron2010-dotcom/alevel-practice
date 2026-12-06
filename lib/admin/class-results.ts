// Everyone's scores in one class (the teacher's class page). Admin pages only.
// Three queries in total, whatever the class size: the class, its students, and ALL their finished
// tests at once. The averages are worked out in lib/class-progress.ts (no query per student).
import { query } from "../db";
import { buildClassProgress, type ClassAttemptRow, type ClassProgress, type ClassStudentRow, type StudentSummary } from "../class-progress";

/** A class that does not exist is "not found" (null). Every staff member (Hakimov or approved teacher) may see every class. */
export async function getClassResults(classId: number): Promise<{ id: number; name: string; progress: ClassProgress } | null> {
  const [classes, students, attempts] = await Promise.all([
    query<{ id: number; name: string }>("SELECT id, name FROM classes WHERE id = $1", [classId]),

    // The class's students, each with their last activity and how many answers wait for review.
    // Two small grouped sub-queries joined once (not one query per student).
    query<ClassStudentRow>(
      `SELECT u.id, u.name, u.avatar_version AS "avatarVersion", act.last_activity AS "lastActivity", coalesce(rv.n, 0)::int AS "needsReview"
         FROM users u
         LEFT JOIN (SELECT a.user_id, max(greatest(a.started_at, a.finished_at, a.done_at)) AS last_activity
                      FROM attempts a JOIN users x ON x.id = a.user_id
                     WHERE x.class_id = $1
                     GROUP BY a.user_id) act ON act.user_id = u.id
         LEFT JOIN (SELECT a.user_id, count(*) AS n
                      FROM answers ans
                      JOIN attempts a ON a.id = ans.attempt_id
                      JOIN users x ON x.id = a.user_id
                     WHERE ans.needs_review AND x.class_id = $1
                     GROUP BY a.user_id) rv ON rv.user_id = u.id
        WHERE u.class_id = $1 AND u.role = 'student'
        ORDER BY lower(u.name), u.id`,
      [classId],
    ),

    // Every FINISHED test of the class (status 'done' only), with "is any answer still flagged?".
    query<ClassAttemptRow>(
      `SELECT a.id, a.user_id AS "userId", a.status, a.done_at AS "doneAt",
              a.total_mark AS "totalMark", a.max_total AS "maxTotal",
              EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.needs_review) AS provisional
         FROM attempts a JOIN users u ON u.id = a.user_id
        WHERE u.class_id = $1 AND u.role = 'student'
          AND a.status = 'done' AND a.total_mark IS NOT NULL AND a.max_total > 0
        ORDER BY a.done_at, a.id`,
      [classId],
    ),
  ]);

  if (!classes[0]) return null;
  return { id: classes[0].id, name: classes[0].name, progress: buildClassProgress(students, attempts) };
}

/**
 * Everything for the class's CSV download: the same numbers as the class page (getClassResults) plus each student's email.
 * One extra small query for the emails; password hashes are never selected. Null if there is no such class.
 */
export async function getClassExport(classId: number): Promise<{ className: string; students: (StudentSummary & { email: string })[] } | null> {
  const [result, emails] = await Promise.all([
    getClassResults(classId),
    query<{ id: number; email: string }>("SELECT id, email FROM users WHERE class_id = $1 AND role = 'student'", [classId]),
  ]);
  if (!result) return null;

  const emailOf = new Map(emails.map((e) => [e.id, e.email]));
  return { className: result.name, students: result.progress.students.map((s) => ({ ...s, email: emailOf.get(s.id) ?? "" })) };
}
