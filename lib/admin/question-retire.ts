// Retiring questions. A RETIRED question is left out of NEW tests, and that is all: nothing is deleted, and existing attempts,
// answers, results, history, review and marking keep working. A retired question can be restored.
//
// Only questions.retired_at and questions.retired_by are ever written here (not updated_at, owner or anything else).
// These functions do NOT check who is asking: every page and action that calls them must call requireAdmin() first.
import type { PoolClient } from "pg";
import { query, withTransaction } from "../db";

// --- the matching rule (pure) ------------------------------------------------------

/**
 * Where a question comes from: its FIRST line, cut right after "Question <number>", so that
 * "9618/11 May/June 2023 Question 5(d)(i)" and "9618/11 May/June 2023 Question 5" share one key.
 * Null when the first line has no "Question <number>": such a question never matches anything.
 */
export function sourceKey(text: string): string | null {
  const firstLine = text.split("\n")[0];
  return /^.*?Question\s*\d+/.exec(firstLine)?.[0] ?? null;
}

/** What the rule needs to know about one question that is NOT retired. */
export type RetireCandidate = {
  id: number;
  topicId: number;
  level: string;
  type: string;
  text: string;
  maxMarks: number;
  hasImage: boolean; // the whole question is a picture (a text version with a diagram on top does not count)
};

export type Replaceable = { replaceable: number; partial: number; unmatched: number; ids: number[] };

/**
 * Sort the PICTURE questions (a long question with an image) of a list of non-retired questions into:
 *   replaceable  text versions (no image; same topic, level and source key) exist and together have at least as many marks
 *   partial      some text versions, but fewer marks (the picture question stays)
 *   unmatched    no text version (it stays)
 * `ids` = the replaceable picture questions.
 */
export function classifyReplaceable(questions: RetireCandidate[]): Replaceable {
  const placeOf = (q: RetireCandidate): string | null => {
    const key = sourceKey(q.text);
    return key === null ? null : JSON.stringify([q.topicId, q.level, key]);
  };

  const textMarks = new Map<string, number>(); // place -> total marks of the text versions there
  for (const q of questions) {
    const place = placeOf(q);
    if (!q.hasImage && place !== null) textMarks.set(place, (textMarks.get(place) ?? 0) + q.maxMarks);
  }

  const result: Replaceable = { replaceable: 0, partial: 0, unmatched: 0, ids: [] };
  for (const q of questions) {
    if (!q.hasImage || q.type !== "long") continue;
    const place = placeOf(q);
    const marks = place === null ? undefined : textMarks.get(place);
    if (marks === undefined) result.unmatched++;
    else if (marks < q.maxMarks) result.partial++;
    else {
      result.replaceable++;
      result.ids.push(q.id);
    }
  }
  return result;
}

// --- database ----------------------------------------------------------------------

const MAX_ID = 2_147_483_647; // the largest Postgres integer
const isId = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_ID;


/**
 * Retire or restore ONE question. False = there is no such question, or it already was that way.
 * A picture question and its text version (questions.text_version_of) are never both in use: restoring one retires the other.
 */
export async function setQuestionRetired(adminId: number, questionId: number, retired: boolean): Promise<boolean> {
  if (!isId(questionId)) return false;
  if (retired) {
    const changed = await query("UPDATE questions SET retired_at = now(), retired_by = $2 WHERE id = $1 AND retired_at IS NULL RETURNING id", [questionId, adminId]);
    return changed.length > 0;
  }
  return withTransaction(async (client: PoolClient) => {
    const restored = await client.query("UPDATE questions SET retired_at = NULL, retired_by = NULL WHERE id = $1 AND retired_at IS NOT NULL RETURNING id", [questionId]);
    if (restored.rows.length === 0) return false;
    await client.query(
      `UPDATE questions SET retired_at = now(), retired_by = $2
        WHERE retired_at IS NULL AND (text_version_of = $1 OR id = (SELECT text_version_of FROM questions WHERE id = $1))`,
      [questionId, adminId],
    );
    return true;
  });
}

/** Which picture questions of a subject could be retired because text versions replace them. Changes nothing. */
export async function findReplaceable(subjectId: number): Promise<Replaceable> {
  if (!isId(subjectId)) return classifyReplaceable([]);
  // The non-retired questions of the subject, in the shape the rule wants. A text version (text_version_of) belongs to ONE picture
  // question, so it must not count for its neighbours from the same exam question.
  return classifyReplaceable(
    await query<RetireCandidate>(
      `SELECT q.id, q.topic_id AS "topicId", q.level, q.type, q.text, q.max_marks AS "maxMarks", (q.image_url IS NOT NULL) AS "hasImage"
         FROM questions q
         JOIN topics t ON t.id = q.topic_id
        WHERE t.subject_id = $1 AND q.retired_at IS NULL AND q.text_version_of IS NULL
        ORDER BY q.id`,
      [subjectId],
    ),
  );
}

/**
 * Retire every replaceable picture question of a subject, but ONLY if there are still exactly `expectedCount` of them
 * (the number the Hakimov confirmed). Recomputed inside the transaction; otherwise nothing is changed (ok = false).
 * `found` = how many are replaceable now, `changed` = how many were retired.
 */
export async function retireReplaced(
  adminId: number,
  subjectId: number,
  expectedCount: number,
): Promise<{ ok: boolean; changed: number; found: number }> {
  return withTransaction(async (client: PoolClient) => {
    let ids: number[] = [];
    if (isId(subjectId)) {
      // FOR UPDATE OF q: nobody can edit or retire these questions between the count and the change.
      const rows = await client.query<RetireCandidate>(
        `SELECT q.id, q.topic_id AS "topicId", q.level, q.type, q.text, q.max_marks AS "maxMarks", (q.image_url IS NOT NULL) AS "hasImage"
           FROM questions q
           JOIN topics t ON t.id = q.topic_id
          WHERE t.subject_id = $1 AND q.retired_at IS NULL AND q.text_version_of IS NULL
          ORDER BY q.id
            FOR UPDATE OF q`,
        [subjectId],
      );
      ids = classifyReplaceable(rows.rows).ids;
    }
    if (ids.length !== expectedCount) return { ok: false, changed: 0, found: ids.length };

    const changed = await client.query(
      "UPDATE questions SET retired_at = now(), retired_by = $2 WHERE id = ANY($1::int[]) AND retired_at IS NULL RETURNING id",
      [ids, adminId],
    );
    return { ok: true, changed: changed.rows.length, found: ids.length };
  });
}

/** How many questions of a subject are retired and can be restored. (A retired TEXT version does not count: its picture question is in use.) */
export async function countRetired(subjectId: number): Promise<number> {
  if (!isId(subjectId)) return 0;
  const [{ n }] = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM questions q JOIN topics t ON t.id = q.topic_id
      WHERE t.subject_id = $1 AND q.retired_at IS NOT NULL AND q.text_version_of IS NULL`,
    [subjectId],
  );
  return n;
}

/**
 * Restore EVERY retired question of a subject. Returns how many were restored.
 * Picture questions that were replaced by a text version are swapped back: the text version is retired in the same step.
 */
export async function restoreRetired(adminId: number, subjectId: number): Promise<number> {
  if (!isId(subjectId)) return 0;
  return withTransaction(async (client: PoolClient) => {
    const restored = await client.query<{ id: number }>(
      `UPDATE questions q SET retired_at = NULL, retired_by = NULL
         FROM topics t
        WHERE t.id = q.topic_id AND t.subject_id = $1 AND q.retired_at IS NOT NULL AND q.text_version_of IS NULL
        RETURNING q.id`,
      [subjectId],
    );
    await client.query("UPDATE questions SET retired_at = now(), retired_by = $2 WHERE retired_at IS NULL AND text_version_of = ANY($1::int[])", [
      restored.rows.map((r) => r.id),
      adminId,
    ]);
    return restored.rows.length;
  });
}
