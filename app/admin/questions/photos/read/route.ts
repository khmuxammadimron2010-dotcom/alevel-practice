// Hakimov only: let the AI type out ONE photo question. The result is only a draft (see ../check). A route handler and not a server
// action, because the browser sends server actions one after the other and the page asks for a few photos at the same time.
import { requireAdmin } from "@/lib/auth";
import { isSameOrigin } from "@/lib/origin-check";
import { readPhoto, type ReadOutcome } from "@/lib/admin/photo-drafts";
import { LIMITS, consumeRateLimit } from "@/lib/rate-limit";

export type { ReadOutcome };

const answer = (outcome: ReadOutcome, status = 200) => Response.json(outcome, { status });

export async function GET(): Promise<Response> {
  await requireAdmin();
  return new Response("Method not allowed.", { status: 405 });
}

export async function POST(request: Request): Promise<Response> {
  const admin = await requireAdmin(); // first await: Hakimov only

  // Route handlers have no built-in Origin check (see ../../import-pack/upload/route.ts).
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }

  const id = await request.text();
  if (!/^[1-9][0-9]{0,8}$/.test(id)) return answer({ result: "gone" }, 400);
  if (!(await consumeRateLimit(`photo:read:user:${admin.id}`, LIMITS.photoReadsPerHour, 3600))) {
    return answer({ result: "stop", message: "That is a lot of photos for one hour. Go on a little later." });
  }
  return answer(await readPhoto(Number(id)));
}
