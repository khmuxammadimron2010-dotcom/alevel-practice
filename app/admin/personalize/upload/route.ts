// Picture upload for "Personalize your website" (background photo or logo). Hakimov ONLY.
// A route handler instead of a server action because server actions accept at most 2 MB and pictures may be up to 3 MB.
// Modelled on the topical-pack upload route: requireAdmin() first, then the same-origin check, then a size check BEFORE the
// body is read. Answers are JSON: { id } on success, { error } with one of OUR OWN sentences otherwise.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { isSameOrigin } from "@/lib/origin-check";
import { AvatarError, storeRoleLogo } from "@/lib/avatars";
import { SiteImageError, storeSiteImage } from "@/lib/site-images";
import { getSiteSettings, recordUploadAudit, saveSiteSettings } from "@/lib/site-settings-server";

/** The student / teacher logos are small round pictures: 1 MB at most (+ room for the multipart wrapping). */
const MAX_ROLE_LOGO_REQUEST_BYTES = 1.2 * 1024 * 1024;
const ROLE_LOGO_KINDS = { student_logo: "student", teacher_logo: "teacher" } as const;

/** 3 MB picture + room for the multipart wrapping and the `kind` field. The picture itself is checked by storeSiteImage. */
const MAX_REQUEST_BYTES = 3.2 * 1024 * 1024;

export async function GET(): Promise<Response> {
  await requireAdmin();
  return new Response("Method not allowed.", { status: 405 });
}

export async function POST(request: Request): Promise<Response> {
  const admin = await requireAdmin();

  // Route handlers get no built-in Origin check (server actions do), so check it here, AFTER the admin check and BEFORE the
  // body is read. A request without an Origin header (a non-browser tool) is allowed, exactly like the pack upload.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }

  // Refuse an obviously too big upload before reading it (the browser sends Content-Length for a FormData body).
  // The page also sends the kind in the address (?kind=student_logo) so the smaller 1 MB limit applies before the body is read.
  const length = Number(request.headers.get("content-length") ?? "0");
  const urlKind = new URL(request.url).searchParams.get("kind") ?? "";
  const smallLimit = Object.hasOwn(ROLE_LOGO_KINDS, urlKind);
  if (Number.isFinite(length) && length > (smallLimit ? MAX_ROLE_LOGO_REQUEST_BYTES : MAX_REQUEST_BYTES)) {
    const big = smallLimit ? "1 MB" : "3 MB";
    return Response.json({ error: `That picture is bigger than ${big}. Please choose a smaller one.` }, { status: 413 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: "The upload could not be read. Please try again." }, { status: 400 });
  }

  const rawKind = String(formData.get("kind") ?? "");
  const roleKind = rawKind === "student_logo" || rawKind === "teacher_logo" ? rawKind : null;
  const kind = rawKind === "background" || rawKind === "logo" ? rawKind : null;
  if (!kind && !roleKind) return Response.json({ error: "Unknown picture type." }, { status: 400 });
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "Please choose a picture first." }, { status: 400 });
  if (roleKind) {
    if (file.size > 1024 * 1024) return Response.json({ error: "That picture is bigger than 1 MB. Please choose a smaller one." }, { status: 413 });
    return saveRoleLogo(roleKind, file, admin.id);
  }
  if (!kind) return Response.json({ error: "Unknown picture type." }, { status: 400 });
  if (file.size > 3 * 1024 * 1024) return Response.json({ error: "That picture is bigger than 3 MB. Please choose a smaller one." }, { status: 413 });

  try {
    const id = await storeSiteImage(kind, Buffer.from(await file.arrayBuffer()), admin.id);
    // The new picture is used straight away (the other choices on the form are only saved with "Save").
    const current = await getSiteSettings();
    const change: Partial<Record<keyof typeof current, unknown>> =
      kind === "background" ? { ...current, background: "upload", backgroundImageId: id } : { ...current, logoImageId: id };
    const { settings } = await saveSiteSettings(change, admin.id);
    await recordUploadAudit(admin.id, { kind, imageId: id, bytes: file.size });
    revalidatePath("/", "layout");
    return Response.json({ id, version: settings.version });
  } catch (err) {
    if (err instanceof SiteImageError) return Response.json({ error: err.message }, { status: 400 });
    console.error("[personalize upload] failed:", err);
    return Response.json({ error: "The picture could not be saved because of a server error. Please try again." }, { status: 500 });
  }
}

/** Student / teacher logo: stored as a 256x256 WebP by storeRoleLogo, then used straight away for that role. */
async function saveRoleLogo(kind: "student_logo" | "teacher_logo", file: File, adminId: number): Promise<Response> {
  const role = ROLE_LOGO_KINDS[kind];
  try {
    const id = await storeRoleLogo(role, Buffer.from(await file.arrayBuffer()), adminId);
    const current = await getSiteSettings();
    const change = role === "student" ? { ...current, studentLogo: "upload", studentLogoImageId: id } : { ...current, teacherLogo: "upload", teacherLogoImageId: id };
    const { settings } = await saveSiteSettings(change, adminId);
    revalidatePath("/", "layout");
    return Response.json({ id, version: settings.version });
  } catch (err) {
    if (err instanceof AvatarError || err instanceof SiteImageError) return Response.json({ error: err.message }, { status: 400 });
    console.error("[personalize upload] role logo failed:", err);
    return Response.json({ error: "The picture could not be saved because of a server error. Please try again." }, { status: 500 });
  }
}
