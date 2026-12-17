import { getActiveUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { personalPicturesOn, type AvatarRole } from "@/lib/avatars";
import { getFreshSiteSettings } from "@/lib/site-settings-server";

// A person's own (personal) picture. LOGIN REQUIRED, never public. Who may see it is decided HERE, on the server, from the
// database (the person's role, their stored picture) and the CURRENT settings (read fresh, not from the 60 s memory
// copy, so switching the feature off hides every picture at once):
//   - the person themself, if the switch for their role is on;
//   - the Main Admin or an approved teacher, if the switch for the PERSON's role is on;
//   - a student: only their own. The Main Admin never has a personal picture.
// Anything else (not allowed, no such user, no picture, a malformed id) is the same plain 404, so nobody can find out
// whether a user exists. Only the re-encoded 256x256 WebP bytes are ever sent.
const HEADERS = {
  "Content-Type": "image/webp",
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": "inline",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

function notFound(status = 404): Response {
  return new Response("Not found.", { status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const viewer = await getActiveUser();
  if (!viewer) return notFound(401);
  const raw = (await params).id;
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
  if (id <= 0) return notFound();

  const isSelf = viewer.id === id;
  if (!isSelf && viewer.role !== "admin" && viewer.role !== "teacher") return notFound(); // a student never sees others'

  // The person (role + stored picture, one query) and the fresh switches are read at the same time. Nothing is sent
  // unless every check below passes.
  const [rows, settings] = await Promise.all([
    query<{ role: AvatarRole; data: Uint8Array | null }>("SELECT u.role, a.data FROM users u LEFT JOIN user_avatars a ON a.user_id = u.id WHERE u.id = $1", [id]),
    getFreshSiteSettings(),
  ]);
  const role = rows[0]?.role;
  if (!role) return notFound();
  if (role === "admin" && !isSelf) return notFound(); // the Main Admin's picture is for the Main Admin only
  if (!personalPicturesOn(role, settings)) return notFound();

  const bytes = rows[0].data;
  if (!bytes) return notFound();
  const versioned = new URL(request.url).searchParams.has("v");
  return new Response(new Uint8Array(bytes), {
    headers: { ...HEADERS, "Cache-Control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=300" },
  });
}
