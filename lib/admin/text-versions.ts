// Replacing PICTURE questions with TEXT versions, one for one ("Text versions of picture questions" in CLAUDE.md).
// Every picture question that the text pack covers gets a twin: same topic, level, marks, owner and difficulty, but real text, with only the
// diagram (if there is one) as a picture. The picture question is then retired. Nothing is deleted; restoring the picture question
// (lib/admin/question-retire.ts) swaps them back.
// Admin code: it copies the marking scheme. The callers must call requireAdmin() first.
import crypto from "node:crypto";
import sharp from "sharp";
import type { PoolClient } from "pg";
import { withTransaction } from "../db";
import { classifyReplaceable, type RetireCandidate } from "./question-retire";
import { buildTextVersion, type TextPack } from "./text-pack";

type Row = RetireCandidate & { topic: string };
export type TextVersionPlan = {
  convertible: number; // picture questions that will get a text version
  withPicture: number; // how many of those keep a diagram on top
  left: { topic: string; source: string; reason: string }[]; // picture questions that stay as they are, and why
};
type Work = { question: Row; text: string; points: string[]; pictures: string[] };

// Every question in use of the subject; `hasImage` = the whole question is a picture (not just a diagram on a text version).
const IN_USE_SQL =
  `SELECT q.id, q.topic_id AS "topicId", t.name AS topic, q.level, q.type, q.text, q.max_marks AS "maxMarks",
            (q.image_url IS NOT NULL AND q.text_version_of IS NULL) AS "hasImage"
       FROM questions q
       JOIN topics t ON t.id = q.topic_id
      WHERE t.subject_id = $1 AND q.retired_at IS NULL
      ORDER BY t.name, q.id`;

async function questionsInUse(client: PoolClient, subjectId: number, lock: boolean): Promise<Row[]> {
  // The lock: nobody can edit or retire these questions between the count and the change.
  if (lock) await client.query("SELECT q.id FROM questions q JOIN topics t ON t.id = q.topic_id WHERE t.subject_id = $1 AND q.retired_at IS NULL ORDER BY q.id FOR UPDATE OF q", [subjectId]);
  return (await client.query<Row>(IN_USE_SQL, [subjectId])).rows;
}

function makePlan(questions: Row[], pack: TextPack): { plan: TextVersionPlan; work: Work[] } {
  const plan: TextVersionPlan = { convertible: 0, withPicture: 0, left: [] };
  const work: Work[] = [];
  const alreadyCovered = new Set(classifyReplaceable(questions).ids); // text versions uploaded with a CSV file
  for (const q of questions) {
    if (!q.hasImage || q.type !== "long") continue;
    const version = alreadyCovered.has(q.id)
      ? ({ ok: false, reason: "it already has a text version from a CSV upload (use the box “Replace picture questions with text versions”)" } as const)
      : buildTextVersion(q, pack);
    if (!version.ok) {
      plan.left.push({ topic: q.topic, source: q.text.split("\n")[0].slice(0, 200), reason: version.reason });
      continue;
    }
    plan.convertible++;
    if (version.pictures.length > 0) plan.withPicture++;
    work.push({ question: q, ...version });
  }
  return { plan, work };
}

/** What would happen. Changes nothing. */
export async function planTextVersions(subjectId: number, pack: TextPack): Promise<TextVersionPlan> {
  return withTransaction(async (client) => makePlan(await questionsInUse(client, subjectId, false), pack).plan);
}

/** One PNG from one or more diagrams (under each other, on white), re-encoded so only real picture data is stored. */
export async function stackPictures(files: Buffer[]): Promise<Buffer> {
  const gap = 24;
  const images = await Promise.all(
    files.map((f) => sharp(f, { limitInputPixels: 40_000_000 }).flatten({ background: "#ffffff" }).png().toBuffer({ resolveWithObject: true })),
  );
  const width = Math.max(...images.map((i) => i.info.width));
  const height = images.reduce((sum, i) => sum + i.info.height, 0) + gap * (images.length - 1);
  let top = 0;
  const layers = images.map((i) => {
    const layer = { input: i.data, left: 0, top };
    top += i.info.height + gap;
    return layer;
  });
  return sharp({ create: { width, height, channels: 3, background: "#ffffff" } }).composite(layers).png({ palette: true }).toBuffer();
}

/**
 * Make the text versions and retire the picture questions, as ONE transaction, but only if there are still exactly
 * `expected` of them (the number the Hakimov confirmed). Otherwise nothing is changed.
 */
export async function makeTextVersions(
  adminId: number,
  subjectId: number,
  pack: TextPack,
  expected: number,
): Promise<{ ok: boolean; found: number }> {
  // The pictures are prepared BEFORE the transaction, so the questions are not locked while pictures are drawn.
  const stacked = new Map<string, Buffer>();
  const before = await withTransaction(async (client) => makePlan(await questionsInUse(client, subjectId, false), pack).work);
  for (const { pictures } of before) {
    const key = pictures.join("|");
    if (key !== "" && !stacked.has(key)) stacked.set(key, await stackPictures(pictures.map((name) => pack.pictures.get(name)!)));
  }

  return withTransaction(async (client) => {
    const { work } = makePlan(await questionsInUse(client, subjectId, true), pack);
    if (work.length !== expected || work.some((w) => w.pictures.length > 0 && !stacked.has(w.pictures.join("|")))) return { ok: false, found: work.length };

    // A few big statements instead of several per question: the real database is not on the same machine, so every round trip counts.
    const pictureIds = work.map((w) => w.question.id);
    const items = JSON.stringify(work.map((w) => ({ id: w.question.id, text: w.text, points: w.points })));

    // 1. The text twins: one that was made before comes back into use with the new wording; the others are new.
    await client.query(
      `UPDATE questions v SET text = w.text, image_url = NULL, retired_at = NULL, retired_by = NULL, updated_at = now()
         FROM jsonb_to_recordset($1::jsonb) AS w(id integer, text text, points jsonb)
        WHERE v.text_version_of = w.id`,
      [items],
    );
    await client.query(
      `INSERT INTO questions (topic_id, level, type, text, max_marks, owner_id, difficulty, text_version_of)
       SELECT p.topic_id, p.level, 'long', w.text, p.max_marks, p.owner_id, p.difficulty, p.id
         FROM jsonb_to_recordset($1::jsonb) AS w(id integer, text text, points jsonb) JOIN questions p ON p.id = w.id
        WHERE NOT EXISTS (SELECT 1 FROM questions v WHERE v.text_version_of = p.id)
        ORDER BY p.id`,
      [items],
    );
    // 2. The scheme: the points as text, plus the picture question's official scheme picture (teachers and the marker only).
    await client.query(
      `INSERT INTO mark_schemes (question_id, points, image, image_type)
       SELECT v.id, w.points, s.image, s.image_type
         FROM jsonb_to_recordset($1::jsonb) AS w(id integer, text text, points jsonb) JOIN questions v ON v.text_version_of = w.id LEFT JOIN mark_schemes s ON s.question_id = w.id
       ON CONFLICT (question_id) DO UPDATE SET points = EXCLUDED.points, image = EXCLUDED.image, image_type = EXCLUDED.image_type`,
      [items],
    );
    // 3. The diagrams (only a few questions have one).
    for (const { question, pictures } of work) {
      const image = stacked.get(pictures.join("|"));
      if (!image) continue;
      const version = crypto.createHash("sha256").update(image).digest("hex").slice(0, 12);
      await client.query(
        `WITH twin AS (
           UPDATE questions SET image_url = '/api/question-images/' || id || '?v=' || $3::text WHERE text_version_of = $1 RETURNING id
         )
         INSERT INTO question_images (question_id, data, version) SELECT id, $2::bytea, $3::text FROM twin
         ON CONFLICT (question_id) DO UPDATE SET data = EXCLUDED.data, version = EXCLUDED.version`,
        [question.id, image, version],
      );
    }
    // 4. The picture questions go out of use.
    await client.query("UPDATE questions SET retired_at = now(), retired_by = $2 WHERE id = ANY($1::int[])", [pictureIds, adminId]);
    return { ok: true, found: work.length };
  });
}
