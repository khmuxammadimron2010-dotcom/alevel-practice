// A student's own progress (finished tests only). STUDENT CODE: never touches the marking scheme.
import { query } from "../db";
import { WEAK_TOPIC_LIMIT, buildProgress, weakestTopics, type Progress, type ProgressRow, type TopicScoreRow, type WeakTopic } from "../progress";

/**
 * One finished test: what the chart needs, plus what the "Topics to practise" list needs: the ids, and whether the topic
 * still has AS / A2 questions that are not retired (only those can go into a new test).
 */
type FinishedTest = ProgressRow & { topicId: number | null; subjectId: number; asInUse: boolean; a2InUse: boolean };

/** The last 200 finished tests of one student, newest first. One query. */
async function finishedTests(userId: number): Promise<FinishedTest[]> {
  return query<FinishedTest>(
    `SELECT a.id, a.done_at AS "doneAt", a.total_mark AS "totalMark", a.max_total AS "maxTotal",
            a.topic_id AS "topicId", a.subject_id AS "subjectId", s.name AS subject, t.name AS topic, a.level,
            EXISTS (SELECT 1 FROM answers ans WHERE ans.attempt_id = a.id AND ans.needs_review) AS provisional,
            EXISTS (SELECT 1 FROM questions q WHERE q.topic_id = a.topic_id AND q.level = 'AS' AND q.retired_at IS NULL) AS "asInUse",
            EXISTS (SELECT 1 FROM questions q WHERE q.topic_id = a.topic_id AND q.level = 'A2' AND q.retired_at IS NULL) AS "a2InUse"
       FROM attempts a
       JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN topics t ON t.id = a.topic_id
      WHERE a.user_id = $1 AND a.status = 'done' AND a.total_mark IS NOT NULL
      ORDER BY a.done_at DESC
      LIMIT 200`,
    [userId],
  );
}

/**
 * Only tests of one topic can count towards a weak topic. A topic whose questions are all retired is not suggested (there is
 * no test to start), and a suggested level with no questions left becomes "both". The averages themselves are not changed.
 */
function weakestOf(rows: FinishedTest[]): WeakTopic[] {
  const ofTopics = rows.filter((r): r is FinishedTest & TopicScoreRow => r.topicId !== null && r.topic !== null);
  const inUse = new Map(ofTopics.map((r) => [r.topicId, { AS: r.asInUse, A2: r.a2InUse }]));

  const startable: WeakTopic[] = [];
  for (const weak of weakestTopics(ofTopics, ofTopics.length)) {
    const levels = inUse.get(weak.topicId);
    if (!levels || (!levels.AS && !levels.A2)) continue;
    const startLevel = weak.startLevel !== "both" && !levels[weak.startLevel] ? "both" : weak.startLevel;
    startable.push({ ...weak, startLevel });
  }
  return startable.slice(0, WEAK_TOPIC_LIMIT);
}

/** The chart numbers of one student (also used by the teacher's page for a student). */
export async function getMyProgress(userId: number): Promise<Progress> {
  return buildProgress(await finishedTests(userId));
}

/** The student's weakest topics (up to 5). */
export async function getMyWeakTopics(userId: number): Promise<WeakTopic[]> {
  return weakestOf(await finishedTests(userId));
}

/**
 * Everything the student home shows about finished tests: chart numbers AND weak topics, from the same rows,
 * so one query instead of two. The user id always comes from the session, never from the browser.
 */
export async function getMyDashboardResults(userId: number): Promise<{ progress: Progress; weakTopics: WeakTopic[] }> {
  const rows = await finishedTests(userId);
  return { progress: buildProgress(rows), weakTopics: weakestOf(rows) };
}
