import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { isSameOrigin } from "@/lib/origin-check";
import { getSubject } from "@/lib/admin/subjects";
import { importFailureMessage, importPictureMcqPack, type PictureMcqImportState } from "@/lib/admin/picture-mcq-import";
import { MAX_PICTURE_PACK_BYTES, parsePictureMcqPack, verifyPictures } from "@/lib/admin/picture-mcq-pack";

// Admin only (the Hakimov). Imports a picture multiple-choice pack made by scripts/make_picture_mcq_pack.py. The pack holds the answer
// key, so this route, like every other place that touches mark schemes, is admin-only and never reachable by a student.

export async function GET(): Promise<Response> {
  await requireAdmin();
  return new Response("Method not allowed.", { status: 405 });
}

export async function POST(request: Request): Promise<Response> {
  const admin = await requireAdmin(); // must stay the first await

  // Route handlers get no built-in Origin check (server actions do): refuse a cross-site POST before the body is read.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }

  // Refuse an oversized upload BEFORE reading it (the number announced by the browser), and again on the real size below.
  const announced = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(announced) && announced > MAX_PICTURE_PACK_BYTES + 1_000_000) {
    return Response.json({ fatal: "That file is bigger than 25 MB. Please make smaller packs (one topic each)." } satisfies PictureMcqImportState, { status: 413 });
  }

  const formData = await request.formData();

  const subject = await getSubject(Number(formData.get("subject_id")));
  if (!subject) return Response.json({ fatal: "Please choose a subject first." } satisfies PictureMcqImportState);
  const checkOnly = formData.get("mode") !== "import"; // anything but the explicit "import" is the harmless check

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ fatal: "Please choose the pack file (.pack.json)." } satisfies PictureMcqImportState);
  if (file.size > MAX_PICTURE_PACK_BYTES) {
    return Response.json({ fatal: "That file is bigger than 25 MB. Please make smaller packs (one topic each)." } satisfies PictureMcqImportState, { status: 413 });
  }

  // Check the WHOLE file first. If anything is wrong we stop here and save nothing.
  const parsed = parsePictureMcqPack(await file.text());
  if (parsed.fatal) return Response.json({ fatal: parsed.fatal } satisfies PictureMcqImportState);
  if (parsed.errors.length > 0) return Response.json({ errors: parsed.errors } satisfies PictureMcqImportState);
  const pictureProblems = await verifyPictures(parsed.questions);
  if (pictureProblems.length > 0) return Response.json({ errors: pictureProblems } satisfies PictureMcqImportState);

  try {
    const summary = await importPictureMcqPack(subject.id, parsed.questions, admin.id, checkOnly);
    if (!checkOnly) {
      revalidatePath("/admin/questions");
      revalidatePath("/admin/subjects");
      revalidatePath("/admin");
    }
    const letters: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
    for (const q of parsed.questions) letters["ABCD"[q.correctOption]]++;
    return Response.json({ summary: { ...summary, total: parsed.questions.length, subject: subject.name, letters } } satisfies PictureMcqImportState);
  } catch (err) {
    const known = importFailureMessage(err);
    if (known) return Response.json({ fatal: known } satisfies PictureMcqImportState);
    console.error("[picture mcq import] failed:", err);
    return Response.json(
      { fatal: "The import failed because of a database error, so nothing was saved. Please try again." } satisfies PictureMcqImportState,
      { status: 500 },
    );
  }
}
