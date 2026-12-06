import { getActiveUser } from "@/lib/auth";
import { getRoleLogoBytes } from "@/lib/avatars";
import { getFreshSiteSettings } from "@/lib/site-settings-server";

// The uploaded logo for a whole role (student or teacher). LOGIN REQUIRED. 404 when that role uses a built-in icon
// (or the role is anything else). Read from the fresh settings so a change shows at once.
export async function GET(request: Request, { params }: { params: Promise<{ which: string }> }) {
  const notFound = (status = 404) =>
    new Response("Not found.", { status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
  const viewer = await getActiveUser();
  if (!viewer) return notFound(401);
  const role = (await params).which;
  if (role !== "student" && role !== "teacher") return notFound();
  const bytes = await getRoleLogoBytes(role, await getFreshSiteSettings());
  if (!bytes) return notFound();
  const versioned = new URL(request.url).searchParams.has("v");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/webp",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=300",
    },
  });
}
