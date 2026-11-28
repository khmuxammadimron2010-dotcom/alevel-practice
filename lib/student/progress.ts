// A student's own progress (finished tests only). STUDENT CODE: never touches the marking scheme.
import { query } from "../db";
import { buildProgress, type Progress, type ProgressRow } from "../progress";

/** The last 200 finished tests of one student, turned into chart numbers. One query. */
export async function getMyProgress(userId: number): Promise<Progress> {
  const rows = await query<ProgressRow>(
    `SELECT a.id, a.done_at AS "doneAt", a.total_mark AS "totalMark", a.max_total AS "maxTotal",
            s.name AS subject, t.name AS topic, a.level,
            EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.needs_review) AS provisional
       FROM attempts a
       JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN topics t ON t.id = a.topic_id
      WHERE a.user_id = $1 AND a.status = 'done' AND a.total_mark IS NOT NULL
      ORDER BY a.done_at DESC
      LIMIT 200`,
    [userId],
  );
  return buildProgress(rows);
}
