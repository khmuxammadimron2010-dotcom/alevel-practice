import { requireStaff } from "@/lib/auth";
import { buildTemplateCsv } from "@/lib/admin/question-template";

// Downloadable CSV template (admin only, like everything under /admin).
export async function GET() {
  await requireStaff();
  return new Response(buildTemplateCsv(), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="questions-template.csv"',
      "Cache-Control": "no-store",
    },
  });
}
