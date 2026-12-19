import { getActiveUser } from "@/lib/auth";
import { isSameOrigin } from "@/lib/origin-check";
import { recordPresence, type PresenceEvent } from "@/lib/presence";

// A student's page reports in here every few seconds ("I am here", "I left the tab", "I came back", "a paste was blocked").
// Only students and approved teachers are tracked: the student id comes from the session, never from the request. Anyone else gets 204 and nothing is stored.
// The body is tiny JSON; anything else is refused before it is parsed.
const EVENTS: readonly PresenceEvent[] = ["beat", "away", "back", "leave", "paste", "copy"];
const MAX_BODY = 1024;

export async function POST(request: Request): Promise<Response> {
  const user = await getActiveUser(); // must stay the first await
  if (!user) return new Response("Please log in.", { status: 401 });

  // Route handlers get no built-in Origin check: refuse a cross-site POST before the body is read.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }
  const announced = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(announced) && announced > MAX_BODY) return new Response("Too big.", { status: 413 });

  if (user.role !== "student" && user.role !== "teacher") return new Response(null, { status: 204 }); // the Hakimov is never tracked (approved teachers are: only the Hakimov sees them)

  const text = await request.text();
  if (text.length > MAX_BODY) return new Response("Too big.", { status: 413 });
  let body: { event?: unknown; visible?: unknown; path?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return new Response("Bad request.", { status: 400 });
  }
  if (!body || typeof body !== "object" || typeof body.event !== "string" || !(EVENTS as readonly string[]).includes(body.event)) {
    return new Response("Bad request.", { status: 400 });
  }
  const path = typeof body.path === "string" ? body.path.slice(0, 200) : "";
  await recordPresence(user.id, { event: body.event as PresenceEvent, visible: body.visible !== false, path });
  return new Response(null, { status: 204 });
}
