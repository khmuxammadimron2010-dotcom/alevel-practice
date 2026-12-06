import { getActiveUser } from "@/lib/auth";
import { LIMITS, consumeRateLimit } from "@/lib/rate-limit";
import { getAttemptStatus } from "@/lib/student/attempts";

// The results page asks this every few seconds while the test is waiting to be marked.
// It returns ONLY the status word of one of the logged-in student's own attempts:
// a tiny, cheap query instead of re-rendering the whole page each time.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getActiveUser();
  if (!user) return Response.json({ error: "login" }, { status: 401 });
  if (!(await consumeRateLimit(`status:user:${user.id}`, LIMITS.statusPerMinute, 60))) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }

  const id = Number((await params).id);
  const status = Number.isInteger(id) ? await getAttemptStatus(id, user.id) : null;
  // Someone else's attempt looks exactly like one that does not exist.
  if (!status) return Response.json({ error: "not_found" }, { status: 404 });

  return Response.json({ status }, { headers: { "Cache-Control": "no-store" } });
}
