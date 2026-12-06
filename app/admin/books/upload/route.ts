// PDF upload for the Books section. Staff only (the Hakimov or an approved teacher).
// A route handler (not a server action: those accept 2 MB). The browser sends the RAW file as the request body
// (Content-Type application/pdf, the file name in the `x-file-name` header), so the file is streamed straight to storage
// and never held in memory, and XHR can show real upload progress.
//
// Order: same-origin check (403) -> staff check -> storage set up? (503) -> Content-Length too big? (413, before reading)
//        -> rate limit (10 uploads / user / hour) -> stream to storage through a checker that
//           (a) refuses anything whose first 5 bytes are not "%PDF-", (b) counts bytes and stops above 200 MB.
// Nothing is saved to the `books` table here: the book form saves its details together with the returned storageKey.
// NOTE: if somebody uploads a file and then never saves the form, the object stays in storage (an "orphan"). It is
// private, random-named and harmless; clean such files up by hand in the bucket if the space ever matters.
import { requireStaff } from "@/lib/auth";
import { getUploadMaxBytes, safeOriginalName } from "@/lib/books";
import { isSameOrigin } from "@/lib/origin-check";
import { consumeRateLimit, LIMITS } from "@/lib/rate-limit";
import { deleteObject, newStorageKey, putObjectStream, storageConfigured } from "@/lib/storage";

/** Room for the HTTP wrapping around the file in Content-Length checks. */
const SLACK_BYTES = 1024 * 1024;

export async function GET(): Promise<Response> {
  await requireStaff();
  return new Response("Method not allowed.", { status: 405 });
}

export async function POST(request: Request): Promise<Response> {
  // Route handlers get no built-in Origin check, so do it here. No Origin header (a non-browser tool) is allowed, like the other uploads.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }
  const user = await requireStaff();
  if (!storageConfigured()) return Response.json({ error: "File storage is not set up" }, { status: 503 });

  const maxBytes = getUploadMaxBytes();
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > maxBytes + SLACK_BYTES) {
    return Response.json({ error: "That file is bigger than 200 MB." }, { status: 413 });
  }
  if (!request.body) return Response.json({ error: "Please choose a PDF file first." }, { status: 400 });

  if (!(await consumeRateLimit(`book:upload:user:${user.id}`, LIMITS.bookUploadsPerHour, 3600))) {
    return Response.json({ error: "Too many uploads. Please wait a while and try again." }, { status: 429 });
  }

  let originalName = "book.pdf";
  try {
    const header = request.headers.get("x-file-name") ?? "";
    originalName = safeOriginalName(decodeURIComponent(header));
  } catch {
    originalName = safeOriginalName(request.headers.get("x-file-name") ?? "");
  }

  // The checker. `refusal` remembers WHY we stopped (the stream error that reaches the storage code may be wrapped).
  let refusal: { status: number; error: string } | null = null;
  let total = 0;
  const head: number[] = [];
  const refuse = (controller: TransformStreamDefaultController<Uint8Array>, status: number, error: string) => {
    refusal = { status, error };
    controller.error(new Error(error));
  };
  const checker = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      for (let i = 0; head.length < 5 && i < chunk.length; i++) head.push(chunk[i]);
      if (head.length === 5 && String.fromCharCode(...head) !== "%PDF-") return refuse(controller, 400, "That file is not a PDF.");
      total += chunk.length;
      if (total > maxBytes) return refuse(controller, 413, "That file is bigger than 200 MB.");
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (head.length < 5) refuse(controller, 400, "That file is not a PDF.");
    },
  });

  const key = newStorageKey();
  try {
    const { size } = await putObjectStream(key, request.body.pipeThrough(checker), { contentType: "application/pdf" });
    return Response.json({ storageKey: key, size, originalName });
  } catch (err) {
    await deleteObject(key).catch(() => {}); // a dropped connection or a refused file leaves nothing behind
    if (refusal) return Response.json({ error: (refusal as { error: string }).error }, { status: (refusal as { status: number }).status });
    console.error("[books upload] failed:", (err as Error).message);
    return Response.json({ error: "The upload failed. Please try again." }, { status: 500 });
  }
}
