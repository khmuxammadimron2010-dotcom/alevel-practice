"use server";
// "Personalize your website" (/admin/personalize): Hakimov ONLY.
// Every action calls requireAdmin() as its VERY FIRST await, so a student, a teacher (even an approved one) or a logged-out
// visitor who calls these directly is turned away before anything is read from the form.
// Nothing from the browser is trusted: saveSiteSettings() clamps every value again on the server (veil / blur so text stays
// readable, lengths, allowed option values). The picture ids are NEVER taken from the form: they only change through the
// upload route (app/admin/personalize/upload/route.ts); the form may only switch back to "no picture" / "original logo".
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { getSiteSettings, resetSiteSettings, saveSiteSettings } from "@/lib/site-settings-server";
import type { SiteSettings } from "@/lib/site-settings";

export type PersonalizeState = {
  /** A plain-English success message. */
  done?: string;
  /** A plain-English error message (only our own sentences). */
  error?: string;
  /** Warnings from the server's clamp (e.g. "the veil was raised so text stays readable"). */
  warnings?: string[];
  /** The settings as they were really saved (the form shows these afterwards). */
  settings?: SiteSettings;
};

const text = (formData: FormData, name: string): string => String(formData.get(name) ?? "");

/** "Save": stores every choice on the form (clamped again on the server) and refreshes every page of the site. */
export async function savePersonalizeAction(_prev: PersonalizeState, formData: FormData): Promise<PersonalizeState> {
  const admin = await requireAdmin();
  try {
    const current = await getSiteSettings();
    const background = text(formData, "background");
    const master = text(formData, "personalMaster") === "on";
    const raw: Partial<Record<keyof SiteSettings, unknown>> = {
      background,
      // Only the upload route sets a picture id; here we keep whatever is stored (or nothing when the picture is not used).
      backgroundImageId: current.backgroundImageId,
      veil: text(formData, "veil"),
      blur: text(formData, "blur"),
      accent: text(formData, "accent"),
      schoolName: text(formData, "schoolName"),
      welcomeLine: text(formData, "welcomeLine"),
      defaultTheme: text(formData, "defaultTheme"),
      animations: text(formData, "animations"),
      corners: text(formData, "corners"),
      shadows: text(formData, "shadows"),
      logoImageId: text(formData, "logo") === "uploaded" ? current.logoImageId : null,
      // Student / teacher logos: the choice comes from the form (clamped again by the server); the picture id is NEVER taken
      // from the form, only the stored one is kept (and dropped again when the choice is a built-in icon).
      studentLogo: text(formData, "studentLogo"),
      studentLogoImageId: current.studentLogoImageId,
      teacherLogo: text(formData, "teacherLogo"),
      teacherLogoImageId: current.teacherLogoImageId,
      // Personal pictures: a checkbox is "on" only when it is sent. The master switch off forces both role switches off.
      personalPicturesStudents: master && text(formData, "personalStudents") === "on",
      personalPicturesTeachers: master && text(formData, "personalTeachers") === "on",
    };
    if (background === "upload" && current.backgroundImageId === null) {
      return { error: "Please upload your picture first (or choose another background)." };
    }
    const { settings, warnings } = await saveSiteSettings(raw, admin.id);
    revalidatePath("/", "layout");
    return { done: "Saved. Everyone sees the new look on their next page load.", warnings, settings };
  } catch (err) {
    console.error("[personalize] save failed:", err);
    return { error: "The settings could not be saved because of a database error. Please try again." };
  }
}

/** "Reset to default": puts every setting back to the original look (the confirm step is on the page). */
export async function resetPersonalizeAction(): Promise<PersonalizeState> {
  const admin = await requireAdmin();
  try {
    const settings = await resetSiteSettings(admin.id);
    revalidatePath("/", "layout");
    return { done: "Everything is back to the original look.", warnings: [], settings };
  } catch (err) {
    console.error("[personalize] reset failed:", err);
    return { error: "The settings could not be reset because of a database error. Please try again." };
  }
}
