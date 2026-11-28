"use server";
// Admin-only actions on students.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { resetStudentPassword } from "@/lib/admin/password-reset";
import { moveStudentToClass } from "@/lib/admin/student-detail";

export type ResetState = {
  error?: string;
  // The temporary password, sent back ONCE in this response and only ever kept on screen.
  reset?: { name: string; email: string; tempPassword: string };
};

/** The teacher's "Reset password" button on /admin/students. */
export async function resetPasswordAction(_prev: ResetState, formData: FormData): Promise<ResetState> {
  await requireAdmin(); // every admin action re-checks who is calling (a student cannot reset anyone)

  const studentId = Number(formData.get("student_id"));
  if (!Number.isInteger(studentId) || studentId < 1) return { error: "Unknown student." };

  const result = await resetStudentPassword(studentId); // students only: never the teacher's account
  if (!result) return { error: "That student was not found." };
  return { reset: result };
}

export type MoveState = { error?: string; done?: string };

/** The "Save" button of "Move to another class" on /admin/students/[id]. */
export async function moveStudentAction(_prev: MoveState, formData: FormData): Promise<MoveState> {
  await requireAdmin(); // a student cannot move anybody (or themselves)

  const studentId = Number(formData.get("student_id"));
  const classId = Number(formData.get("class_id"));
  if (!Number.isInteger(studentId) || studentId < 1) return { error: "Unknown student." };
  if (!Number.isInteger(classId) || classId < 1) return { error: "Please choose a class." };

  const error = await moveStudentToClass(studentId, classId);
  if (error) return { error };

  revalidatePath("/admin", "layout"); // class charts and tables follow the student
  return { done: "Saved. The student's history stays with them and the class pages are updated." };
}
