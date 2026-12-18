// Saving a parsed picture multiple-choice pack. Admin code (lib/admin/): it writes the marking scheme table, which students must
// never read. The correct letter goes ONLY into mark_schemes.correct_option.
import { withTransaction } from "../db";
import { findOrCreateTopic } from "./questions";
import type { PictureMcqQuestion } from "./picture-mcq-pack";
import type { PictureMcqImportSummary } from "../picture-mcq-types";

export type { PictureMcqImportSummary, PictureMcqImportState } from "../picture-mcq-types";


/** A question with this wording already exists, but it is not a picture multiple-choice question: never overwrite it. */
class OtherKindError extends Error {}
/** Thrown on purpose after a "check only" run so the transaction rolls back and nothing is saved. */
class CheckOnlyDone extends Error {
  constructor(readonly summary: PictureMcqImportSummary) {
    super("check only");
  }
}

/**
 * Import the pack into ONE subject as ONE transaction: if anything fails, nothing is saved. Each question becomes a "pic_mcq"
 * question worth 1 mark with the labels A-D; its picture goes to question_images and its correct letter to the teacher-side table.
 * Re-importing the same pack UPDATES the questions (same topic + level + source label = same question), so student attempts and
 * marks keep working. `checkOnly` runs everything and then rolls back.
 */
export async function importPictureMcqPack(
  subjectId: number,
  questions: PictureMcqQuestion[],
  ownerId: number, // the Hakimov who imports it: new questions are owned by them (existing questions keep their owner)
  checkOnly = false,
): Promise<PictureMcqImportSummary> {
  try {
    return await withTransaction(async (client) => {
      const counters = { newTopics: 0 };
      const topicCache = new Map<string, number>();
      const perTopic = new Map<string, { topic: string; level: string; count: number }>();
      const ids: number[] = [];
      let created = 0;
      let updated = 0;

      for (const q of questions) {
        const topicId = await findOrCreateTopic(client, subjectId, q.topic, topicCache, counters);
        // One statement stores the question, its picture and its correct letter together. `xmax = 0` is true only for a new row.
        // The update only touches questions that ARE picture multiple choice: a different kind of question with the same wording
        // is left alone (no row comes back, and we stop with a clear message).
        const saved = await client.query<{ id: number; inserted: boolean }>(
          `WITH q AS (
             INSERT INTO questions (topic_id, level, type, text, options, max_marks, owner_id)
             VALUES ($1, $2, 'pic_mcq', $3, '["A","B","C","D"]'::jsonb, 1, $8)
             ON CONFLICT (topic_id, level, text_hash) DO UPDATE
                SET text = EXCLUDED.text, updated_at = now()
              WHERE questions.type = 'pic_mcq'
             RETURNING id, (xmax = 0) AS inserted
           ), img AS (
             INSERT INTO question_images (question_id, content_type, data, version)
             SELECT id, $4::text, $5::bytea, $6::text FROM q
             ON CONFLICT (question_id) DO UPDATE
                SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, version = EXCLUDED.version
           ), scheme AS (
             INSERT INTO mark_schemes (question_id, correct_option)
             SELECT id, $7::int FROM q
             ON CONFLICT (question_id) DO UPDATE SET correct_option = EXCLUDED.correct_option
           )
           SELECT id, inserted FROM q`,
          [topicId, q.level, q.text, q.imageType, q.image, q.imageVersion, q.correctOption, ownerId],
        );
        if (!saved.rows[0]) throw new OtherKindError(`"${q.text}" in ${q.topic} (${q.level})`);
        ids.push(saved.rows[0].id);
        if (saved.rows[0].inserted) created++;
        else updated++;
        const key = `${q.topic}\u0000${q.level}`;
        const entry = perTopic.get(key) ?? { topic: q.topic, level: q.level, count: 0 };
        entry.count++;
        perTopic.set(key, entry);
      }

      // The question page shows `image_url`: point it at the picture route, with the version so a re-import with a new picture is
      // not hidden by the browser's cache. One statement for all.
      await client.query(
        `UPDATE questions q
            SET image_url = '/api/question-images/' || q.id || '?v=' || qi.version
           FROM question_images qi
          WHERE qi.question_id = q.id AND q.id = ANY($1::int[])`,
        [ids],
      );

      const summary: PictureMcqImportSummary = { created, updated, newTopics: counters.newTopics, perTopic: [...perTopic.values()], checkOnly };
      if (checkOnly) throw new CheckOnlyDone(summary);
      return summary;
    });
  } catch (err) {
    if (err instanceof CheckOnlyDone) return err.summary; // the transaction was rolled back: nothing was saved
    throw err;
  }
}

/** The message for the one expected failure; any other error is a database problem. */
export function importFailureMessage(err: unknown): string | null {
  return err instanceof OtherKindError
    ? `Nothing was imported: a question with the same wording already exists and is not a picture multiple-choice question (${err.message}).`
    : null;
}

