"use server";
// Hakimov ONLY: give questions to an approved teacher. requireAdmin() is the very first thing this action does, so a student,
// a teacher (even an approved one) or a logged-out visitor who calls it directly is turned away before anything is read.
// Two steps in one action: "preview" counts how many questions WOULD change; "apply" recounts on the server (the browser's number is
// only compared, never trusted) and then makes the change. Ownership only records who owns a question: nothing students see changes.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { assignQuestions, countToAssign, findAssignableTeacher, type AssignScope } from "@/lib/admin/question-owners";
import { QUESTION_TYPES } from "@/lib/admin/question-validation";
import type { QuestionFilters } from "@/lib/admin/questions";

export type AssignState = {
  error?: string;
  preview?: { count: number; teacher: string; teacherId: number; scope: AssignScope };
  done?: string;
};

const positive = (value: FormDataEntryValue | null): number | undefined => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** The question list's current filters, sent along as hidden fields (f_subject, f_topic, f_level, f_type, f_q, f_owner, f_retired). */
function filtersOf(formData: FormData): Omit<QuestionFilters, "page"> {
  const level = formData.get("f_level");
  const type = formData.get("f_type");
  const owner = formData.get("f_owner");
  const retired = formData.get("f_retired");
  return {
    subjectId: positive(formData.get("f_subject")),
    topicId: positive(formData.get("f_topic")),
    level: level === "AS" || level === "A2" ? level : undefined,
    type: QUESTION_TYPES.find((t) => t === type),
    search: String(formData.get("f_q") ?? "").trim().slice(0, 100) || undefined,
    ownerId: owner === "none" ? "none" : positive(owner),
    retired: retired === "active" || retired === "retired" ? retired : undefined,
  };
}

export async function assignQuestionsAction(_prev: AssignState, formData: FormData): Promise<AssignState> {
  await requireAdmin(); // first await: Hakimov only

  const teacher = await findAssignableTeacher(Number(formData.get("teacher_id")));
  if (!teacher) return { error: "Please choose an approved teacher. Waiting, rejected and deactivated teachers cannot be given questions." };
  const scopeText = formData.get("scope");
  if (scopeText !== "all" && scopeText !== "unowned" && scopeText !== "filtered") return { error: "Please choose which questions to give." };
  const scope: AssignScope = scopeText;
  const filters = filtersOf(formData);

  const count = await countToAssign(teacher.id, scope, filters);
  // Nothing would change (none match, or the teacher already owns them all): say so, in both steps, and change nothing.
  if (count === 0) return { error: `Nothing to change: ${teacher.name} already owns all of those questions (or none match).` };
  if (formData.get("step") !== "apply") return { preview: { count, teacher: teacher.name, teacherId: teacher.id, scope } };

  // Apply: what the Hakimov confirmed (this teacher, this scope, this many questions) must still be exactly what is being applied.
  // (If they changed the teacher or the scope after the preview, or a teacher added questions in between, nothing is changed.)
  if (Number(formData.get("expected_teacher")) !== teacher.id || formData.get("expected_scope") !== scope) {
    return { error: "You changed the teacher or the questions after checking. Please check how many will change again." };
  }
  if (Number(formData.get("expected")) !== count) return { error: "The number of questions changed while you were deciding. Please check again." };
  const changed = await assignQuestions(teacher.id, scope, filters);
  revalidatePath("/admin/questions");
  return { done: `Done. ${changed} question${changed === 1 ? "" : "s"} now belong${changed === 1 ? "s" : ""} to ${teacher.name}.` };
}
