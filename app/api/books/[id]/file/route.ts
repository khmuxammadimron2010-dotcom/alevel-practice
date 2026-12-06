// The PDF of an uploaded book, streamed from file storage. Logged-in people who may read the book only.
//  - 401 when logged out; 404 (same body) for a missing, hidden, other-class, teachers-only or Drive book;
//  - ?download=1 only when the book allows downloads (403 otherwise), sent as an attachment;
//  - HTTP Range (206 / 416) so PDF viewers can jump to a page without loading the whole file;
//  - the storage key is read from the database here and never leaves this route.
import { getActiveUser } from "@/lib/auth";
import { bookViewerOf, getBookFileFor } from "@/lib/books";
import { parseRange } from "@/lib/http-range";
import { consumeRateLimit, LIMITS } from "@/lib/rate-limit";
import { getObjectRange, statObject } from "@/lib/storage";

const NOT_FOUND = () => new Response("Not found.", { status: 404 });

/** A safe ASCII file name for Content-Disposition. */
function downloadName(title: string): string {
  const base = title.replace(/[^A-Za-z0-9 ._-]/g, "_").replace(/\s+/g, " ").trim().slice(0, 100) || "book";
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`;
}

async function serve(request: Request, params: Promise<{ id: string }>, head: boolean): Promise<Response> {
  const user = await getActiveUser();
  if (!user) return new Response("Please log in.", { status: 401 });

  const raw = (await params).id;
  if (!/^\d{1,9}$/.test(raw)) return NOT_FOUND();
  const book = await getBookFileFor(bookViewerOf(user), Number(raw));
  if (!book || book.source !== "upload" || !book.storageKey) return NOT_FOUND();

  const wantsDownload = new URL(request.url).searchParams.get("download") === "1";
  if (wantsDownload && !book.allowDownload) return Response.json({ error: "Downloads are not allowed for this book." }, { status: 403 });

  // Count a "read" once: only the first request of it (no Range header, or a range that starts at byte 0).
  const rangeHeader = request.headers.get("range");
  if (!head && (rangeHeader === null || /^\s*bytes=0-/.test(rangeHeader))) {
    const ok = await consumeRateLimit(`book:file:user:${user.id}`, LIMITS.bookDownloadsPerHour, 3600);
    if (!ok) return new Response("Too many downloads. Please wait a while and try again.", { status: 429, headers: { "Retry-After": "600" } });
  }

  try {
    const size = book.fileSize ?? (await statObject(book.storageKey))?.size ?? 0;
    if (size <= 0) return NOT_FOUND();
    const parsed = parseRange(rangeHeader, size);
    if (parsed.kind === "invalid") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" } });

    const start = parsed.kind === "ok" ? parsed.start : 0;
    const end = parsed.kind === "ok" ? parsed.end : size - 1;
    const headers = new Headers({
      "Content-Type": "application/pdf",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": wantsDownload ? `attachment; filename="${downloadName(book.title)}"` : "inline",
      "Cache-Control": "private, no-cache",
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
    });
    if (parsed.kind === "ok") headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    const status = parsed.kind === "ok" ? 206 : 200;
    if (head) return new Response(null, { status, headers });

    const object = await getObjectRange(book.storageKey, parsed.kind === "ok" ? { start, end } : undefined);
    return new Response(object.stream, { status, headers });
  } catch (err) {
    console.error("[books] could not read a file:", (err as Error).message);
    return new Response("The file could not be read right now.", { status: 502 });
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return serve(request, params, false);
}
export async function HEAD(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return serve(request, params, true);
}
