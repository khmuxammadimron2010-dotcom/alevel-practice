"use server";
// Staff actions (the Main Admin or an approved teacher): CSV upload, add one question, edit one question.
// New questions are owned by whoever saves them. A teacher can change only questions they own; the Main Admin can change all.
// Nothing here ever changes who owns a question (only the Main Admin's assign tool does, see app/actions/question-owners.ts).
// The subject always comes from the Subject dropdown (its id); we look the subject up
// here on the server, so a made-up id or name from the browser cannot create a subject.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { NotYourQuestionError, createQuestion, getQuestionOwner, hasSchemeImage, importQuestions, updateQuestion, type ImportSummary } from "@/lib/admin/questions";
import { getSubject } from "@/lib/admin/subjects";
import { COLUMNS, parseQuestionCsv, validateQuestionFields, type QuestionFields, type RowError } from "@/lib/admin/question-validation";
import type { FormState } from "./auth";

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB is far more than 2000 questions need
const MAX_ERRORS_SHOWN = 100;
const NO_SUBJECT = "Please choose a subject first.";

// What the upload form gets back.
export type ImportState = {
  fatal?: string; // a problem with the whole file (or the save): nothing was imported
  errors?: RowError[]; // per-row problems (first 100): nothing was imported
  errorCount?: number; // total number of problems found
  summary?: ImportSummary & { rows: number; subject: string }; // success
};

export async function uploadQuestionsAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  const staff = await requireStaff(); // every staff action re-checks who is calling

  const subject = await getSubject(Number(formData.get("subject_id")));
  if (!subject) return { fatal: NO_SUBJECT };

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { fatal: "Please choose a CSV file to upload." };
  if (file.size > MAX_UPLOAD_BYTES) return { fatal: "That file is bigger than 2 MB. Please split it into smaller files." };

  // Check EVERY row first. If anything is wrong we stop here and save nothing.
  const parsed = parseQuestionCsv(await file.text(), subject.name);
  if (parsed.fatal) return { fatal: parsed.fatal };
  if (parsed.errors.length > 0) {
    return { errors: parsed.errors.slice(0, MAX_ERRORS_SHOWN), errorCount: parsed.errors.length };
  }

  try {
    const summary = await importQuestions(subject.id, parsed.questions, { id: staff.id, role: staff.role as "admin" | "teacher" }); // one all-or-nothing transaction
    revalidatePath("/admin/questions");
    revalidatePath("/admin/subjects");
    revalidatePath("/admin");
    return { summary: { ...summary, rows: parsed.questions.length, subject: subject.name } };
  } catch (err) {
    // A teacher's file contains a row that would change someone else's question: nothing is saved, and the row is named.
    if (err instanceof NotYourQuestionError) {
      return {
        errors: [{ row: err.row, message: "This question already exists and belongs to someone else (or to nobody yet), so you cannot change it. Ask the Main Admin." }],
        errorCount: 1,
      };
    }
    console.error("[import] failed:", err);
    return { fatal: "The import failed because of a database error, so nothing was saved. Please try again." };
  }
}

/** Read the question form fields into a plain object. */
function readFields(formData: FormData): QuestionFields {
  const fields: QuestionFields = {};
  for (const name of COLUMNS) fields[name] = String(formData.get(name) ?? "");
  return fields;
}

/** Hand the typed values back to the form so nothing has to be retyped after an error. */
function asValues(fields: QuestionFields, formData: FormData): Record<string, string> {
  return {
    ...Object.fromEntries(COLUMNS.map((c) => [c, fields[c] ?? ""])),
    subject_id: String(formData.get("subject_id") ?? ""),
  };
}

export async function createQuestionAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const fields = readFields(formData);
  const values = asValues(fields, formData);

  const subject = await getSubject(Number(formData.get("subject_id")));
  if (!subject) return { error: NO_SUBJECT, values };
  const result = validateQuestionFields(fields);
  if (!result.ok) return { error: result.errors.join(". ") + ".", values };

  const error = await createQuestion(subject.id, result.question, staff.id); // the person who adds it owns it
  if (error) return { error, values };
  revalidatePath("/admin/questions");
  revalidatePath("/admin/subjects");
  revalidatePath("/admin");
  redirect("/admin/questions");
}

export async function updateQuestionAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const id = Number(formData.get("id"));
  if (!Number.isInteger(id) || id < 1) return { error: "Unknown question." };
  // A teacher may only edit their own questions (checked again inside updateQuestion, in the same transaction as the save).
  const owner = await getQuestionOwner(id);
  if (!owner) return { error: "That question no longer exists." };
  if (staff.role !== "admin" && owner.ownerId !== staff.id) return { error: "You can only edit your own questions." };
  const fields = readFields(formData);
  const values = asValues(fields, formData);

  const subject = await getSubject(Number(formData.get("subject_id")));
  if (!subject) return { error: NO_SUBJECT, values };
  // An imported picture question has its official scheme as an image, so its text scheme may be empty.
  const result = validateQuestionFields(fields, { schemeIsImage: await hasSchemeImage(id) });
  if (!result.ok) return { error: result.errors.join(". ") + ".", values };

  const error = await updateQuestion(id, subject.id, result.question, { id: staff.id, role: staff.role as "admin" | "teacher" });
  if (error) return { error, values };
  revalidatePath("/admin/questions");
  revalidatePath("/admin/subjects");
  redirect("/admin/questions");
}
