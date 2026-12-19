import { requireAdmin, requireStaff } from "@/lib/auth";
import { getLiveRoster } from "@/lib/admin/live";

// The live roster as JSON, for the "Live students" page (it asks every 2 seconds). Students: the Hakimov and approved teachers.
// ?who=teachers (which teachers are online): the Hakimov ONLY.
export async function GET(request?: Request): Promise<Response> {
  await requireStaff(); // must stay the first await
  const teachers = new URL(request?.url ?? "http://x/").searchParams.get("who") === "teachers";
  if (teachers) await requireAdmin(); // the teachers board is the Hakimov's only
  return Response.json(await getLiveRoster(Date.now(), teachers ? "teacher" : "student"), { headers: { "Cache-Control": "no-store" } });
}
