"use server";
// Hakimov ONLY: what happens to the texts the AI typed from photo questions (lib/admin/photo-drafts.ts). requireAdmin() is the very first
// thing every action does. Everything from the browser is checked here and again in the library.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { DRAFTS_PER_PAGE, acceptDrafts, changePicture, forgetDraft, forgetProblems, keepPhoto, type Pick } from "@/lib/admin/photo-drafts";

export type DraftState = { error?: string; done?: string };
export type { Draft } from "@/lib/admin/photo-drafts"; // for the page's client component (client files never import lib/admin)

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 999_999_999;
const isTextList = (v: unknown): v is string[] | null => v === null || (Array.isArray(v) && v.length <= 200 && v.every((x) => typeof x === "string"));
const NOT_UNDERSTOOD = "That request was not understood. Reload the page and try again.";

/** The picks the page sent as JSON, or null when they are not what the page sends. */
function readPicks(value: FormDataEntryValue | null): Pick[] | null {
  let list: unknown;
  try {
    list = JSON.parse(String(value));
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > DRAFTS_PER_PAGE) return null;
  const picks: Pick[] = [];
  for (const p of list as (Partial<Record<"id" | "stamp" | "text" | "points" | "options", unknown>> | null)[]) {
    if (!p || !isId(p.id) || typeof p.stamp !== "string" || typeof p.text !== "string" || !isTextList(p.points) || !isTextList(p.options)) return null;
    picks.push({ id: p.id, stamp: p.stamp, edited: { text: p.text.replace(/\r\n?/g, "\n").trim(), points: p.points, options: p.options } });
  }
  return new Set(picks.map((p) => p.id)).size === picks.length ? picks : null;
}

/** Use these texts: they become text questions, and their photo questions are retired. */
export async function acceptDraftsAction(_prev: DraftState, formData: FormData): Promise<DraftState> {
  const admin = await requireAdmin(); // first await: Hakimov only
  const picks = readPicks(formData.get("picks"));
  if (!picks) return { error: NOT_UNDERSTOOD };
  const result = await acceptDrafts(admin.id, picks);
  if ("error" in result) return { error: result.error };
  revalidatePath("/", "layout"); // students get the new questions
  return { done: `${result.done} question${result.done === 1 ? " is" : "s are"} text now.` };
}

/** The small buttons of one question: keep the photo, let the AI read it again, a bigger picture, no picture. */
export async function changeDraftAction(_prev: DraftState, formData: FormData): Promise<DraftState> {
  await requireAdmin(); // first await: Hakimov only
  const id = Number(formData.get("id"));
  const what = formData.get("what");
  if (!isId(id)) return { error: NOT_UNDERSTOOD };
  if (what === "keep") await keepPhoto(id);
  else if (what === "again") await forgetDraft(id);
  else if (what === "bigger" || what === "remove") await changePicture(id, what);
  else return { error: NOT_UNDERSTOOD };
  revalidatePath("/admin/questions/photos", "layout");
  return {};
}

/** The photos that could not be typed go back to "not read yet". */
export async function tryProblemsAgainAction(subjectId: number): Promise<void> {
  await requireAdmin(); // first await: Hakimov only
  if (isId(subjectId)) await forgetProblems(subjectId);
  revalidatePath("/admin/questions/photos", "layout");
}
