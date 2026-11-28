"use server";
// Main Admin only: approve / reject / deactivate teachers. (Every approved teacher sees every class, so there is nothing to assign.)
// EVERY action calls requireAdmin() as its very first line, so a student, a teacher (even an approved one) or a
// logged-out visitor who calls these directly is turned away before anything is read from the form.
// The ids are only pointers: the real checks (is this a teacher? is this move allowed?) happen in lib/admin/teachers.ts.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { setTeacherStatus } from "@/lib/admin/teachers";

export type TeacherActionState = { error?: string; done?: string };

function teacherIdOf(formData: FormData): number | null {
  const id = Number(formData.get("teacher_id"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function changeStatus(formData: FormData, to: "approved" | "rejected" | "deactivated", adminId: number, done: string): Promise<TeacherActionState> {
  const teacherId = teacherIdOf(formData);
  if (!teacherId) return { error: "Unknown teacher." };
  if (!(await setTeacherStatus(teacherId, to, adminId))) return { error: "That teacher was not found, or their status has already changed." };
  revalidatePath("/admin", "layout");
  return { done };
}

/** "Approve": the teacher can use the site from their next page load. (Also brings back a rejected or deactivated teacher.) */
export async function approveTeacherAction(_prev: TeacherActionState, formData: FormData): Promise<TeacherActionState> {
  const admin = await requireAdmin();
  return changeStatus(formData, "approved", admin.id, "Approved. They can use the site on their next page load.");
}

/** "Reject": a waiting teacher is turned down. */
export async function rejectTeacherAction(_prev: TeacherActionState, formData: FormData): Promise<TeacherActionState> {
  const admin = await requireAdmin();
  return changeStatus(formData, "rejected", admin.id, "Rejected.");
}

/** "Deactivate": an approved teacher is switched off (they are blocked on their next page load). */
export async function deactivateTeacherAction(_prev: TeacherActionState, formData: FormData): Promise<TeacherActionState> {
  const admin = await requireAdmin();
  return changeStatus(formData, "deactivated", admin.id, "Deactivated. They are blocked on their next page load.");
}
