import { query } from "@/lib/db";

// Which questions are still a PHOTO: the whole question is a picture (a topical pack or picture multiple choice), not typed text.
// Only questions in use count (a retired photo question was already replaced). Read-only: nothing here changes a question.

// A photo question from a pack has no wording of its own: under the source line it only says "Answer each part and start each
// answer with its label: (a) [2]" or "Answer the question [4]" (lib/admin/topical-pack.ts questionText).
// Any other question with a picture is typed text with a diagram on top, which is what we want.
// The same rule stands in both queries below (SQL is never put together from pieces here): change both.

export const PHOTO_PAGE_SIZE = 100;

export type PhotoTopic = {
  subjectId: number; subject: string; topicId: number; topic: string; level: "AS" | "A2";
  written: number; // photo questions with a written answer
  choice: number; // photo multiple choice
  diagram: number; // typed text with a diagram on top (already fine)
  total: number; // every question in use
};

export type PhotoRow = { id: number; topic: string; level: string; type: string; maxMarks: number; source: string; imageUrl: string };

/** One line per topic and level that has questions in use, with how many are still photos. */
export async function countPhotoQuestions(): Promise<PhotoTopic[]> {
  return query<PhotoTopic>(
    `SELECT s.id AS "subjectId", s.name AS subject, t.id AS "topicId", t.name AS topic, p.level,
            (count(*) FILTER (WHERE p.photo AND p.type <> 'pic_mcq'))::int AS written,
            (count(*) FILTER (WHERE p.photo AND p.type = 'pic_mcq'))::int AS choice,
            (count(*) FILTER (WHERE p.image AND NOT p.photo))::int AS diagram,
            count(*)::int AS total
       FROM (SELECT q.topic_id, q.level, q.type, q.image_url IS NOT NULL AS image,
                    (q.image_url IS NOT NULL AND q.text_version_of IS NULL AND (q.type = 'pic_mcq'
                     OR q.text ~* '(^|\\n)\\s*answer each part and start each answer with its label:\\s*\\S'
                     OR q.text ~* '\\n\\s*answer the question \\[[0-9]+\\]\\s*$')) AS photo
               FROM questions q
              WHERE q.retired_at IS NULL) p
       JOIN topics t ON t.id = p.topic_id
       JOIN subjects s ON s.id = t.subject_id
      GROUP BY s.id, s.name, t.id, t.name, p.level
      ORDER BY lower(s.name), lower(t.name), p.level`,
  );
}

/** The photo questions of one subject, one page at a time. `source` is the first line of the text (which paper it comes from). */
export async function listPhotoQuestions(subjectId: number, page: number): Promise<PhotoRow[]> {
  return query<PhotoRow>(
    `SELECT q.id, t.name AS topic, q.level, q.type, q.max_marks AS "maxMarks", split_part(q.text, E'\\n', 1) AS source, q.image_url AS "imageUrl"
       FROM questions q
       JOIN topics t ON t.id = q.topic_id
      WHERE q.retired_at IS NULL AND t.subject_id = $1 AND (q.image_url IS NOT NULL AND q.text_version_of IS NULL AND (q.type = 'pic_mcq'
         OR q.text ~* '(^|\\n)\\s*answer each part and start each answer with its label:\\s*\\S'
         OR q.text ~* '\\n\\s*answer the question \\[[0-9]+\\]\\s*$'))
      ORDER BY lower(t.name), q.level, q.id
      LIMIT $2 OFFSET $3`,
    [subjectId, PHOTO_PAGE_SIZE, (page - 1) * PHOTO_PAGE_SIZE],
  );
}
