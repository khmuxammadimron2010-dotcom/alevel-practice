import { requireAdmin } from "@/lib/auth";
import { photoFiles } from "@/lib/admin/photo-questions";
import { getSubject } from "@/lib/admin/subjects";
import { zipStream } from "@/lib/admin/zip";

export const dynamic = "force-dynamic";

// Hakimov only: every photo question (of one subject, or all) as a ZIP: list.csv, photos/ and mark-schemes/. It only reads.
// The answers are inside, so requireAdmin is the very first await.
export async function GET(request: Request): Promise<Response> {
  await requireAdmin();
  const wanted = new URL(request.url).searchParams.get("subject");
  const subject = wanted !== null && /^[1-9][0-9]{0,8}$/.test(wanted) ? await getSubject(Number(wanted)) : null;
  if (wanted !== null && !subject) return new Response("Not found.", { status: 404 });

  // Sent piece by piece, so a subject with hundreds of pictures is never in memory at once.
  const pieces = zipStream(photoFiles(subject?.id ?? null));
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await pieces.next();
      if (next.done) controller.close();
      else controller.enqueue(new Uint8Array(next.value));
    },
    async cancel() {
      await pieces.return(undefined);
    },
  });
  const name = subject?.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "all";
  return new Response(body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="photo-questions-${name}.zip"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
