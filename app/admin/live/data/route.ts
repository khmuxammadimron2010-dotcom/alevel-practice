import { requireStaff } from "@/lib/auth";
import { getLiveRoster } from "@/lib/admin/live";

// The live roster as JSON, for the teacher's "Live students" page (it asks every 2 seconds). Staff only: the Hakimov and approved teachers.
export async function GET(): Promise<Response> {
  await requireStaff(); // must stay the first await
  return Response.json(await getLiveRoster(), { headers: { "Cache-Control": "no-store" } });
}
