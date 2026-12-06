"use server";
// Main Admin only: remove anybody's personal picture (for example one that should not be shown).
// requireAdmin() is the very first await, so a teacher, a student or a logged-out visitor is turned away before the form is read.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { removeAvatarAsAdmin } from "@/lib/avatars";

export async function removeAvatarAdminAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  // The form field is called student_id on the student page and user_id elsewhere; both mean "the person whose picture goes".
  const raw = String(formData.get("user_id") ?? formData.get("student_id") ?? "");
  const targetId = Number(raw);
  if (!Number.isInteger(targetId) || targetId < 1) return;
  try {
    await removeAvatarAsAdmin(admin.id, targetId);
  } catch (err) {
    console.error("[avatars] admin remove failed:", err);
    return;
  }
  revalidatePath("/admin/students");
  revalidatePath(`/admin/students/${targetId}`);
  revalidatePath("/admin/teachers");
}
