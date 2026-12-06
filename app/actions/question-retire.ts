"use server";
// Hakimov ONLY: retire and restore questions (see "Retired questions" in CLAUDE.md). A retired question is left out of NEW tests;
// nothing is deleted. requireAdmin() is the very first thing every action does, so a student, a teacher (even an approved one) or
// a logged-out visitor who calls one directly is turned away before anything is read. Ids from the browser are checked here.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { listSubjectsAndTopics } from "@/lib/admin/questions";
import { findReplaceable, restoreRetired, retireReplaced, setQuestionRetired } from "@/lib/admin/question-retire";

export type RetireState = { error?: string; done?: string };
export type ReplaceState = RetireState & {
  /** What "Check" found for one subject. Nothing has been changed yet. */
  preview?: { subjectId: number; subject: string; replaceable: number; partial: number; unmatched: number };
};

/** A database id typed by a browser: digits only, no sign, no "1e9", small enough for the integer column. Anything else = null. */
function parseId(value: FormDataEntryValue | null): number | null {
  return typeof value === "string" && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : null;
}

async function findSubject(value: FormDataEntryValue | null): Promise<{ id: number; name: string } | null> {
  const id = parseId(value);
  if (id === null) return null;
  const { subjects } = await listSubjectsAndTopics();
  return subjects.find((s) => s.id === id) ?? null;
}

/** The question list, and every student page (topic counts and Start forms change). */
function refreshPages(): void {
  revalidatePath("/admin/questions");
  revalidatePath("/", "layout");
}

const questions = (n: number) => `${n} question${n === 1 ? "" : "s"}`;

/** One row of the list: retired = "1" retires the question, "0" restores it. */
export async function setQuestionRetiredAction(_prev: RetireState, formData: FormData): Promise<RetireState> {
  const admin = await requireAdmin(); // first await: Hakimov only

  const id = parseId(formData.get("id"));
  const wanted = formData.get("retired");
  if (id === null || (wanted !== "1" && wanted !== "0")) return { error: "That request was not understood. Reload the page and try again." };
  const changed = await setQuestionRetired(admin.id, id, wanted === "1");
  refreshPages(); // also when nothing changed: the screen may be out of date
  if (!changed) return { error: "Nothing changed. The question may have been changed already: reload the page." };
  return { done: wanted === "1" ? "Retired." : "Restored." };
}

/**
 * Picture questions that now have a text version. step = "apply" retires them; any other step only CHECKS (changes nothing).
 * The apply step passes the number the Hakimov saw; if the real number is different, nothing is retired.
 */
export async function replaceQuestionsAction(_prev: ReplaceState, formData: FormData): Promise<ReplaceState> {
  const admin = await requireAdmin(); // first await: Hakimov only

  const subject = await findSubject(formData.get("subject_id"));
  if (!subject) return { error: "Please choose a subject." };

  if (formData.get("step") !== "apply") {
    const { replaceable, partial, unmatched } = await findReplaceable(subject.id);
    return { preview: { subjectId: subject.id, subject: subject.name, replaceable, partial, unmatched } };
  }

  // What was confirmed must be for this subject (the Hakimov may have changed the dropdown after checking).
  if (parseId(formData.get("expected_subject")) !== subject.id) return { error: "You changed the subject after checking. Please check again." };
  const expected = parseId(formData.get("expected")); // 0 or junk = nothing was confirmed
  if (expected === null) return { error: "There is nothing to retire. Please check again." };
  const result = await retireReplaced(admin.id, subject.id, expected);
  if (!result.ok) {
    return { error: `The number of picture questions that can be retired changed while you were deciding (it is now ${result.found}). Nothing was retired. Please check again.` };
  }
  refreshPages();
  return { done: `Done. ${questions(result.changed)} in ${subject.name} retired. Nothing was deleted, and you can restore them.` };
}

/** Put every retired question of one subject back into use. confirm = "yes" is sent by the second button only. */
export async function restoreAllRetiredAction(_prev: RetireState, formData: FormData): Promise<RetireState> {
  const admin = await requireAdmin(); // first await: Hakimov only

  const subject = await findSubject(formData.get("subject_id"));
  if (!subject) return { error: "Please choose a subject." };
  if (formData.get("confirm") !== "yes") return { error: "Please confirm that you want to restore them." };
  const restored = await restoreRetired(admin.id, subject.id);
  refreshPages();
  return { done: `Done. ${questions(restored)} in ${subject.name} restored.` };
}
