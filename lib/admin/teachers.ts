// Teacher accounts, from the Main Admin's side: who is waiting, approve / reject / deactivate, and which classes
// each teacher may see. Only the Main Admin's pages and actions may call the functions that change anything
// (every action calls requireAdmin first). Never selects a password hash.
import { query } from "../db";
import { listClassesWithCounts, type ClassWithCount } from "./classes";

export type TeacherStatusValue = "pending" | "approved" | "rejected" | "deactivated";

export type TeacherRow = {
  id: number;
  name: string;
  email: string;
  note: string | null; // "what do you teach" (optional), written by the teacher when registering
  status: TeacherStatusValue;
  createdAt: Date;
  changedAt: Date | null;
  usesGoogle: boolean;
};

/** Every teacher account, newest first. A school has a handful, so one query without paging is fine. */
export async function listTeachers(): Promise<TeacherRow[]> {
  return query<TeacherRow>(
    `SELECT u.id, u.name, u.email, u.teacher_note AS note, u.teacher_status AS status, u.created_at AS "createdAt",
            u.teacher_status_changed_at AS "changedAt", (u.google_sub IS NOT NULL) AS "usesGoogle"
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
      RETURNING id`,
    [teacherId, to, adminId, ALLOWED_MOVES[to]],
  );
  return done.length > 0;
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
