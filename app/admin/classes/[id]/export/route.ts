import { requireStaff } from "@/lib/auth";
import { getClassExport } from "@/lib/admin/class-results";
import { CLASS_RESULTS_HEADER, classResultsRows, csvResponse, safeFileName } from "@/lib/admin/export-csv";

export const dynamic = "force-dynamic"; // always fresh numbers, never a cached copy

// Staff only: a class's results as a CSV file (one row per student). A plain GET that only READS, so it changes nothing.
// requireStaff is the very first await: a student, a logged-out visitor or an unapproved teacher is sent away before any
// data is looked up. Every approved teacher may download every class (see CLAUDE.md).
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const id = Number((await params).id);
  const data = Number.isInteger(id) && id > 0 ? await getClassExport(id) : null;
  if (!data) return new Response("Not found.", { status: 404 });

  const today = new Date().toISOString().slice(0, 10);
  return csvResponse(safeFileName(data.className, "results", today), CLASS_RESULTS_HEADER, classResultsRows(data.students));
}
