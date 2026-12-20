"use server";
// Hakimov only: approve / reject / deactivate people from outside the school.
// EVERY action calls requireAdmin() as its very first line, so a student, a teacher or a logged-out visitor who calls
// these directly is turned away before anything is read from the form.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { setOutsideStatus } from "@/lib/admin/outside";

export type OutsideActionState = { error?: string; done?: string };

async function changeStatus(formData: FormData, to: "approved" | "rejected" | "deactivated", adminId: number, done: string): Promise<OutsideActionState> {
  const id = Number(formData.get("user_id"));
  if (!Number.isInteger(id) || id <= 0) return { error: "Unknown person." };
  if (!(await setOutsideStatus(id, to, adminId))) return { error: "That person was not found, or their status has already changed." };
  revalidatePath("/admin", "layout");
  return { done };
}

export async function approveOutsideAction(_prev: OutsideActionState, formData: FormData): Promise<OutsideActionState> {
  const admin = await requireAdmin();
  return changeStatus(formData, "approved", admin.id, "Approved. They can use the site on their next page load.");
}

export async function rejectOutsideAction(_prev: OutsideActionState, formData: FormData): Promise<OutsideActionState> {
  const admin = await requireAdmin();
  return changeStatus(formData, "rejected", admin.id, "Rejected.");
}

export async function deactivateOutsideAction(_prev: OutsideActionState, formData: FormData): Promise<OutsideActionState> {
  const admin = await requireAdmin();
  return changeStatus(formData, "deactivated", admin.id, "Deactivated. They are blocked on their next page load.");
}
