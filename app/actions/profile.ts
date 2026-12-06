"use server";
// "My profile": a logged-in student or teacher removes THEIR OWN picture.
// The person is always taken from the session (getActiveUser), never from the form, so nobody can touch another person's picture.
import { revalidatePath } from "next/cache";
import { getActiveUser } from "@/lib/auth";
import { AvatarError, removeOwnAvatar } from "@/lib/avatars";

export type ProfileState = { done?: string; error?: string };

export async function removeMyPictureAction(): Promise<ProfileState> {
  const user = await getActiveUser();
  if (!user) return { error: "Please log in again." };
  if (user.role !== "student" && user.role !== "teacher") return { error: "The Main Admin has no personal picture." };
  try {
    await removeOwnAvatar({ id: user.id, role: user.role });
  } catch (err) {
    if (err instanceof AvatarError) return { error: err.message };
    console.error("[profile] remove picture failed:", err);
    return { error: "The picture could not be removed. Please try again." };
  }
  revalidatePath("/", "layout");
  return { done: "Your picture was removed. The standard logo is shown again." };
}
