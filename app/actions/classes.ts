"use server";
// Admin-only actions for managing classes.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { createClass, renameClass } from "@/lib/admin/classes";
import type { FormState } from "./auth";

function cleanName(formData: FormData): string {
  return String(formData.get("name") ?? "").trim().slice(0, 60);
}

export async function createClassAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin(); // every admin action re-checks who is calling
  const name = cleanName(formData);
  if (!name) return { error: "Please type a class name." };
  const error = await createClass(name);
  if (error) return { error, values: { name } };
  revalidatePath("/admin/classes");
  return {};
}

export async function renameClassAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const name = cleanName(formData);
  if (!Number.isInteger(id) || !name) return { error: "Please type a class name." };
  const error = await renameClass(id, name);
  if (error) return { error, values: { name } };
  revalidatePath("/admin/classes");
  return {};
}
