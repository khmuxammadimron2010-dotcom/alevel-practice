import { query } from "@/lib/db";
import { csvText, type CsvValue } from "./export-csv";
import type { ZipFile } from "./zip";

// Which questions are still a PHOTO: the whole question is a picture (a topical pack or picture multiple choice), not typed text.
// Only questions in use count (a retired photo question was already replaced). The rule is the view photo_questions (migration 026).
// Read-only: nothing here changes a question. The download holds the marking scheme: callers must call requireAdmin() first.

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
    `SELECT s.id AS "subjectId", s.name AS subject, t.id AS "topicId", t.name AS topic, q.level,
            (count(p.id) FILTER (WHERE q.type <> 'pic_mcq'))::int AS written,
            (count(p.id) FILTER (WHERE q.type = 'pic_mcq'))::int AS choice,
            (count(*) FILTER (WHERE q.image_url IS NOT NULL AND p.id IS NULL))::int AS diagram,
            count(*)::int AS total
       FROM questions q
       JOIN topics t ON t.id = q.topic_id
       JOIN subjects s ON s.id = t.subject_id
       LEFT JOIN photo_questions p ON p.id = q.id
      WHERE q.retired_at IS NULL
      GROUP BY s.id, s.name, t.id, t.name, q.level
      ORDER BY lower(s.name), lower(t.name), q.level`,
  );
}

/** The photo questions of one subject, one page at a time. `source` is the first line of the text (which paper it comes from). */
export async function listPhotoQuestions(subjectId: number, page: number): Promise<PhotoRow[]> {
  return query<PhotoRow>(
    `SELECT q.id, t.name AS topic, q.level, q.type, q.max_marks AS "maxMarks", split_part(q.text, E'\\n', 1) AS source, q.image_url AS "imageUrl"
       FROM photo_questions p
       JOIN questions q ON q.id = p.id
       JOIN topics t ON t.id = q.topic_id
      WHERE t.subject_id = $1
      ORDER BY lower(t.name), q.level, q.id
      LIMIT $2 OFFSET $3`,
    [subjectId, PHOTO_PAGE_SIZE, (page - 1) * PHOTO_PAGE_SIZE],
  );
}

// --- "Download all" -----------------------------------------------------------------------

type Info = { id: number; subject: string; topic: string; level: string; type: string; maxMarks: number; text: string; correct: number | null; image: string | null; scheme: string | null };
const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const fileName = (folder: string, id: number, mime: string | null) => (mime === null ? "" : `${folder}/${id}.${EXTENSIONS[mime] ?? "bin"}`);
const LIST_HEADER = ["number", "subject", "topic", "level", "kind", "marks", "question", "right_letter", "photo", "mark_scheme"];

/** Every file of the download: the list first, then each photo and its mark scheme picture. `subjectId` null = every subject. */
export async function* photoFiles(subjectId: number | null): AsyncGenerator<ZipFile> {
  const infos = await query<Info>(
    `SELECT q.id, s.name AS subject, t.name AS topic, q.level, q.type, q.max_marks AS "maxMarks", q.text, m.correct_option AS correct,
            i.content_type AS image, CASE WHEN m.image IS NOT NULL THEN coalesce(m.image_type, 'image/png') END AS scheme
       FROM photo_questions p
       JOIN questions q ON q.id = p.id
       JOIN topics t ON t.id = q.topic_id
       JOIN subjects s ON s.id = t.subject_id
       LEFT JOIN question_images i ON i.question_id = q.id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
      WHERE $1::int IS NULL OR s.id = $1
      ORDER BY lower(s.name), lower(t.name), q.level, q.id`,
    [subjectId],
  );
  const rows = infos.map((q): CsvValue[] => [
    q.id, q.subject, q.topic, q.level, q.type === "pic_mcq" ? "multiple choice" : "written", q.maxMarks, q.text,
    q.correct === null ? "" : "ABCDEFGH"[q.correct], fileName("photos", q.id, q.image), fileName("mark-schemes", q.id, q.scheme),
  ]);
  yield { name: "list.csv", data: Buffer.from(csvText(LIST_HEADER, rows)) };

  // The pictures, a few at a time.
  for (let at = 0; at < infos.length; at += 10) {
    const some = infos.slice(at, at + 10);
    const pictures = await query<{ id: number; image: Uint8Array | null; scheme: Uint8Array | null }>(
      `SELECT q.id, i.data AS image, m.image AS scheme
         FROM questions q LEFT JOIN question_images i ON i.question_id = q.id LEFT JOIN mark_schemes m ON m.question_id = q.id
        WHERE q.id = ANY($1::int[])`,
      [some.map((q) => q.id)],
    );
    const byId = new Map(pictures.map((p) => [p.id, p]));
    for (const q of some) {
      const found = byId.get(q.id);
      if (found?.image && q.image) yield { name: fileName("photos", q.id, q.image), data: Buffer.from(found.image) };
      if (found?.scheme && q.scheme) yield { name: fileName("mark-schemes", q.id, q.scheme), data: Buffer.from(found.scheme) };
    }
  }
}
