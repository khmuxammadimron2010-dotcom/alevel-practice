// What a student can choose to practise: subjects, then topics with question counts.
// STUDENT CODE: this file must never read the marking scheme table. Counts only.
// A RETIRED question (retired_at set) is not offered for new tests, so it is not counted here.
import { query } from "../db";
import { STUDENT_UI_TYPES } from "./question-types";

export type SubjectCard = { id: number; name: string; topics: number; questions: number };
export type TopicRow = { id: number; name: string; asCount: number; a2Count: number };

/** Subjects that have at least one question in use, A-Z. One query. */
export async function listSubjectCards(): Promise<SubjectCard[]> {
  return query<SubjectCard>(
    `SELECT s.id, s.name, count(DISTINCT t.id)::int AS topics, count(q.id)::int AS questions
       FROM subjects s
       JOIN topics t ON t.subject_id = s.id
       JOIN questions q ON q.topic_id = t.id AND q.type = ANY($1::text[]) AND q.retired_at IS NULL
      GROUP BY s.id
      ORDER BY lower(s.name)`,
    [STUDENT_UI_TYPES],
  );
}

/**
 * One subject with its topics (only topics that have questions in use) and AS / A2 counts. Null if it does not exist.
 * ONE query (a round trip to the database is the slow part of a page, not the SQL): the subject row comes back
 * once per topic, or once with no topic id when the subject has no questions yet.
 */
export async function getSubjectWithTopics(
  subjectId: number,
): Promise<{ id: number; name: string; topics: TopicRow[] } | null> {
  if (!Number.isInteger(subjectId) || subjectId < 1) return null;
  const rows = await query<{ name: string; topicId: number | null; topicName: string | null; asCount: number | null; a2Count: number | null }>(
    `SELECT s.name, x.id AS "topicId", x.name AS "topicName", x."asCount", x."a2Count"
       FROM subjects s
       LEFT JOIN (
         SELECT t.id, t.name, t.subject_id,
                (count(*) FILTER (WHERE q.level = 'AS'))::int AS "asCount",
                (count(*) FILTER (WHERE q.level = 'A2'))::int AS "a2Count"
           FROM topics t JOIN questions q ON q.topic_id = t.id AND q.type = ANY($2::text[]) AND q.retired_at IS NULL
          WHERE t.subject_id = $1
          GROUP BY t.id
       ) x ON x.subject_id = s.id
      WHERE s.id = $1
      ORDER BY lower(x.name)`,
    [subjectId, STUDENT_UI_TYPES],
  );
  if (!rows[0]) return null;
  const topics: TopicRow[] = rows
    .filter((r) => r.topicId !== null)
    .map((r) => ({ id: r.topicId as number, name: r.topicName as string, asCount: r.asCount ?? 0, a2Count: r.a2Count ?? 0 }));
  return { id: subjectId, name: rows[0].name, topics };
}
