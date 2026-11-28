"use server";
// Admin-only action: import a topical pack (picture questions + picture mark schemes).
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { getSubject } from "@/lib/admin/subjects";
import { importTopicalPack, type PackImportSummary } from "@/lib/admin/topical-import";
import { parseTopicalPack } from "@/lib/admin/topical-pack";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // the 255-question Paper 1 pack is about 9 MB

// What the import form gets back.
export type PackImportState = {
  fatal?: string; // a problem with the whole file (or the save): nothing was imported
  errors?: string[]; // problems found inside the file (first 100): nothing was imported
  summary?: PackImportSummary & { total: number; subject: string; level: string };
};

export async function importTopicalPackAction(_prev: PackImportState, formData: FormData): Promise<PackImportState> {
  const admin = await requireAdmin(); // every admin action re-checks who is calling

  const subject = await getSubject(Number(formData.get("subject_id")));
  if (!subject) return { fatal: "Please choose a subject first." };
  const levelText = String(formData.get("level") ?? "");
  if (levelText !== "AS" && levelText !== "A2") return { fatal: "Please choose AS or A2." };

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { fatal: "Please choose the topical pack file (.html)." };
  if (file.size > MAX_UPLOAD_BYTES) return { fatal: "That file is bigger than 25 MB. Please split it into smaller packs." };

  // Check the WHOLE file first. If anything is wrong we stop here and save nothing.
  const parsed = parseTopicalPack(await file.text());
  if (parsed.fatal) return { fatal: parsed.fatal };
  if (parsed.errors.length > 0) return { errors: parsed.errors };

  try {
    const summary = await importTopicalPack(subject.id, levelText, parsed.questions, admin.id); // one all-or-nothing transaction; new questions are owned by the importer
    revalidatePath("/admin/questions");
    revalidatePath("/admin/subjects");
    revalidatePath("/admin");
    return { summary: { ...summary, total: parsed.questions.length, subject: subject.name, level: levelText } };
  } catch (err) {
    console.error("[topical import] failed:", err);
    return { fatal: "The import failed because of a database error, so nothing was saved. Please try again." };
  }
}
