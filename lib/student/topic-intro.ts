// The short explanation a student reads before a topic's questions. STUDENT CODE: never touches the marking scheme.
import { query } from "../db";

export type TopicIntro = { topicId: number; subjectId: number; name: string; intro: string | null; hasOpenTest: boolean };

/** The topic's explanation, and whether this student already has an unfinished test for it (then no explanation is shown again). */
export async function getTopicIntro(topicId: number, userId: number): Promise<TopicIntro | null> {
  if (!Number.isInteger(topicId) || topicId < 1 || topicId > 2_147_483_647) return null;
  const rows = await query<TopicIntro>(
    `SELECT t.id AS "topicId", t.subject_id AS "subjectId", t.name, NULLIF(btrim(t.intro), '') AS intro,
            EXISTS (SELECT 1 FROM attempts a WHERE a.user_id = $2 AND a.topic_id = t.id AND a.status = 'in_progress') AS "hasOpenTest"
       FROM topics t WHERE t.id = $1`,
    [topicId, userId],
  );
  return rows[0] ?? null;
}

/** Plain text -> paragraphs (a blank line starts a new one). React escapes the text. */
export function introParagraphs(text: string): string[] {
  return text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}
