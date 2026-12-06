// Upload of the logged-in person's OWN picture (student or teacher), when the Main Admin allows it for their role.
// A route handler (like the other uploads): session check first (getActiveUser; blocked teachers and users who must change
// their password get 401), then the same-origin check, then a size check BEFORE the body is read.
// The person is the SESSION user: no id from the browser is ever read. Answers are JSON: { ok, version } or { error } (our own sentences).
import { revalidatePath } from "next/cache";
import { getActiveUser } from "@/lib/auth";
import { AvatarError, saveOwnAvatar } from "@/lib/avatars";
import { isSameOrigin } from "@/lib/origin-check";

/** 1 MB picture + room for the multipart wrapping. The picture itself is checked by saveOwnAvatar. */
const MAX_REQUEST_BYTES = 1.2 * 1024 * 1024;

export async function GET(): Promise<Response> {
  return new Response("Method not allowed.", { status: 405 });
}

export async function POST(request: Request): Promise<Response> {
  const user = await getActiveUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });

  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }

  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) {
    return Response.json({ error: "That picture is bigger than 1 MB. Please choose a smaller one." }, { status: 413 });
  }
  if (user.role !== "student" && user.role !== "teacher") {
    return Response.json({ error: "The Main Admin has no personal picture." }, { status: 403 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: "The upload could not be read. Please try again." }, { status: 400 });
  }
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "Please choose a picture first." }, { status: 400 });
  if (file.size > 1024 * 1024) return Response.json({ error: "That picture is bigger than 1 MB. Please choose a smaller one." }, { status: 413 });

  try {
    await saveOwnAvatar({ id: user.id, role: user.role }, Buffer.from(await file.arrayBuffer()));
    revalidatePath("/", "layout");
    return Response.json({ ok: true, version: Date.now() });
  } catch (err) {
    if (err instanceof AvatarError) {
      const tooMany = /too many|try again later|rate/i.test(err.message);
      return Response.json({ error: err.message }, { status: tooMany ? 429 : 400 });
    }
    console.error("[profile avatar] failed:", err);
    return Response.json({ error: "The picture could not be saved because of a server error. Please try again." }, { status: 500 });
  }
}
