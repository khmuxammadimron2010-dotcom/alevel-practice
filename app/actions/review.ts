"use server";
// Staff-only actions for the review tools (override a mark, or keep the AI's mark): the Main Admin, or any APPROVED teacher
// (every class). Who did it and when is saved with the change, and the original AI mark is kept.
// EVERY action calls requireStaff() as its very first line: a student, a logged-out visitor, or a teacher who is waiting,
// rejected or deactivated can never get past it.
import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { MAX_BULK_KEEP, keepAiMark, keepAiMarkBulk, overrideAnswer } from "@/lib/admin/review";

export type ReviewState = { error?: string; done?: string };

/** The answer id from the form. (The id is only a pointer: the real checks happen against the database.) */
function answerIdOf(formData: FormData): number | null {
  const id = Number(formData.get("answer_id"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** "Save my mark": override the mark and the feedback of one answer. */
export async function overrideMarkAction(_prev: ReviewState, formData: FormData): Promise<ReviewState> {
  const staff = await requireStaff(); // every staff action re-checks who is calling (an unapproved teacher never gets past)
  const answerId = answerIdOf(formData);
  if (!answerId) return { error: "Unknown answer." };

  const result = await overrideAnswer({
    answerId,
    markText: String(formData.get("mark") ?? ""),
    feedbackText: String(formData.get("feedback") ?? ""),
    adminId: staff.id, // recorded with the change (and the date), next to the kept original AI mark
  });
  if (!result.ok) return { error: result.error };

  revalidatePath("/admin", "layout"); // the review list, class charts and student pages all show these marks
  return { done: "Saved. The student now sees your mark." };
}

/** "Mark as reviewed, keep AI mark": the mark stays, the review flag goes. */
export async function keepAiMarkAction(_prev: ReviewState, formData: FormData): Promise<ReviewState> {
  const staff = await requireStaff();
  const answerId = answerIdOf(formData);
  if (!answerId) return { error: "Unknown answer." };

  const result = await keepAiMark(answerId, staff.id);
  if (!result.ok) return { error: result.error };

  revalidatePath("/admin", "layout");
  return { done: "Marked as reviewed." };
}

/**
 * "Keep AI mark for the ticked answers" on the review list: every ticked answer keeps the AI's mark and loses its review flag.
 * At most MAX_BULK_KEEP ids; all-or-nothing (see keepAiMarkBulk). Who did it and when is recorded with each answer.
 */
export async function keepAiMarkBulkAction(_prev: ReviewState, formData: FormData): Promise<ReviewState> {
  const staff = await requireStaff();
  const raw = formData.getAll("answer_id");
  if (raw.length > MAX_BULK_KEEP) return { error: `You can keep at most ${MAX_BULK_KEEP} answers at a time.` };

  const result = await keepAiMarkBulk(raw.map((value) => Number(value)), staff.id);
  if (!result.ok) return { error: result.error };

  revalidatePath("/admin", "layout");
  return { done: `Done: the AI's mark was kept for ${result.kept} answer${result.kept === 1 ? "" : "s"}.` };
}
