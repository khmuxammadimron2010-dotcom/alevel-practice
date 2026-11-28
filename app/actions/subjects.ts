"use server";
// Admin-only actions for managing subjects (same pattern as the class actions).
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { createSubject, renameSubject } from "@/lib/admin/subjects";
import type { FormState } from "./auth";

function cleanName(formData: FormData): string {
  return String(formData.get("name") ?? "").trim().slice(0, 100);
}

export async function createSubjectAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin(); // every admin action re-checks who is calling
  const name = cleanName(formData);
  if (!name) return { error: "Please type a subject name." };
  const error = await createSubject(name);
  if (error) return { error, values: { name } };
  revalidatePath("/admin/subjects");
  revalidatePath("/admin");
  return {};
}

export async function renameSubjectAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const name = cleanName(formData);
  if (!Number.isInteger(id) || !name) return { error: "Please type a subject name." };
  const error = await renameSubject(id, name);
  if (error) return { error, values: { name } };
  revalidatePath("/admin/subjects");
  revalidatePath("/admin/questions");
  return {};
}
