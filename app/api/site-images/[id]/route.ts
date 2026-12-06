import { getSiteImage } from "@/lib/site-images";

// Serves a picture the Main Admin uploaded on /admin/personalize (the background photo or the logo).
// PUBLIC on purpose: the login page shows them before anyone is logged in. Only re-encoded WebP / PNG bytes are ever
// stored (lib/site-images.ts), and they are sent with headers that stop a browser from treating them as anything else.
// A stored picture never changes (a new upload gets a new id), so a request with ?v= may be cached for a year.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const raw = (await params).id;
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
  const url = new URL(request.url);
  const size = url.searchParams.get("size") === "small" ? "small" : "full";
  const image = id > 0 ? await getSiteImage(id, size) : null;
  if (!image) return new Response("Not found.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });

  const type = image.mime === "image/png" ? "image/png" : "image/webp";
  return new Response(new Uint8Array(image.data), {
    headers: {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": url.searchParams.has("v") ? "public, max-age=31536000, immutable" : "public, max-age=300",
    },
  });
}
