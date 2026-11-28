// Saving a parsed topical pack (picture questions + picture mark schemes) into the database.
// Admin code (lib/admin/): it writes the marking scheme table, which students must never read.
import { withTransaction } from "../db";
import { findOrCreateTopic } from "./questions";
import type { PackQuestion } from "./topical-pack";

export type PackImportSummary = {
  created: number;
  updated: number;
  newTopics: number;
  perTopic: { topic: string; count: number }[]; // questions per subtopic in the file
};

/**
 * Import the pack into ONE subject and level, as ONE transaction: if anything fails, nothing
 * is saved. Each question becomes a LONG question whose picture is stored in `question_images`
 * and whose official scheme picture is stored with its scheme. Re-importing the same file
 * UPDATES the questions (same wording = same question), so student attempts keep working.
 */
export async function importTopicalPack(
  subjectId: number,
  level: "AS" | "A2",
  questions: PackQuestion[],
  ownerId: number, // the Main Admin who imports it: new questions are owned by them (existing questions keep their owner)
): Promise<PackImportSummary> {
  return withTransaction(async (client) => {
    const counters = { newTopics: 0 };
    const topicCache = new Map<string, number>();
    const perTopic = new Map<string, number>();
    const ids: number[] = [];
    let created = 0;
    let updated = 0;

    for (const q of questions) {
      const topicId = await findOrCreateTopic(client, subjectId, q.topic, topicCache, counters);
      // One statement stores the question, its picture and its scheme picture together.
      // `xmax = 0` is true only for a freshly inserted question.
      const saved = await client.query<{ id: number; inserted: boolean }>(
        `WITH q AS (
           INSERT INTO questions (topic_id, level, type, text, max_marks, owner_id)
           VALUES ($1, $2, 'long', $3, $4, $8)
           ON CONFLICT (topic_id, level, text_hash) DO UPDATE
              SET type = 'long', text = EXCLUDED.text, options = NULL,
                  max_marks = EXCLUDED.max_marks, updated_at = now()
           RETURNING id, (xmax = 0) AS inserted
         ), img AS (
           INSERT INTO question_images (question_id, data, version)
           SELECT id, $5::bytea, $6::text FROM q
           ON CONFLICT (question_id) DO UPDATE SET data = EXCLUDED.data, version = EXCLUDED.version
         ), scheme AS (
           INSERT INTO mark_schemes (question_id, image, image_type)
           SELECT id, $7::bytea, 'image/png' FROM q
           ON CONFLICT (question_id) DO UPDATE SET image = EXCLUDED.image, image_type = EXCLUDED.image_type
         )
         SELECT id, inserted FROM q`,
        [topicId, level, q.text, q.maxMarks, q.image, q.imageVersion, q.schemeImage, ownerId],
      );
      ids.push(saved.rows[0].id);
      if (saved.rows[0].inserted) created++;
      else updated++;
      perTopic.set(q.topic, (perTopic.get(q.topic) ?? 0) + 1);
    }

    // The question page shows `image_url`: point it at the picture route (with the version, so a
    // re-import with a new picture is not hidden by the browser's cache). One statement for all.
    await client.query(
      `UPDATE questions q
          SET image_url = '/api/question-images/' || q.id || '?v=' || qi.version
         FROM question_images qi
        WHERE qi.question_id = q.id AND q.id = ANY($1::int[])`,
      [ids],
    );

    return {
      created,
      updated,
      newTopics: counters.newTopics,
      perTopic: [...perTopic.entries()].map(([topic, count]) => ({ topic, count })),
    };
  });
}
