// Admin-side subject queries. Subject names are unique ignoring upper/lower case
// (enforced by the subjects_name_lower_idx index from migration 005).
import { query } from "../db";
import { isUniqueViolation } from "./sql";

export type SubjectOption = { id: number; name: string };

export type SubjectSummary = {
  id: number;
  name: string;
  questions: number; // total questions in the subject
  topics: { id: number; name: string; questions: number; intro: string }[];
};

/** Every subject, A-Z. Fills the Subject dropdowns. */
export async function listSubjects(): Promise<SubjectOption[]> {
  return query<SubjectOption>("SELECT id, name FROM subjects ORDER BY lower(name)");
}

export async function getSubject(id: number): Promise<SubjectOption | null> {
  if (!Number.isInteger(id) || id < 1) return null;
  const rows = await query<SubjectOption>("SELECT id, name FROM subjects WHERE id = $1", [id]);
  return rows[0] ?? null;
}

/** Subjects with their topics and question counts: ONE query, grouped here. */
export async function listSubjectsWithTopics(): Promise<SubjectSummary[]> {
  const rows = await query<{ subjectId: number; subject: string; topicId: number | null; topic: string | null; intro: string | null; questions: number }>(
    `SELECT s.id AS "subjectId", s.name AS subject, t.id AS "topicId", t.name AS topic, t.intro, count(q.id)::int AS questions
       FROM subjects s
       LEFT JOIN topics t ON t.subject_id = s.id
       LEFT JOIN questions q ON q.topic_id = t.id
      GROUP BY s.id, t.id
      ORDER BY lower(s.name), lower(t.name)`,
  );
  const subjects: SubjectSummary[] = [];
  for (const r of rows) {
    let subject = subjects[subjects.length - 1];
    if (!subject || subject.id !== r.subjectId) {
      subject = { id: r.subjectId, name: r.subject, questions: 0, topics: [] };
      subjects.push(subject);
    }
    if (r.topicId !== null && r.topic !== null) {
      subject.topics.push({ id: r.topicId, name: r.topic, questions: r.questions, intro: r.intro ?? "" });
      subject.questions += r.questions;
    }
  }
  return subjects;
}

const DUPLICATE = (name: string) => `A subject called "${name}" already exists (capital letters don't matter).`;

/** Returns an error message, or null on success. */
export async function createSubject(name: string): Promise<string | null> {
  try {
    await query("INSERT INTO subjects (name) VALUES ($1)", [name]);
    return null;
  } catch (err) {
    if (isUniqueViolation(err)) return DUPLICATE(name);
    throw err;
  }
}

/** Returns an error message, or null on success. Questions keep their subject (they point at its id). */
export async function renameSubject(id: number, name: string): Promise<string | null> {
  try {
    await query("UPDATE subjects SET name = $2 WHERE id = $1", [id, name]);
    return null;
  } catch (err) {
    if (isUniqueViolation(err)) return DUPLICATE(name);
    throw err;
  }
}

/** Save a topic's explanation (blank = none). Plain text, at most 4,000 characters. Returns false when the topic does not exist. */
export async function saveTopicIntro(topicId: number, intro: string): Promise<boolean> {
  const text = intro.replace(/\r\n/g, "\n").trim().slice(0, 4000);
  const rows = await query<{ id: number }>(`UPDATE topics SET intro = NULLIF($2, '') WHERE id = $1 RETURNING id`, [topicId, text]);
  return rows.length > 0;
}
