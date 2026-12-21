"use server";
// Hakimov only: approve / reject / deactivate teachers, and choose which subjects an approved teacher checks.
// (Every approved teacher sees every class; the subjects only decide whose finished tests they mark.)
// EVERY action calls requireAdmin() as its very first line, so a student, a teacher (even an approved one) or a
// logged-out visitor who calls these directly is turned away before anything is read from the form.
// The ids are only pointers: the real checks (is this a teacher? is this move allowed?) happen in lib/admin/teachers.ts.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { setTeacherStatus, setTeacherSubjects } from "@/lib/admin/teachers";

export type TeacherActionState = { error?: string; done?: string };

function teacherIdOf(formData: FormData): number | null {
  const id = Number(formData.get("teacher_id"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function changeStatus(formData: FormData, to: "approved" | "rejected" | "deactivated", adminId: number, done: string): Promise<TeacherActionState> {
  const teacherId = teacherIdOf(formData);
  if (!teacherId) return { error: "Unknown teacher." };
  if (!(await setTeacherStatus(teacherId, to, adminId))) return { error: "That teacher was not found, their status has already changed, or (when email sending is on) their email is not verified yet." };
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

const MAX_ID = 2_147_483_647;
const MAX_TICKS = 500;

/** A positive whole number written with digits only (anything else: null). */
function digitsId(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || !/^\d{1,10}$/.test(value)) return null;
  const id = Number(value);
  return id >= 1 && id <= MAX_ID ? id : null;
}

/** "Save subjects": which subjects' finished tests this teacher checks. No box ticked = none. */
export async function saveTeacherSubjectsAction(_prev: TeacherActionState, formData: FormData): Promise<TeacherActionState> {
  const admin = await requireAdmin();
  const teacherId = digitsId(formData.get("teacher_id"));
  if (!teacherId) return { error: "Unknown teacher." };
  const sent = formData.getAll("subject_id");
  const subjectIds = sent.map(digitsId);
  if (sent.length > MAX_TICKS || subjectIds.some((id) => id === null)) return { error: "Unknown subject. Nothing was changed." };

  const result = await setTeacherSubjects(teacherId, subjectIds as number[], admin.id);
  if (result === "no_teacher") return { error: "That teacher was not found, or is not approved." };
  if (result === "no_subject") return { error: "Unknown subject. Nothing was changed." };
  revalidatePath("/admin", "layout");
  return { done: "Saved." };
}
