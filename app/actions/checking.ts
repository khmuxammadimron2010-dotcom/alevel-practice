"use server";
// Staff actions of the "Tests to check" page: save the marks for later, or finish and send them to the student.
// EVERY action calls requireStaff() as its very first line. WHICH tests this person may mark is then decided from the
// database inside the same transaction that saves (lib/admin/checking.ts): a teacher only their ticked subjects.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { CHECK_NOT_FOUND, parseCheckId, saveCheck, type CheckResult } from "@/lib/admin/checking";

export type CheckState = { error?: string; problems?: string[]; done?: string };

const textOf = (value: FormDataEntryValue | null): string | null => (typeof value === "string" ? value : null);

async function save(staffId: number, formData: FormData, finish: boolean): Promise<{ attemptId: number; result: CheckResult } | null> {
  const attemptId = parseCheckId(formData.get("attempt_id"));
  if (!attemptId) return null;
  // was_<name> = what the page showed when it was loaded. "Save for later" writes only what was CHANGED on this page, so a
  // page opened earlier (a second tab, a colleague) cannot wipe work saved since. Finishing writes exactly what is on screen.
  const norm = (text: string) => text.replace(/\r\n/g, "\n").trim();
  const field = (name: string): string | null => {
    const now = textOf(formData.get(name));
    const was = textOf(formData.get(`was_${name}`));
    return !finish && now !== null && was !== null && norm(now) === norm(was) ? null : now;
  };
  const result = await saveCheck({
    viewerId: staffId,
    attemptId,
    finish,
    // The form has mark_<answer id> and feedback_<answer id>. Only this test's own answers are ever looked up.
    entry: (answerId) => ({ markText: field(`mark_${answerId}`), feedbackText: field(`feedback_${answerId}`) }),
  });
  return { attemptId, result };
}

/** "Save for later": keeps what was typed. The test stays in the list and the student sees nothing. */
export async function saveCheckDraftAction(_prev: CheckState, formData: FormData): Promise<CheckState> {
  const staff = await requireStaff();
  const saved = await save(staff.id, formData, false);
  if (!saved) return { error: CHECK_NOT_FOUND };
  if (!saved.result.ok) return { error: saved.result.error, problems: saved.result.problems };
  revalidatePath("/admin", "layout");
  return { done: "Saved for later. The student cannot see it until you finish checking." };
}

/** "Finish checking and send to student": every answer needs a mark; then the test is done. */
export async function finishCheckAction(_prev: CheckState, formData: FormData): Promise<CheckState> {
  const staff = await requireStaff();
  const saved = await save(staff.id, formData, true);
  if (!saved) return { error: CHECK_NOT_FOUND };
  if (!saved.result.ok) return { error: saved.result.error, problems: saved.result.problems };
  revalidatePath("/admin", "layout");
  redirect(`/admin/check?sent=${saved.attemptId}`);
}
