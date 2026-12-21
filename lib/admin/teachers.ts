// Teacher accounts, from the Hakimov's side: who is waiting, approve / reject / deactivate, and which subjects
// each teacher checks. Only the Hakimov's pages and actions may call the functions that change anything
// (every action calls requireAdmin first). Never selects a password hash.
import { query, withTransaction } from "../db";
import { env } from "../env";
import { listClassesWithCounts, type ClassWithCount } from "./classes";

export type TeacherStatusValue = "pending" | "approved" | "rejected" | "deactivated";

export type TeacherRow = {
  id: number;
  name: string;
  avatarVersion: number | string | null; // picture version number only
  email: string;
  note: string | null; // "what do you teach" (optional), written by the teacher when registering
  status: TeacherStatusValue;
  createdAt: Date;
  changedAt: Date | null;
  usesGoogle: boolean;
  emailVerified: boolean; // the owner of the address proved it (Google, or the emailed link)
};

/** Every teacher account, newest first. A school has a handful, so one query without paging is fine. */
export async function listTeachers(): Promise<TeacherRow[]> {
  return query<TeacherRow>(
    `SELECT u.id, u.name, u.avatar_version AS "avatarVersion", u.email, u.teacher_note AS note, u.teacher_status AS status, u.created_at AS "createdAt",
            u.teacher_status_changed_at AS "changedAt", (u.google_sub IS NOT NULL) AS "usesGoogle", (u.email_verified_at IS NOT NULL) AS "emailVerified"
       FROM users u
      WHERE u.role = 'teacher'
      ORDER BY u.created_at DESC, u.id DESC`,
  );
}

/** The statuses a teacher may move to, and the statuses they must be in right now to move there. */
const ALLOWED_MOVES: Record<"approved" | "rejected" | "deactivated", TeacherStatusValue[]> = {
  approved: ["pending", "rejected", "deactivated"], // Approve (also brings back a rejected or deactivated teacher)
  rejected: ["pending"], // Reject a request
  deactivated: ["approved"], // Switch an approved teacher off
};

/** Change a TEACHER's status. Returns false when there is no such teacher or the move is not allowed from where they are. */
export async function setTeacherStatus(teacherId: number, to: "approved" | "rejected" | "deactivated", adminId: number): Promise<boolean> {
  const done = await query(
    `UPDATE users
        SET teacher_status = $2, teacher_status_changed_at = now(), teacher_status_changed_by = $3
      WHERE id = $1 AND role = 'teacher' AND teacher_status = ANY($4::text[])
        AND ($2 <> 'approved' OR email_verified_at IS NOT NULL OR NOT $5::boolean)
      RETURNING id`,
    [teacherId, to, adminId, ALLOWED_MOVES[to], env.mailEnabled],
  );
  return done.length > 0;
}

// --- which subjects a teacher checks ------------------------------------------------------------------

/** Every (teacher, subject) tick. A school has a handful of each, so one query is fine. */
export async function listTeacherSubjects(): Promise<{ teacherId: number; subjectId: number }[]> {
  return query<{ teacherId: number; subjectId: number }>(
    'SELECT teacher_id AS "teacherId", subject_id AS "subjectId" FROM teacher_subjects ORDER BY teacher_id, subject_id',
  );
}

/**
 * Save the ticked subjects of one teacher (an empty list = none). Only an APPROVED teacher and only subjects that exist;
 * otherwise nothing changes. A tick that was already there keeps who gave it and when.
 */
export async function setTeacherSubjects(teacherId: number, subjectIds: number[], adminId: number): Promise<"saved" | "no_teacher" | "no_subject"> {
  const ids = [...new Set(subjectIds)];
  return withTransaction(async (client) => {
    // Lock the teacher, so two saves (or a save and a deactivation) cannot mix.
    const teacher = await client.query(
      "SELECT 1 FROM users WHERE id = $1 AND role = 'teacher' AND teacher_status = 'approved' FOR UPDATE",
      [teacherId],
    );
    if (teacher.rows.length === 0) return "no_teacher";
    const real = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM subjects WHERE id = ANY($1::int[])", [ids]);
    if (real.rows[0].n !== ids.length) return "no_subject";
    await client.query("DELETE FROM teacher_subjects WHERE teacher_id = $1 AND NOT (subject_id = ANY($2::int[]))", [teacherId, ids]);
    await client.query(
      `INSERT INTO teacher_subjects (teacher_id, subject_id, assigned_by)
       SELECT $1, wanted, $3 FROM unnest($2::int[]) AS wanted
       ON CONFLICT (teacher_id, subject_id) DO NOTHING`,
      [teacherId, ids, adminId],
    );
    return "saved";
  });
}

export type TeacherHome = {
  classes: ClassWithCount[]; // every class
  students: number;
  needsReview: number; // flagged answers of all students
};

/** The numbers on a teacher's own dashboard: every class, every student, and the review list size. */
export async function getTeacherHome(): Promise<TeacherHome> {
  // Two independent queries: ask at the same time.
  const [classes, [{ n }]] = await Promise.all([
    listClassesWithCounts(),
    query<{ n: number }>("SELECT count(*)::int AS n FROM answers WHERE needs_review"),
  ]);
  return { classes, students: classes.reduce((sum, c) => sum + c.students, 0), needsReview: n };
}
