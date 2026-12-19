// Admin-side question queries: bulk import, list, add, edit.
// This file (like everything in lib/admin/) is allowed to read and write the marking
// scheme table. NEVER import it from student pages or student actions.
//
// Subjects are chosen by the admin (a dropdown), so every function here receives a
// subjectId and NEVER creates a subject. Topics are created on first use inside that subject.
import type { PoolClient } from "pg";
import { query, withTransaction } from "../db";
import { containsPattern, isUniqueViolation } from "./sql";
import type { BlankScheme, Column, ParsedQuestion, PairScheme, QuestionType } from "./question-validation";

export type ImportSummary = { created: number; updated: number; newTopics: number };

/** Who is saving: the Hakimov may change any question; a teacher only the questions they own. */
export type QuestionActor = { id: number; role: "admin" | "teacher" };

/** A CSV row would change a question owned by somebody else (a teacher may only change their own). `row` = spreadsheet row. */
export class NotYourQuestionError extends Error {
  constructor(public row: number) {
    super(`CSV row ${row} matches a question that is not yours`);
  }
}

// --- helpers shared by import / add / edit ---------------------------------------

/**
 * Find (or create) a topic inside a subject. Topic names match case-insensitively, so
 * "motion" in a CSV reuses the existing "Motion". `cache` avoids repeating the lookup
 * for every row of a big file; `counters.newTopics` counts how many were created.
 */
export async function findOrCreateTopic(
  client: PoolClient,
  subjectId: number,
  topic: string,
  cache: Map<string, number>,
  counters: { newTopics: number },
): Promise<number> {
  const key = topic.toLowerCase();
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  const found = await client.query<{ id: number }>(
    "SELECT id FROM topics WHERE subject_id = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1",
    [subjectId, topic],
  );
  let topicId: number;
  if (found.rows[0]) {
    topicId = found.rows[0].id;
  } else {
    const created = await client.query<{ id: number }>(
      "INSERT INTO topics (subject_id, name) VALUES ($1, $2) RETURNING id",
      [subjectId, topic],
    );
    topicId = created.rows[0].id;
    counters.newTopics++;
  }
  cache.set(key, topicId);
  return topicId;
}

/** Save (insert or replace) the marking scheme row of one question. */
async function writeScheme(client: PoolClient, questionId: number, q: ParsedQuestion): Promise<void> {
  // JSON.stringify: node-postgres would turn a plain JS array into a Postgres array, not JSON.
  await client.query(
    `INSERT INTO mark_schemes (question_id, points, correct_option, accepted_answers, blanks, pairs)
     VALUES ($1, $2::jsonb, $3, $4::jsonb, $5::jsonb, $6::jsonb)
     ON CONFLICT (question_id) DO UPDATE
        SET points = EXCLUDED.points,
            correct_option = EXCLUDED.correct_option,
            accepted_answers = EXCLUDED.accepted_answers,
            blanks = EXCLUDED.blanks,
            pairs = EXCLUDED.pairs`,
    [
      questionId,
      q.points ? JSON.stringify(q.points) : null,
      q.correctOption,
      q.acceptedAnswers ? JSON.stringify(q.acceptedAnswers) : null,
      q.blanks ? JSON.stringify(q.blanks) : null,
      q.pairs ? JSON.stringify(q.pairs) : null,
    ],
  );
}

const optionsJson = (q: ParsedQuestion) => (q.options ? JSON.stringify(q.options) : null);
const itemsJson = (q: ParsedQuestion) => (q.items ? JSON.stringify(q.items) : null); // match only

// --- bulk import -----------------------------------------------------------------

/**
 * Import already-validated questions into ONE subject as ONE transaction: if anything
 * goes wrong nothing is saved (not even new topics). A question that already exists
 * (same topic, level and wording) is UPDATED in place, so its id - and any student
 * answers - are kept.
 */
export async function importQuestions(subjectId: number, questions: ParsedQuestion[], actor: QuestionActor): Promise<ImportSummary> {
  return withTransaction(async (client) => {
    const counters = { newTopics: 0 };
    const topicCache = new Map<string, number>();
    let created = 0;
    let updated = 0;

    for (const [index, q] of questions.entries()) {
      const topicId = await findOrCreateTopic(client, subjectId, q.topic, topicCache, counters);
      // The unique key (topic_id, level, text_hash) is what makes a re-upload update instead of duplicate.
      // `xmax = 0` is true only for a freshly inserted row.
      const saved = await client.query<{ id: number; inserted: boolean }>(
        `INSERT INTO questions (topic_id, level, type, text, options, max_marks, image_url, owner_id, items, blank_count)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $10::jsonb, $11)
         ON CONFLICT (topic_id, level, text_hash) DO UPDATE
            SET type = EXCLUDED.type, text = EXCLUDED.text, options = EXCLUDED.options,
                max_marks = EXCLUDED.max_marks, image_url = EXCLUDED.image_url,
                items = EXCLUDED.items, blank_count = EXCLUDED.blank_count, updated_at = now()
          WHERE $9::boolean OR questions.owner_id = $8
         RETURNING id, (xmax = 0) AS inserted`,
        [topicId, q.level, q.type, q.text, optionsJson(q), q.maxMarks, q.imageUrl, actor.id, actor.role === "admin", itemsJson(q), q.blankCount],
      );
      // A NEW question is owned by the uploader. A question that already exists keeps its owner; the update above only goes through
      // for the Hakimov or the question's own owner, otherwise no row comes back and the whole import is refused.
      if (saved.rows.length === 0) throw new NotYourQuestionError(index + 2);
      await writeScheme(client, saved.rows[0].id, q);
      if (saved.rows[0].inserted) created++;
      else updated++;
    }
    return { created, updated, ...counters };
  });
}

// --- add / edit one question -------------------------------------------------------

/** Returns an error message, or null on success. */
export async function createQuestion(subjectId: number, q: ParsedQuestion, ownerId: number): Promise<string | null> {
  try {
    await withTransaction(async (client) => {
      const topicId = await findOrCreateTopic(client, subjectId, q.topic, new Map(), { newTopics: 0 });
      const saved = await client.query<{ id: number }>(
        `INSERT INTO questions (topic_id, level, type, text, options, max_marks, image_url, owner_id, items, blank_count)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::jsonb, $10) RETURNING id`,
        [topicId, q.level, q.type, q.text, optionsJson(q), q.maxMarks, q.imageUrl, ownerId, itemsJson(q), q.blankCount],
      );
      await writeScheme(client, saved.rows[0].id, q);
    });
    return null;
  } catch (err) {
    if (isUniqueViolation(err)) return "This question already exists in that subject, topic and level. Find it in the list and edit it instead.";
    throw err;
  }
}

/** Returns an error message, or null on success. */
export async function updateQuestion(id: number, subjectId: number, q: ParsedQuestion, actor: QuestionActor): Promise<string | null> {
  try {
    const found = await withTransaction(async (client) => {
      // The owner is read (and the row locked) first: a teacher may only change a question they own. The update never touches
      // owner_id, so nobody can hand a question to someone else this way (only the Hakimov's assign tool does that).
      const current = await client.query<{ owner_id: number | null; type: string }>("SELECT owner_id, type FROM questions WHERE id = $1 FOR UPDATE", [id]);
      if (current.rows.length === 0) return "missing" as const;
      if (current.rows[0].type === "pic_mcq") return "picture_mcq" as const; // only the pack importer changes these (picture + correct letter)
      if (actor.role !== "admin" && current.rows[0].owner_id !== actor.id) return "forbidden" as const;
      const topicId = await findOrCreateTopic(client, subjectId, q.topic, new Map(), { newTopics: 0 });
      const result = await client.query(
        `UPDATE questions
            SET topic_id = $2, level = $3, type = $4, text = $5, options = $6::jsonb,
                max_marks = $7, image_url = $8, items = $9::jsonb, blank_count = $10, updated_at = now()
          WHERE id = $1`,
        [id, topicId, q.level, q.type, q.text, optionsJson(q), q.maxMarks, q.imageUrl, itemsJson(q), q.blankCount],
      );
      if (result.rowCount === 0) return "missing" as const;
      await writeScheme(client, id, q);
      return "ok" as const;
    });
    if (found === "forbidden") return "You can only edit your own questions.";
    if (found === "picture_mcq") return "Picture multiple-choice questions cannot be edited here. Import the pack again to change them.";
    return found === "ok" ? null : "That question no longer exists.";
  } catch (err) {
    if (isUniqueViolation(err)) return "Another question with the same wording already exists in that subject, topic and level.";
    throw err;
  }
}

/**
 * True when this question's official mark scheme is a PICTURE (imported topical packs). Such a
 * question may have an empty text scheme: the picture is the scheme. Admin code only.
 */
export async function hasSchemeImage(questionId: number): Promise<boolean> {
  const rows = await query<{ has: boolean }>("SELECT image IS NOT NULL AS has FROM mark_schemes WHERE question_id = $1", [questionId]);
  return rows[0]?.has ?? false;
}

/** The mark scheme picture of a question, for the admin preview. Admin code only. */
export async function getSchemeImage(questionId: number): Promise<{ data: Buffer; type: string } | null> {
  const rows = await query<{ image: Uint8Array | null; image_type: string | null }>(
    "SELECT image, image_type FROM mark_schemes WHERE question_id = $1",
    [questionId],
  );
  const row = rows[0];
  return row?.image ? { data: Buffer.from(row.image), type: row.image_type ?? "image/png" } : null;
}

/** What the edit form needs: the form fields as text, plus the subject's id (for the dropdown). */
export type QuestionFormValues = Record<Column | "subject_id", string>;

/**
 * One question as plain form text (for the edit form), INCLUDING its marking scheme.
 * Admin pages only.
 */
export async function getQuestionForEdit(id: number): Promise<QuestionFormValues | null> {
  const rows = await query<{
    subject_id: number;
    subject: string;
    topic: string;
    level: string;
    type: string;
    text: string;
    max_marks: number;
    image_url: string | null;
    options: string[] | null;
    points: string[] | null;
    correct_option: number | null;
    accepted_answers: string[] | null;
    items: string[] | null;
    blanks: BlankScheme[] | null;
    pairs: PairScheme[] | null;
  }>(
    `SELECT s.id AS subject_id, s.name AS subject, t.name AS topic, q.level, q.type, q.text, q.max_marks,
            q.image_url, q.options, q.items, m.points, m.correct_option, m.accepted_answers, m.blanks, m.pairs
       FROM questions q
       JOIN topics t ON t.id = q.topic_id
       JOIN subjects s ON s.id = t.subject_id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
      WHERE q.id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;

  // For mcq show the correct option's TEXT (not its letter): the text always matches back to the same option.
  const correctText = r.type === "mcq" && r.correct_option !== null && r.options ? (r.options[r.correct_option] ?? "") : "";
  // match: the scheme as "1=B" lines; fill_blank: "Pa|pascal @2" lines. Both read back through the same validation. " @n" only when n is not 1.
  const withMarks = (text: string, marks: number) => (marks === 1 ? text : `${text} @${marks}`);
  const correctAnswer =
    r.type === "short"
      ? (r.accepted_answers ?? []).join("\n")
      : r.type === "match"
        ? (r.pairs ?? []).map((p, i) => withMarks(`${i + 1}=${String.fromCharCode(65 + p.option)}`, p.marks)).join("\n")
        : correctText;
  return {
    subject_id: String(r.subject_id),
    subject: r.subject,
    topic: r.topic,
    level: r.level,
    type: r.type,
    question: r.text,
    max_marks: String(r.max_marks),
    marking_scheme: (r.points ?? []).join("\n"),
    options: (r.options ?? []).join("\n"),
    correct_answer: correctAnswer,
    image_url: r.image_url ?? "",
    blanks: (r.blanks ?? []).map((b) => withMarks(b.accepted.join("|"), b.marks)).join("\n"),
    items: (r.items ?? []).join("\n"),
  };
}

// --- listing -----------------------------------------------------------------------

export const PAGE_SIZE = 50;

export type QuestionFilters = {
  ownerId?: number | "none"; // a user id, or "none" = questions with no owner
  subjectId?: number;
  topicId?: number;
  level?: "AS" | "A2";
  type?: QuestionType | "pic_mcq"; // pic_mcq (picture multiple choice) exists only through the pack importer
  search?: string;
  retired?: "active" | "retired"; // unset = both (see lib/admin/question-retire.ts)
  page: number;
};
export type QuestionListRow = {
  id: number;
  subject: string;
  topic: string;
  level: string;
  type: string;
  maxMarks: number;
  text: string;
  ownerId: number | null; // who owns it (null = nobody yet)
  ownerName: string | null;
  retiredAt: Date | string | null; // null = in use; otherwise left out of new tests since then
};

/**
 * The WHERE part for a set of filters (aliases: q = questions, t = topics). The question list AND the Hakimov's "assign questions"
 * tool both use this, so "the current filtered list" means exactly what is on the screen. Values are parameters, never pasted in.
 */
export function questionWhere(filters: Omit<QuestionFilters, "page">, params: unknown[] = []): { whereSql: string; params: unknown[] } {
  const where: string[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (filters.subjectId) add("t.subject_id = ?", filters.subjectId);
  if (filters.topicId) add("q.topic_id = ?", filters.topicId);
  if (filters.level) add("q.level = ?", filters.level);
  if (filters.type) add("q.type = ?", filters.type);
  if (filters.search) add("q.text ILIKE ?", containsPattern(filters.search));
  if (filters.ownerId === "none") where.push("q.owner_id IS NULL");
  else if (filters.ownerId) add("q.owner_id = ?", filters.ownerId);
  if (filters.retired === "active") where.push("q.retired_at IS NULL");
  else if (filters.retired === "retired") where.push("q.retired_at IS NOT NULL");
  return { whereSql: where.length > 0 ? `WHERE ${where.join(" AND ")}` : "", params };
}

/** Who owns this question (null when there is no such question). Used by the edit page and the edit action. */
export async function getQuestionOwner(id: number): Promise<{ ownerId: number | null; ownerName: string | null; retiredAt: Date | string | null } | null> {
  const rows = await query<{ ownerId: number | null; ownerName: string | null; retiredAt: Date | string | null }>(
    `SELECT q.owner_id AS "ownerId", CASE WHEN o.role = 'admin' THEN 'School' ELSE o.name END AS "ownerName", q.retired_at AS "retiredAt" FROM questions q LEFT JOIN users o ON o.id = q.owner_id WHERE q.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function listQuestions(filters: QuestionFilters): Promise<{ rows: QuestionListRow[]; total: number }> {
  const { whereSql, params } = questionWhere(filters);

  const page = Number.isSafeInteger(filters.page) && filters.page >= 1 ? Math.min(filters.page, 100_000) : 1;
  // One query gives the page AND the total (count(*) OVER () is the total before LIMIT), as in the students list.
  const found = await query<QuestionListRow & { total: number }>(
    `SELECT q.id, s.name AS subject, t.name AS topic, q.level, q.type, q.max_marks AS "maxMarks", q.text,
            q.owner_id AS "ownerId", CASE WHEN o.role = 'admin' THEN 'School' ELSE o.name END AS "ownerName", q.retired_at AS "retiredAt", (count(*) OVER ())::int AS total
       FROM questions q
       JOIN topics t ON t.id = q.topic_id
       JOIN subjects s ON s.id = t.subject_id
       LEFT JOIN users o ON o.id = q.owner_id
       ${whereSql}
      ORDER BY lower(s.name), lower(t.name), q.level, q.id
      LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    params,
  );
  if (found.length > 0) return { rows: found.map(({ total: _total, ...row }) => row), total: found[0].total };
  if (page === 1) return { rows: [], total: 0 };

  // A page past the end: count separately (rare).
  const [{ count }] = await query<{ count: number }>(
    `SELECT count(*)::int AS count FROM questions q JOIN topics t ON t.id = q.topic_id ${whereSql}`,
    params,
  );
  return { rows: [], total: count };
}

export type TopicOption = { topicId: number; subjectId: number; subject: string; topic: string };

/** { "3": ["Motion", "Forces"], ... }: topic names by subject id, for the form's topic suggestions. */
export function topicsBySubject(topics: TopicOption[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of topics) (out[String(t.subjectId)] ??= []).push(t.topic);
  return out;
}

/**
 * Every subject (A-Z, also those without topics) and every subject/topic pair, from ONE query: fills the subject
 * dropdown, the topic filter and the topic suggestions on the form.
 */
export async function listSubjectsAndTopics(): Promise<{ subjects: { id: number; name: string }[]; topics: TopicOption[] }> {
  const rows = await query<{ subjectId: number; subject: string; topicId: number | null; topic: string | null }>(
    `SELECT s.id AS "subjectId", s.name AS subject, t.id AS "topicId", t.name AS topic
       FROM subjects s LEFT JOIN topics t ON t.subject_id = s.id
      ORDER BY lower(s.name), lower(t.name)`,
  );
  const subjects = new Map<number, { id: number; name: string }>(); // a Map keeps the first-seen (A-Z) order
  const topics: TopicOption[] = [];
  for (const r of rows) {
    subjects.set(r.subjectId, { id: r.subjectId, name: r.subject });
    if (r.topicId !== null && r.topic !== null) topics.push({ topicId: r.topicId, subjectId: r.subjectId, subject: r.subject, topic: r.topic });
  }
  return { subjects: [...subjects.values()], topics };
}
