// Question ownership from the Hakimov's side: who can be given questions, how many questions a choice would change, and the
// change itself. Only the Hakimov's action (app/actions/question-owners.ts, requireAdmin first) calls assignQuestions.
//
// Ownership ONLY records who owns a question: this file writes questions.owner_id and nothing else (not even updated_at), so
// nothing students see, and no mark, attempt or result, is affected.
import { query } from "../db";
import { questionWhere, type QuestionFilters } from "./questions";

/** Which questions an assignment covers. */
export type AssignScope = "all" | "unowned" | "filtered";
export type StaffOption = { id: number; name: string };

/** The people a question can be given to: APPROVED teachers only (pending, rejected and deactivated ones are not offered). */
export async function listAssignableTeachers(): Promise<StaffOption[]> {
  return query<StaffOption>("SELECT id, name FROM users WHERE role = 'teacher' AND teacher_status = 'approved' ORDER BY lower(name), id");
}

/** One approved teacher by id, or null (a student, the Hakimov, a waiting / rejected / deactivated teacher, or a made-up id). */
export async function findAssignableTeacher(id: number): Promise<StaffOption | null> {
  if (!Number.isInteger(id) || id < 1) return null;
  const rows = await query<StaffOption>("SELECT id, name FROM users WHERE id = $1 AND role = 'teacher' AND teacher_status = 'approved'", [id]);
  return rows[0] ?? null;
}

/** For the owner filter on the question list: everybody who can own a question (the Hakimov and teachers). */
export async function listOwnerOptions(): Promise<StaffOption[]> {
  return query<StaffOption>("SELECT id, CASE WHEN role = 'admin' THEN 'School' ELSE name END AS name FROM users WHERE role IN ('admin', 'teacher') ORDER BY lower(name), id");
}

/** The WHERE for "these questions that do not already belong to this teacher", for the chosen scope. Values are parameters. */
function selection(teacherId: number, scope: AssignScope, filters: Omit<QuestionFilters, "page">) {
  const chosen: Omit<QuestionFilters, "page"> = scope === "all" ? {} : scope === "unowned" ? { ownerId: "none" } : filters;
  const { whereSql, params } = questionWhere(chosen);
  params.push(teacherId);
  const teacher = `$${params.length}`;
  const parts = [whereSql.replace(/^WHERE /, "") || "TRUE", `q.owner_id IS DISTINCT FROM ${teacher}`, `EXISTS (SELECT 1 FROM users u WHERE u.id = ${teacher} AND u.role = 'teacher' AND u.teacher_status = 'approved')`];
  return { condition: parts.join(" AND "), params };
}

/** How many questions would change (those not already owned by this teacher). Used for the "are you sure?" step. */
export async function countToAssign(teacherId: number, scope: AssignScope, filters: Omit<QuestionFilters, "page">): Promise<number> {
  const { condition, params } = selection(teacherId, scope, filters);
  const [{ n }] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM questions q JOIN topics t ON t.id = q.topic_id WHERE ${condition}`, params);
  return n;
}

/** Give the questions to the teacher. Returns how many really changed (questions the teacher already owned are left alone). */
export async function assignQuestions(teacherId: number, scope: AssignScope, filters: Omit<QuestionFilters, "page">): Promise<number> {
  const { condition, params } = selection(teacherId, scope, filters);
  const idParam = `$${params.length}`; // the teacher id is the last parameter
  const changed = await query<{ id: number }>(
    `UPDATE questions q SET owner_id = ${idParam}
       FROM topics t
      WHERE t.id = q.topic_id AND ${condition}
      RETURNING q.id`,
    params,
  );
  return changed.length;
}
