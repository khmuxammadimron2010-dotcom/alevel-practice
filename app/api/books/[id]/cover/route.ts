// The cover picture of a book (WebP). Logged-in people only, with the SAME visibility rules as the book itself:
// a hidden / other-class / teachers-only / missing book all answer the same 404.
import { getActiveUser } from "@/lib/auth";
import { bookViewerOf, getBookCoverFor } from "@/lib/books";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await getActiveUser();
  if (!user) return new Response("Please log in.", { status: 401 });
  const raw = (await params).id;
  const data = /^\d{1,9}$/.test(raw) ? await getBookCoverFor(bookViewerOf(user), Number(raw)) : null;
  if (!data) return new Response("Not found.", { status: 404 });
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(data.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}
