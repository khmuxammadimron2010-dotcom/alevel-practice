// Used by Railway (and by you) to check that the server and database are alive.
import { query } from "@/lib/db";
import { getMarkingState } from "@/lib/marking-status";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await query("SELECT 1");
    // `marking` is just a word (off / idle / working / paused / stopped): "stopped" means the AI
    // marking needs attention (see the server log). No details are exposed here: this route is public.
    return Response.json({ ok: true, marking: getMarkingState().mode });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
