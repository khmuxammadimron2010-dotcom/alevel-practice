import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { isSameOrigin } from "@/lib/origin-check";
import { getSubject } from "@/lib/admin/subjects";
import { importTopicalPack } from "@/lib/admin/topical-import";
import { parseTopicalPack } from "@/lib/admin/topical-pack";
import type { PackImportState } from "@/app/actions/topical";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export async function GET(): Promise<Response> {
  await requireAdmin();
  return new Response("Method not allowed.", { status: 405 });
}

export async function POST(request: Request): Promise<Response> {
  const admin = await requireAdmin();

  // Route handlers get no built-in Origin check (server actions do), so check it here: AFTER the admin check (requireAdmin must stay
  // the first await) but BEFORE the body is read and before any database work. A browser always sends Origin on a cross-site POST;
  // a request without one (a non-browser tool, or a same-site form post that leaves it out) behaves exactly as before.
  // The host is taken the way Next.js does for server actions: x-forwarded-host (first value) if the proxy sets it, else Host.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }

  const formData = await request.formData();

  const subject = await getSubject(Number(formData.get("subject_id")));
  if (!subject) return Response.json({ fatal: "Please choose a subject first." } satisfies PackImportState);
  const levelText = String(formData.get("level") ?? "");
  if (levelText !== "AS" && levelText !== "A2") return Response.json({ fatal: "Please choose AS or A2." } satisfies PackImportState);

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ fatal: "Please choose the topical pack file (.html)." } satisfies PackImportState);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return Response.json({ fatal: "That file is bigger than 25 MB. Please split it into smaller packs." } satisfies PackImportState);
  }

  const parsed = parseTopicalPack(await file.text());
  if (parsed.fatal) return Response.json({ fatal: parsed.fatal } satisfies PackImportState);
  if (parsed.errors.length > 0) return Response.json({ errors: parsed.errors } satisfies PackImportState);

  try {
    const summary = await importTopicalPack(subject.id, levelText, parsed.questions, admin.id);
    revalidatePath("/admin/questions");
    revalidatePath("/admin/subjects");
    revalidatePath("/admin");
    return Response.json({
      summary: { ...summary, total: parsed.questions.length, subject: subject.name, level: levelText },
    } satisfies PackImportState);
  } catch (err) {
    console.error("[topical import] failed:", err);
    return Response.json(
      { fatal: "The import failed because of a database error, so nothing was saved. Please try again." } satisfies PackImportState,
      { status: 500 },
    );
  }
}
