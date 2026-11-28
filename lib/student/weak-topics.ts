// The student's finished tests per topic, for the dashboard's "Topics to practise" list.
// STUDENT CODE: never touches the marking scheme. Only the student's own finished attempts are read.
import { query } from "../db";
import { weakestTopics, type TopicScoreRow, type WeakTopic } from "../progress";

/**
 * The student's weakest topics (up to 5). ONE query (their last 200 finished tests, the same rows
 * getMyProgress reads); the ranking is the pure `weakestTopics` in lib/progress.ts.
 * The user id always comes from the session, never from the browser.
 */
export async function getMyWeakTopics(userId: number): Promise<WeakTopic[]> {
  const rows = await query<TopicScoreRow>(
    `SELECT a.topic_id AS "topicId", a.subject_id AS "subjectId", s.name AS subject, t.name AS topic, a.level,
            a.total_mark AS "totalMark", a.max_total AS "maxTotal",
            EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.needs_review) AS provisional
       FROM attempts a
       JOIN subjects s ON s.id = a.subject_id
       JOIN topics t ON t.id = a.topic_id
      WHERE a.user_id = $1 AND a.status = 'done' AND a.total_mark IS NOT NULL
      ORDER BY a.done_at DESC
      LIMIT 200`,
    [userId],
  );
  return weakestTopics(rows);
}
